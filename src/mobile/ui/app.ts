import { findAdapter } from '../../adapters';
import { PROFILE } from '../../core/profile';
import { ERROR_GUIDE } from '../../core/errors';
import { deriveProductName, parseKeywordLines, parseOptionList } from '../../core/text';
import { applyItems, draftToItem, emptyDraft, itemToDraft, moveItem, productItems, type ItemDraft } from '../../core/itemdraft';
import { classifyFailure, preflight, type Check } from '../../core/diagnose';
import { addRecord, DURATION_LABEL, scoreboard, validRecords, type DurationKind, type PurchaseRecord } from '../../core/results';
import { createNetSink, measured, NET_KINDS, NET_LABEL, summarize } from '../../core/netquality';
import { applyPreset, deletePreset, savePreset, validPresets, type Preset } from '../../core/presets';
import { applyObservation, mergedCatalog, searchCatalog, validOverlay, type Overlay } from '../../core/catalogtools';
import { formatCountdown, toJst } from '../../core/scheduler';
import { statusView, type StatusView } from '../../core/status';
import { MAX_ITEMS, validateProduct, validateSettings } from '../../core/validation';
import { Controller, type Progress } from '../../content/controller';
import type { LogEntry, Product, ProductItem, Settings } from '../../types';
import type { AppState } from '../../types/messages';
import type { MockCfg } from '../demo/mockStore';
import { SCENARIOS, startDemo, type DemoSession, type Scenario } from '../demo/session';
import type { Feedback } from '../notifications/feedback';
import { createRuntime, type Notice, type Runtime } from '../runtime/runtime';
import { migrate } from '../runtime/migrate';
import type { Kv } from '../storage/kv';
import type { LicenseClient, LicenseStatus } from '../../license/client/client';
import { CSS } from './styles';
import { CATALOG, CATALOG_VERSION, cartLink, catalogById, catalogKeyword } from '../../core/catalog';
import { FREE_QUANTITY, FREE_TOP_URL, PAID_PURCHASE_URL, type Tier } from '../../core/tier';

type Screen = 'main' | 'settings' | 'logs' | 'about';
/** 設定画面の、2つ目以降のアイテムの入力欄の内容(先頭の商品と同じ形。core/itemdraft.ts) */
type ItemRow = ItemDraft;

/** 行の「予備」チェックの説明 */
const BK_HINT = '予備にする(すぐ上の本命が、明確に売り切れのときだけ買います。未陳列・在庫が分からない・エラーのときは買いません。本命と予備は同時に入れません)';

export const CHANGELOG = [
  { v: '1.6.3', note: 'お店の確認を、販売開始の約1秒後から約0.3秒ごとにした(これまでは5秒後から0.4秒ごと)。複数の商品を選んだときは、まず1つ目の商品を1個だけ、すぐチェックアウトで開く(これまでと同じ速さ)。順番待ちの画面になったら、残りの商品(1つ目の残りの個数も)が全部買える状態になったときに、まとめてカートに入れて、チェックアウトを開き直す(2分たってもそろわなければ、入れられる分だけ。順番待ちは飛ばさない)。順番待ちにならなければ、1つ目の1個だけで支払い画面になる。順番が来たら、チェックアウトの商品と個数を確かめてください。' },
  { v: '1.6.2', note: 'お店の確認を、販売開始の5秒後(12:00:05)からにした(これまでは6秒後。止まったあとに開始し直したときは、これまでどおり待たない)。閉じたときの右下のボタンを、指(マウス)で上下左右どこへでも動かせるようにした(位置は覚えておく。軽く触れただけでは動かない)。' },
  { v: '1.6.1', note: 'チェックアウトの順番待ち(待機列)を、決済の画面と区別して知らせる。ログに商品ごとの状態(買える・売り切れ・未陳列・在庫不明)と予定の販売開始時刻を残す。お店からアクセスを制限されたあとは1分間開始できない。' },
  { v: '1.6.0', note: '有料版: 商品は、どの行も同じ「プルダウン+個数」で選ぶ(10個まで)。一覧に出た商品のうち買えるものを、まとめて1つのチェックアウトへ(売り切れは入れない)。12時ちょうどのカートリンクはやめ、確認は販売開始の6秒後から0.4秒ごと。' },
  { v: '1.5.10', note: '有料版: 商品名をプルダウンで選ぶと、URL の欄にその商品のカートリンクが自動で入る(入力の手間を省く)。選んでいる途中に画面が作り直されて選べないことがあったのを修正。' },
  { v: '1.5.9', note: '有料版: 設定で「一覧から商品を選ぶ」を追加(63商品)。選ぶとカートリンクを表示し、販売開始と同時にそのリンクを1回だけ開く(チェックアウトに着かなければ、商品名で一覧から探す)。' },
  { v: '1.5.8', note: '画面の名前を「メロジョイ購入ツール」に。自動購入の説明と、無料版の商品欄の説明を短くした。ライセンスが使えなくなったとき、古いライセンスの欄が「有効」のまま残る問題を修正。' },
  { v: '1.5.7', note: '無料版の商品の選び方を変更(決まった商品の一覧の中から、トップページに出て買えるものを1個。一覧は設定の商品名に表示)。' },
  { v: '1.5.6', note: '無料版を追加(ライセンス未認証のときは無料版。トップページに新しく出た商品を1個。商品名・種類・個数・複数の商品・URLの指定は有料版)。キーを入れると、その場で有料版。' },
  { v: '1.5.5', note: '自動更新の確認用(動作は 1.5.4 と同じ)。' },
  { v: '1.5.4', note: '自動更新に対応(スクリプトに更新の取得先を追加)。動作は 1.5.3 と同じ。' },
  { v: '1.5.3', note: '高速モードは一覧ページだけを、0.2秒ごとに(前の返事を待たずに)読む。一覧のデータ版は読まない。一覧ページは商品の並びの部分だけを読む(転送量が約4分の1)。' },
  { v: '1.5.2', note: '一覧ページの商品の枠の「カートに追加」ボタンが押せれば、商品データを待たずにチェックアウトへ(12-12: 商品が出てから約4秒、商品データが読めなかった)。商品データも毎回作り直したものを読む。' },
  { v: '1.5.1', note: '販売価格の表記を 1,980円に変更(動作は 1.5.0 と同じ)。' },
  { v: '1.5.0', note: '一覧のデータで見つかったら、一覧ページを待たずにチェックアウトへ。見つけてからの処理を短縮。カートの画面で間違って止まることがある問題を修正。' },
  { v: '1.4.9', note: '高速モードで、一覧ページ(毎回作り直したもの)と一覧のデータ版を同時に確認。データ版で見つかれば、そのままチェックアウトへ。どちらが何秒で見つけたかをログに残す。' },
  { v: '1.4.8', note: 'お店の返事が返ってこないと、高速モードの確認が止まったままになることがある不具合を修正(3秒で打ち切って読み直す)。確認が続いていることを2秒ごとにログに残す。' },
  { v: '1.4.7', note: '高速モードで商品を見つけたら、カートに入れずに、その商品・数量だけのチェックアウトを直接開くようにした(混んでいるときに数秒早くなる)。' },
  { v: '1.4.6', note: 'ページを開いたあとに「開始」したときや、「停止→開始」したときに、再読み込みするまで動かなかった不具合を修正。' },
  { v: '1.4.5', note: '販売開始の直後、画面を切り替えずに確認している間の進み具合(確認の回数・経過秒数・いまの様子)を、パネルに表示するようにした。' },
  { v: '1.4.4', note: 'カートに入らなかったとき・通信が途切れたときに止まる不具合と、ページの読み込み中に12時をまたぐと動かない不具合を修正。販売開始前のカートの確認と、原因の特定のためのログを追加。' },
  { v: '1.4.3', note: '商品ページで「予期しないエラー」になって止まる不具合と、一覧ページのURLに「?variant=」が付いているとカートに入れられない不具合を修正。高速モードのログも読みやすくした。' },
  { v: '1.4.2', note: '販売開始の時刻を過ぎてから「開始」を押したときは、すぐ動き出すようにした(テスト用)。高速モードで、カートに入れる直前の再確認を追加。' },
  { v: '1.4.1', note: '高速モードの記録を充実(通信ごとの時間と結果、商品が見えた時刻、画面に着いた時刻、端末の時計のずれの推定)。' },
  { v: '1.4.0', note: '高速モード: 販売開始の直後、画面を切り替えずに、裏で商品を探して、カートに入れ、チェックアウトへ(自動購入オンのとき)。' },
  { v: '1.3.3', note: '設定は、URL・複数行の商品名・種類(任意)。ログ画面に「ログをすべてコピー」を追加。' },
  { v: '1.3.2', note: '設定を整理(表示用の商品名の欄を廃止)。ログ画面に「ログをすべてコピー」を追加。' },
  { v: '1.3.1', note: '実機のログで分かった不具合の修正(今すぐ購入での在庫判断、追加ボタンの探し方、手動でのチェックアウト到達、確認が必要の誤表示)。再読み込みを約2秒おき・最大60回に。' },
  { v: '1.3.0', note: '商品名のキーワードを、複数書けるようにした(1行に1つ。上が優先)。' },
  { v: '1.2.0', note: '商品URLが販売開始まで出ない場合に、トップページから商品名のキーワードで探して開く機能、種類(選択肢)の選択、「今すぐ購入」への対応、入力内容の保持、診断情報のコピー、ビルドIDの表示。' },
  { v: '1.1.0', note: '本番のお店での自動購入(設定でオンにしたときだけ動く。既定はオフ)を追加。' },
  { v: '1.0.0', note: '初回リリース。販売開始のカウントダウン・通知、在庫の表示補助、デモモード、ログ、設定の保存。' },
];
export const SUPPORTED = 'iPhone / Safari / Userscripts アプリ(iOS 15.1 以上の表記。実機で確認できた環境のみ「確認済み」としています)';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const yen = (n: number | null) => (n === null ? '上限なし' : `${n.toLocaleString('ja-JP')}円`);

export interface AppDeps {
  doc: Document;
  win: Window & typeof globalThis;
  kv: Kv;
  feedback: Feedback;
  version: string;
  /** ビルドごとの識別子(日時)。画面・ログ・診断情報に出す */
  build?: string;
  now?: () => number;
  /** ライセンス認証。null なら認証なしで動く(開発・テスト用ビルドのみ) */
  license?: LicenseClient | null;
  /** お問い合わせ先の案内文(認証画面に表示) */
  supportContact?: string;
}

export interface AppHandle {
  rt: Runtime;
  host: HTMLElement;
  /** 選べるデモのシナリオ(テストでもアプリと同じ定義を使う) */
  scenarios: Scenario[];
  license: LicenseClient | null;
  checkLicense(): Promise<void>;
  /** テスト用: 画面の更新を1回進める */
  tick(): Promise<void>;
  /** テスト用: デモを開始する */
  runDemo(scenario: Scenario, cfgOverride?: Partial<MockCfg>): Promise<DemoSession>;
  destroy(): void;
}

interface UiPrefs {
  expanded: boolean;
  tutorialDone: boolean;
  /** 閉じたときのボタンの位置(動かせる範囲に対する割合 0〜1。左上が 0,0)。無ければ右下(v1.6.2) */
  pos?: { rx: number; ry: number };
}

/** 保存してあるボタンの位置が正しい形か(壊れていれば使わない = 右下) */
export function validPillPos(p: unknown): { rx: number; ry: number } | undefined {
  const o = p as { rx?: unknown; ry?: unknown } | null | undefined;
  if (!o || typeof o.rx !== 'number' || typeof o.ry !== 'number' || !Number.isFinite(o.rx) || !Number.isFinite(o.ry)) return undefined;
  return { rx: Math.min(1, Math.max(0, o.rx)), ry: Math.min(1, Math.max(0, o.ry)) };
}

export async function mountApp(d: AppDeps): Promise<AppHandle> {
  const { doc, win, kv, feedback } = d;
  const now = d.now ?? (() => Date.now());

  await migrate(kv);
  let prefs: UiPrefs = { expanded: true, tutorialDone: false, ...(await kv.get<Partial<UiPrefs>>('ui-prefs', {})) };
  const savePrefs = () => kv.set('ui-prefs', prefs);
  /** 手で記録した購入の結果(この端末の中だけ。ツールは購入の完了を自動では判断しない) */
  let records: PurchaseRecord[] = validRecords(await kv.get<unknown>('purchase-records', []));
  /** 名前付きの購入設定プリセット(この端末の中だけ。自動購入・秘密・通知の項目は入れない) */
  let presets: Preset[] = validPresets(await kv.get<unknown>('presets', []));
  /** カタログの価格・確認日の、端末内の反映(通常の取得で読めた商品データのうち、検証に通ったものだけ。ID・名前・型番は変えない) */
  let overlay: Overlay = validOverlay(await kv.get<unknown>('catalog-overlay', {}));
  // 通信品質(既存のHTTPリクエスト1回ごとの実測ms。種別・ms・結果だけ。URLは保存しない)
  let localStore: Storage | null = null;
  try {
    localStore = win.localStorage ?? null;
  } catch {
    /* 使えない環境では、未保存分の退避なしで続ける */
  }
  const netSink = createNetSink({
    kv,
    local: localStore,
    pageId: `p${now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
  });
  await netSink.load();
  const recordNet = netSink.record;
  const flushNet = () => void netSink.flush();
  // 画面遷移・終了・非表示のときは、未保存分をすぐ退避する(5秒のタイマーを待たない)
  win.addEventListener('pagehide', flushNet);
  const onHiddenFlush = () => {
    if (doc.visibilityState === 'hidden') flushNet();
  };
  doc.addEventListener('visibilitychange', onHiddenFlush);
  let presetMsg = '';
  let presetNameDraft = '';
  const observe = (o: { title: string; variants: { id: number; name: string; price: number | null }[] }): void => {
    const today = toJst(now()).date;
    let next = overlay;
    for (const v of o.variants) next = applyObservation(next, { variantId: v.id, title: o.title, variantName: v.name, price: v.price }, today);
    if (next === overlay) return;
    overlay = next;
    void kv.set('catalog-overlay', overlay);
  };

  let screen: Screen = 'main';
  let warnings: string[] = [];
  /** 高速モード・再読み込みの進み具合(5分たったら出さない) */
  let progress: Progress | null = null;
  const PROGRESS_TTL = 5 * 60_000;
  const activeProgress = (): Progress | null => (progress && now() - progress.at < PROGRESS_TTL && state?.run.running ? progress : null);
  /** 進み具合を、画面を作り直さずに書き換える(高速モードは約0.2秒おきに更新するため) */
  function showProgress(p: Progress) {
    const prevShort = activeProgress()?.short;
    progress = p;
    const el = q('progress');
    const pill = q('pill-progress');
    if (el) el.textContent = p.text;
    if (pill) pill.textContent = p.short;
    if (el || pill || prevShort === p.short) return;
    // 初めて出すとき・見出しが変わったときだけ、作り直す(設定・ログの画面は作り直さない)
    if (!prefs.expanded || screen === 'main') render();
  }

  let notices: Notice[] = [];
  let state: AppState | null = null;
  let logs: LogEntry[] = [];
  let lastKey = '';
  let demo: DemoSession | null = null;
  let demoPicker = false;
  let tutorialStep = prefs.tutorialDone ? -1 : 0;
  let fieldErrors: Record<string, string> = {};
  let settingsFlash = '';
  let confirmClear = false;
  let confirmReset = false;
  let hiddenAt: number | null = null;
  let controller: Controller | null = null;
  /** 見張り(Controller)が止まったままなら作り直す。起動の最後で中身を入れる */
  let ensureController: (why: string, force?: boolean) => void = () => undefined;
  // 入力エラーで再描画しても、打った内容が消えないよう、直前の入力を覚えておく
  let settingsDraft: Record<string, string | boolean> | null = null;
  /** 2つ目以降のアイテムの、打ちかけの内容(null なら、保存してある内容を表示する) */
  let itemsDraft: ItemRow[] | null = null;
  /** 設定画面の「詳細設定」を、利用者が開いたか */
  let detailsOpen = false;
  let settingsDirty = false;
  // ライセンス認証の状態
  const license = d.license ?? null;
  let lic: LicenseStatus | null = null;
  let licFlash: { tone: 'ok' | 'err'; text: string } | null = null;
  let licBusy = false;
  let showResetForm = false;
  let confirmRelease = false;
  // 画面を描き直しても(エラー表示など)、入力途中の内容が消えないように保持する
  const draft = { key: '', rKey: '', rReason: '', rContact: '' };
  /**
   * 無料版・有料版(2026-12-12)。ライセンスの認証が済んでいなければ無料版(Mellojoy 版だけ。ほかのお店の版は、これまでどおり認証が必要)。
   * 無料版でも、すぐに使える(認証の画面で止めない)。有料版に切り替えるときだけ、認証の画面を開く。
   */
  const hasFreeTier = PROFILE.id === 'mellojoy';
  const tier = (): Tier => (!license || lic?.state === 'licensed' ? 'paid' : 'free');
  const isFree = () => hasFreeTier && tier() === 'free';
  /** 認証の画面を出しているか(無料版から「有料版に切り替える」を押したとき。無料版の無い版は、未認証なら常に) */
  let showLicense = false;
  const isLocked = () => !!license && lic?.state !== 'licensed' && (!hasFreeTier || showLicense);
  /** 動かしてよいか(無料版も動く。無料版の無い版で未認証のときだけ止める) */
  const blocked = () => !!license && lic?.state !== 'licensed' && !hasFreeTier;

  const rt = createRuntime({
    kv,
    feedback,
    version: d.version,
    now,
    tier: () => (isFree() ? 'free' : 'paid'),
    onNotice: (n) => {
      notices = [...notices, n].slice(-3);
      prefs = { ...prefs, expanded: true };
      void savePrefs();
      void refresh(true);
    },
    openLive: (url) => win.location.assign(url),
    openDemo: () => {
      demoPicker = true;
      void refresh(true);
    },
  });

  function addWarning(text: string) {
    if (!warnings.includes(text)) warnings = [...warnings, text].slice(-3);
    void refresh(true);
  }

  // ---------------------------------------------------------------- DOM
  const host = doc.createElement('div');
  host.id = 'stock-assist-host';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${CSS}</style><div id="layer"></div>`;
  const layer = root.getElementById('layer') as HTMLElement;
  doc.documentElement.append(host);

  const q = <T extends HTMLElement = HTMLElement>(id: string): T | null => layer.querySelector(`[data-testid="${id}"]`);
  const on = (id: string, ev: string, fn: (e: Event) => void) => q(id)?.addEventListener(ev, fn);

  // ---------------------------------------------------------------- 閉じたときのボタン(上下左右に動かせる。v1.6.2)
  // 位置は「動かせる範囲に対する割合」で覚える(画面の回転・大きさが変わっても、同じあたりに出て、画面からはみ出さない)。
  // 端には吸い寄せない。8px 以上動かしたときだけドラッグとみなし、そのときは開かない(軽く触れて開く、とは区別する)。
  const PILL_MARGIN = 8;
  const DRAG_START_PX = 8;
  /** 押している指(マウス)。押している間・動かしている間は、画面を作り直さない(ボタンが消えないように) */
  let press: { id: number; el: HTMLElement; sx: number; sy: number; sl: number; st: number; moved: boolean; at: number } | null = null;
  let suppressClick = false;
  let renderPending = false;
  const viewSize = () => ({ w: win.innerWidth || doc.documentElement.clientWidth, h: win.innerHeight || doc.documentElement.clientHeight });
  const clampN = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  /** 自由な位置に置く準備(右下の既定の置き方をやめる) */
  function freePill(el: HTMLElement): void {
    el.style.position = 'fixed';
    el.style.margin = '0';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
  }
  /** 保存してある位置に置く。無ければ、これまでどおり右下(CSS のまま) */
  function placePill(el: HTMLElement): void {
    const pos = validPillPos(prefs.pos);
    if (!pos) return;
    freePill(el);
    const { w, h } = viewSize();
    const maxL = w - el.offsetWidth - PILL_MARGIN;
    const maxT = h - el.offsetHeight - PILL_MARGIN;
    el.style.left = `${Math.round(clampN(PILL_MARGIN + pos.rx * (maxL - PILL_MARGIN), PILL_MARGIN, maxL))}px`;
    el.style.top = `${Math.round(clampN(PILL_MARGIN + pos.ry * (maxT - PILL_MARGIN), PILL_MARGIN, maxT))}px`;
  }
  function onPillDown(e: PointerEvent): void {
    if (press && Date.now() - press.at < 10_000) return; // 2本目の指は無視する
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    // 新しく触れた: 前のドラッグの「開かない」は、ここで終わり(ドラッグの直後に、すぐ触れても開く)
    suppressClick = false;
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    press = { id: e.pointerId, el, sx: e.clientX, sy: e.clientY, sl: r.left, st: r.top, moved: false, at: Date.now() };
  }
  function onPillMove(e: PointerEvent): void {
    const p = press;
    if (!p || e.pointerId !== p.id) return;
    const dx = e.clientX - p.sx;
    const dy = e.clientY - p.sy;
    if (!p.moved) {
      if (Math.hypot(dx, dy) < DRAG_START_PX) return;
      p.moved = true;
      try {
        p.el.setPointerCapture(e.pointerId);
      } catch {
        /* 使えなくても、画面全体で動きを受けているので動かせる */
      }
      freePill(p.el);
    }
    if (e.cancelable) e.preventDefault();
    const { w, h } = viewSize();
    p.el.style.left = `${Math.round(clampN(p.sl + dx, PILL_MARGIN, w - p.el.offsetWidth - PILL_MARGIN))}px`;
    p.el.style.top = `${Math.round(clampN(p.st + dy, PILL_MARGIN, h - p.el.offsetHeight - PILL_MARGIN))}px`;
  }
  function onPillUp(e: PointerEvent): void {
    const p = press;
    if (!p || e.pointerId !== p.id) return;
    press = null;
    if (p.moved) {
      // 動かしたあとの「クリック」では開かない
      suppressClick = true;
      setTimeout(() => (suppressClick = false), 400);
      const { w, h } = viewSize();
      const r = p.el.getBoundingClientRect();
      const spanL = w - r.width - 2 * PILL_MARGIN;
      const spanT = h - r.height - 2 * PILL_MARGIN;
      prefs = { ...prefs, pos: { rx: spanL > 0 ? clampN((r.left - PILL_MARGIN) / spanL, 0, 1) : 1, ry: spanT > 0 ? clampN((r.top - PILL_MARGIN) / spanT, 0, 1) : 1 } };
      void savePrefs();
    }
    if (renderPending) {
      renderPending = false;
      // 離したあとの「クリック」が届いてから作り直す(先に作り直すと、軽く触れて開く操作が消える。
      // 指で触れたときの click は、離してから少し遅れて届くことがあるため、触れただけのときは 0.5秒待つ)
      setTimeout(() => render(), p.moved ? 0 : 500);
    }
  }
  /** 画面の回転・大きさの変化: 覚えている位置に置き直す(はみ出さないように) */
  function onViewportChange(): void {
    // 指を離した通知が届かず press が残っても、10秒たてば無効(onPillDown と同じ基準)。残ったままだと回転で置き直されない
    if (press?.moved && Date.now() - press.at < 10_000) return;
    const el = q('expand');
    if (el) placePill(el);
  }

  // ---------------------------------------------------------------- 状態の読み込み
  async function refresh(force = false) {
    const res = await rt.call<AppState>({ t: 'state' });
    if (res.ok) state = res.data;
    logs = (await rt.store.getLogs()).slice(-100);
    const key = JSON.stringify([state, logs.length, logs.at(-1)?.ts, warnings, notices.map((n) => n.id), demoPicker, !!demo]);
    if (force || key !== lastKey) {
      lastKey = key;
      render();
    }
  }

  function view(): StatusView {
    if (!state) return { key: 'unset', label: '未設定', tone: 'gray', detail: '' };
    return statusView(state.run, state.flow, state.activeProduct, now());
  }

  function captureSettingsDraft() {
    const g = (id: string) => (layer.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-testid="${id}"]`)?.value ?? '');
    const c = (id: string) => layer.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)?.checked ?? false;
    if (!layer.querySelector('[data-testid="f-url"]')) return;
    settingsDraft = {
      'f-url': g('f-url'), 'f-qty': g('f-qty'), 'f-max': g('f-max'), 'f-time': g('f-time'),
      'f-keyword': g('f-keyword'), 'f-options': g('f-options'), 'f-auto': c('f-auto'), 'f-first-scope': g('f-first-scope') || 'wanted',
    };
    readRows();
  }

  /** 画面の、2つ目以降のアイテムの入力欄を読む(画面に無ければ、何もしない) */
  function readRows(): void {
    const els = [...layer.querySelectorAll<HTMLElement>('[data-item-row]')];
    if (!layer.querySelector('[data-testid="item-add"]')) return;
    const g = (el: HTMLElement, k: string) => el.querySelector<HTMLInputElement>(`[data-k="${k}"]`)?.value ?? '';
    itemsDraft = els.map((el) => ({
      keyword: g(el, 'keyword'),
      detail: g(el, 'detail'),
      quantity: g(el, 'qty'),
      url: g(el, 'url'),
      ...(el.querySelector<HTMLInputElement>('[data-k="backup"]')?.checked && !el.querySelector<HTMLInputElement>('[data-k="backup"]')?.disabled ? { backup: true } : {}),
    }));
  }
  const rowsOf = (s: AppState): ItemRow[] =>
    itemsDraft ??
    (s.product ? productItems(s.product).slice(1) : []).map(itemToDraft);

  // ---------------------------------------------------------------- 描画
  function render() {
    if (!state) return;
    // 入力中は作り直さない(入力位置が飛ぶため)
    if ((screen === 'settings' || isLocked()) && (root.activeElement instanceof HTMLInputElement || root.activeElement instanceof HTMLTextAreaElement || root.activeElement instanceof HTMLSelectElement)) return;
    // 設定画面で、打ちかけの内容があるときは、作り直す前に覚えておく(作り直しで、入力が消えないように)
    if (screen === 'settings' && settingsDirty) captureSettingsDraft();
    // ボタンを押している・動かしている間は作り直さない(離したあとで作り直す)
    if (press && Date.now() - press.at < 10_000) {
      renderPending = true;
      return;
    }
    press = null;
    const s = state;
    const locked = isLocked();
    const v: StatusView = locked && !hasFreeTier ? { key: 'unset', label: '未認証', tone: 'orange', detail: 'ライセンス認証が必要です。' } : view();
    if (demo) {
      demoOverlay(v); // 既存の要素を使い回す(iframe を壊さない)
      return;
    }
    layer.innerHTML = '';
    if (tutorialStep >= 0) {
      layer.insertAdjacentHTML('beforeend', tutorialHtml());
    }
    if (!prefs.expanded) {
      layer.insertAdjacentHTML(
        'beforeend',
        `<div class="wrap"><button class="pill" data-testid="expand" aria-label="${esc(PROFILE.appTitle)} を開く"><span>${esc(PROFILE.appTitle)}</span><span class="badge ${v.tone}" style="padding:2px 8px;font-size:12px" data-testid="pill-status">${esc(v.label)}</span>${activeProgress() ? `<span class="pill-progress" data-testid="pill-progress">${esc(activeProgress()!.short)}</span>` : ''}</button></div>`,
      );
      const pillEl = q('expand');
      if (pillEl) {
        placePill(pillEl);
        pillEl.addEventListener('pointerdown', onPillDown);
      }
      on('expand', 'click', async () => {
        if (suppressClick) {
          suppressClick = false;
          return;
        }
        prefs = { ...prefs, expanded: true };
        await savePrefs();
        render();
      });
      if (demoPicker) layer.insertAdjacentHTML('beforeend', demoPickerHtml());
      wireTutorial();
      return;
    }
    const gate = locked && screen !== 'about';
    const body = gate
      ? licenseGateHtml()
      : screen === 'main'
        ? mainHtml(s, v)
        : screen === 'settings'
          ? settingsHtml(s)
          : screen === 'logs'
            ? logsHtml()
            : aboutHtml(s);
    layer.insertAdjacentHTML(
      'beforeend',
      `<div class="wrap"><div class="sheet" role="region" aria-label="${esc(PROFILE.appTitle)}"><div class="pad">
        <div class="head"><span class="title">${esc(PROFILE.appTitle)}</span><button class="ico" data-testid="collapse" aria-label="折りたたむ">▾</button></div>
        ${body}</div>
        <nav class="tabs" aria-label="画面の切り替え">
          ${(['main', 'settings', 'logs', 'about'] as Screen[]).map((k) => `<button data-testid="tab-${k}" ${screen === k ? 'aria-current="true"' : ''}>${{ main: 'メイン', settings: '設定', logs: 'ログ', about: '使い方' }[k]}</button>`).join('')}
        </nav></div></div>`,
    );
    if (demoPicker) layer.insertAdjacentHTML('beforeend', demoPickerHtml());
    on('collapse', 'click', async () => {
      prefs = { ...prefs, expanded: false };
      await savePrefs();
      render();
    });
    for (const k of ['main', 'settings', 'logs', 'about'] as Screen[])
      on(`tab-${k}`, 'click', () => {
        screen = k;
        fieldErrors = {};
        settingsFlash = '';
        confirmClear = confirmReset = false;
        void refresh(true); // 最新のログ・状態を読み直してから表示する
      });
    if (gate) wireLicenseGate();
    else {
      if (screen === 'main') wireMain();
      if (screen === 'settings') wireSettings(s);
      if (screen === 'logs') wireLogs();
    }
    if (screen === 'about') wireAbout();
    wireTutorial();
    updateClock();
  }

  // ---------------------------------------------------------------- ライセンス認証
  const SUPPORT = d.supportContact ?? 'noteの購入ページに記載のお問い合わせ先までご連絡ください。';

  function licenseGateHtml(): string {
    const note = lic?.note ? `<div class="warn" role="alert" data-testid="lic-note">${esc(lic.note)}</div>` : '';
    const flash = licFlash ? `<div class="${licFlash.tone === 'ok' ? 'notice' : 'warn'}" role="alert" data-testid="lic-flash">${esc(licFlash.text)}</div>` : '';
    return `
      <h3 style="margin-top:6px">${hasFreeTier ? '有料版への切り替え(ライセンス認証)' : 'ライセンス認証'}</h3>
      <p class="note" style="margin-top:0">${hasFreeTier ? '有料版のライセンスキーを入れると、無料版の制限がすべて外れます(入れ直しは不要)。' : `${esc(PROFILE.appTitle)} のご利用には、購入者向けのライセンスキーによる認証が必要です。`}認証はこの端末の Safari 上で完結します。</p>
      ${hasFreeTier ? `<div class="row"><button class="b sub small" data-testid="lic-back-free">無料版のまま使う</button><a class="b pink small" data-testid="buy-paid-gate" href="${esc(PAID_PURCHASE_URL)}" target="_blank" rel="noopener" style="text-align:center;text-decoration:none">有料版を購入する(note)</a></div>` : ''}
      ${note}${flash}
      <label class="f">ライセンスキー<input type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" data-testid="lic-key" value="${esc(draft.key)}" placeholder="SAM-XXXX-XXXX-XXXX-XXXX"></label>
      <div class="row"><button class="b" data-testid="lic-activate" ${licBusy ? 'disabled' : ''}>${licBusy ? '確認しています…' : '認証する'}</button></div>
      <h3>ライセンスキーの入手</h3>
      <p class="note" style="margin-top:0">noteで購入後、記事内の案内に沿ってライセンスの発行を申請してください。購入の確認ができ次第、キーをお送りします。</p>
      <h3>機種変更・端末の紛失</h3>
      <p class="note" style="margin-top:0">機種変更は無料です。古い端末が使える場合は、古い端末の「設定」で登録を解除してから、新しい端末でキーを入力してください。古い端末が使えない場合は、下の申請をお送りください。</p>
      <div class="row"><button class="b sub small" data-testid="lic-reset-toggle">${showResetForm ? '申請を閉じる' : '端末が使えない場合の申請'}</button></div>
      ${
        showResetForm
          ? `<label class="f">ライセンスキー<input type="text" autocomplete="off" autocapitalize="characters" data-testid="lic-reset-key" value="${esc(draft.rKey)}" placeholder="SAM-XXXX-XXXX-XXXX-XXXX"></label>
             <label class="f">状況<input type="text" autocomplete="off" data-testid="lic-reset-reason" value="${esc(draft.rReason)}" placeholder="例: 端末を紛失した"></label>
             <label class="f">ご連絡先(必須)<input type="text" autocomplete="off" data-testid="lic-reset-contact" value="${esc(draft.rContact)}" placeholder="返信を受け取れるメールアドレスなど"></label>
             <div class="row"><button class="b small" data-testid="lic-reset-send">申請を送る</button></div>`
          : ''
      }
      <h3>お問い合わせ</h3><p class="note" style="margin-top:0" data-testid="lic-support">${esc(SUPPORT)}</p>`;
  }

  function wireLicenseGate() {
    // 入力のたびに下書きへ保存する
    const track = (id: string, k: keyof typeof draft) => q<HTMLInputElement>(id)?.addEventListener('input', (e) => void (draft[k] = (e.target as HTMLInputElement).value));
    track('lic-key', 'key');
    track('lic-reset-key', 'rKey');
    track('lic-reset-reason', 'rReason');
    track('lic-reset-contact', 'rContact');
    on('lic-back-free', 'click', () => {
      showLicense = false;
      licFlash = null;
      render();
    });
    on('lic-activate', 'click', async () => {
      if (!license || licBusy) return;
      const key = q<HTMLInputElement>('lic-key')?.value ?? '';
      licBusy = true;
      licFlash = null;
      render();
      const r = await license.activate(key);
      licBusy = false;
      lic = await license.status();
      licFlash = r.ok ? { tone: 'ok', text: hasFreeTier ? '認証しました。有料版の機能(商品名・種類・個数・複数のアイテム・URLの指定)が使えます。' : '認証しました。' } : { tone: 'err', text: r.message };
      if (r.ok) showLicense = false;
      void rt.store.addLog({ product: '-', event: r.ok ? 'ライセンス認証に成功' : 'ライセンス認証に失敗', state: r.ok ? 'license' : 'license_error', ...(r.ok ? {} : { error: r.error }) }, now());
      await refresh(true);
    });
    on('lic-reset-toggle', 'click', () => {
      showResetForm = !showResetForm;
      render();
    });
    on('lic-reset-send', 'click', async () => {
      if (!license) return;
      const contact = (q<HTMLInputElement>('lic-reset-contact')?.value ?? '').trim();
      if (contact.length < 3) {
        // 連絡先が無いと、管理者が返信できない
        licFlash = { tone: 'err', text: 'ご連絡先を入力してください(返信を受け取れるメールアドレスなど)。' };
        return render();
      }
      const r = await license.requestReset(q<HTMLInputElement>('lic-reset-key')?.value ?? '', q<HTMLInputElement>('lic-reset-reason')?.value ?? '', contact);
      licFlash = r.ok ? { tone: 'ok', text: '申請を受け付けました。内容を確認のうえ、ご連絡します。' } : { tone: 'err', text: r.message };
      if (r.ok) showResetForm = false;
      render();
    });
  }

  /** 無料版・有料版の表示と、有料版への導線(無料版のときだけ購入の案内を出す) */
  function tierHtml(): string {
    if (!hasFreeTier || !license) return '';
    if (!isFree()) return `<div style="margin-top:6px"><span class="badge green" data-testid="tier-badge">有料版</span></div>`;
    return `<div class="box" data-testid="tier">
      <span class="badge orange" data-testid="tier-badge">無料版</span>
      <p class="note" style="margin:6px 0">無料版は商品の指定ができません(ランダムに1つ購入します)。商品・種類・個数・複数のアイテム・URLの指定は、有料版で使えます(入れ直しは不要。ライセンスキーを入れるだけ)。</p>
      <div class="row"><a class="b pink small" data-testid="buy-paid" href="${esc(PAID_PURCHASE_URL)}" target="_blank" rel="noopener" style="text-align:center;text-decoration:none">有料版を購入する(note)</a><button class="b sub small" data-testid="to-license">ライセンスキーを入力</button></div>
    </div>`;
  }
  function wireTier() {
    on('to-license', 'click', () => {
      showLicense = true;
      licFlash = null;
      render();
    });
  }

  function licenseCardHtml(): string {
    // 認証が有効なときだけ出す(無効・解除済みのキーの情報が端末に残っていても「有効」と見せない。v1.5.8)
    if (!license || !lic || lic.state !== 'licensed') return '';
    const last = lic.lastVerifiedAt ? `${toJst(lic.lastVerifiedAt).date} ${toJst(lic.lastVerifiedAt).time.slice(0, 5)}` : '-';
    const masked = lic.keyHint ? `SAM-****-****-****-${esc(lic.keyHint)}` : '-';
    return `<div class="box" data-testid="lic-card">
      <h3 style="margin-top:0">ライセンス</h3>
      <div class="grid">
        <div>状態 <b data-testid="lic-state">有効</b></div><div>登録 <b data-testid="lic-installs">1/1</b></div>
        <div>キー <b data-testid="lic-masked">${masked}</b></div><div>最終認証 <b data-testid="lic-last">${esc(last)}</b></div>
        <div>バージョン <b>v${esc(d.version)}</b>${d.build ? ` <span style="color:#6b7280">(${esc(d.build)})</span>` : ''}</div>
      </div>
      ${licFlash ? `<div class="${licFlash.tone === 'ok' ? 'notice' : 'warn'}" role="alert" data-testid="lic-flash">${esc(licFlash.text)}</div>` : ''}
      <p class="note" style="margin-top:6px">機種変更は無料です。古い端末でこのボタンを押して登録を解除すると、新しい端末で認証できます(30日に1回まで)。</p>
      <div class="row"><button class="b sub small" data-testid="lic-release">${confirmRelease ? '本当に解除する(もう一度タップ)' : '機種変更の手続き(登録を解除)'}</button></div>
    </div>`;
  }

  function wireLicenseCard() {
    on('lic-release', 'click', async () => {
      if (!license) return;
      if (!confirmRelease) {
        confirmRelease = true;
        return render();
      }
      confirmRelease = false;
      await rt.call({ t: 'stop' });
      const r = await license.release();
      lic = await license.status();
      licFlash = r.ok ? { tone: 'ok', text: '登録を解除しました。新しい端末でライセンスキーを入力してください。' } : { tone: 'err', text: r.message };
      void rt.store.addLog({ product: '-', event: r.ok ? 'ライセンスの登録を解除' : '登録の解除に失敗', state: r.ok ? 'license' : 'license_error', ...(r.ok ? {} : { error: r.error }) }, now());
      await refresh(true);
    });
  }

  /** 販売開始の直前や購入フローの最中は、認証の通信を避ける(購入支援の処理に遅延を出さない) */
  function shouldDeferLicense(): boolean {
    const st = state as AppState | null;
    if (!st?.run.running) return false;
    if (st.flow && st.flow.step !== 'watching') return true;
    return st.run.nextSaleAt !== null && st.run.nextSaleAt - now() < 5 * 60_000;
  }

  async function backgroundLicense(force = false) {
    if (!license) return;
    if (!force && shouldDeferLicense()) return;
    const before = lic?.state;
    if (force) await license.refresh();
    else await license.refreshIfNeeded();
    lic = await license.status();
    if (lic.state !== 'licensed' && before === 'licensed') {
      // 認証が失効した(無効化・期限切れ)。実行中なら止める。
      await rt.call({ t: 'stop' });
      if (demo) {
        await demo.end();
        demo = null;
        demoEl = null;
      }
      void rt.store.addLog({ product: '-', event: hasFreeTier ? 'ライセンスが無効になったため停止(無料版に戻りました)' : 'ライセンスが無効になったため停止', state: 'license_error', error: lic.state }, now());
    }
    await refresh(true);
  }

  // ---------------------------------------------------------------- メイン画面
  function mainHtml(s: AppState, v: StatusView): string {
    const p = s.activeProduct ?? s.product;
    const running = s.run.running;
    const noticeHtml = notices
      .map((n) => `<div class="notice" role="status"><div><b>${esc(n.title)}</b>${esc(n.message)}</div><button class="x" data-testid="notice-x-${n.id}" aria-label="閉じる">×</button></div>`)
      .join('');
    const warnHtml = warnings.map((w) => `<div class="warn" role="alert">${esc(w)}</div>`).join('');
    return `
      ${noticeHtml}${warnHtml}
      ${tierHtml()}
      <section class="statusbar" data-tone="${v.tone}" data-testid="statusbar">
        <div class="st-label">いまの状態</div>
        <span class="badge ${v.tone}" data-testid="status">${esc(v.label)}</span>
        <p class="detail" data-testid="detail">${esc(v.detail)}</p>
        ${activeProgress() ? `<p class="progress" role="status" aria-live="polite" data-testid="progress">${esc(activeProgress()!.text)}</p>` : ''}
      </section>
      <div class="name" data-testid="product-name">${p ? esc(p.name) : '商品が未設定です'}</div>
      <div class="clock">現在 <span data-testid="clock">--:--:--</span>(日本時間)</div>
      <div class="count" data-testid="countdown" aria-label="販売開始までの残り時間">--:--:--</div>
      <div class="grid">
        <div>希望数量 <b data-testid="qty">${p ? p.quantity : '-'}</b></div>
        <div>価格上限 <b data-testid="max">${p ? esc(yen(p.maxPrice)) : '-'}</b></div>
        <div>販売開始 <b>${esc(s.settings.saleTime)}</b></div>
        <div>自動購入 <b data-testid="auto">${s.settings.autoPurchase ? 'ON' : 'OFF'}</b></div>
      </div>
      <div class="row">
        <button class="b go" data-testid="start" ${running ? 'disabled' : ''}>開始</button>
        <button class="b stop" data-testid="stop" ${running ? '' : 'disabled'}>停止</button>
      </div>
      <div class="row">
        <button class="b sub small" data-testid="open-product" ${p ? '' : 'disabled'}>商品ページを開く</button>
        <button class="b rehearsal small" data-testid="demo"${running ? ' disabled' : ''}>操作リハーサル(模擬のお店)</button>
      </div>
      <p class="note">Safariを開いたまま、画面を点けておいてください。画面ロック・他のアプリ・別タブにいる間は動作を保証できません。購入の決済は必ずご自身で行います。</p>`;
  }

  function wireMain() {
    wireTier();
    for (const n of notices) on(`notice-x-${n.id}`, 'click', () => ((notices = notices.filter((x) => x.id !== n.id)), render()));
    on('start', 'click', onStart);
    on('stop', 'click', onStop);
    on('open-product', 'click', () => void rt.call({ t: 'openProduct' }));
    on('demo', 'click', () => {
      demoPicker = true;
      render();
    });
  }

  async function onStart() {
    if (blocked()) {
      warnings = ['ライセンス認証が必要です。'];
      return void (await refresh(true));
    }
    warnings = [];
    const r = await rt.call({ t: 'start', mode: 'live' });
    if (!r.ok) {
      warnings = [r.message ?? '開始できませんでした。設定を確認してください。'];
      screen = 'settings';
    } else {
      void feedback.acquireWakeLock();
    }
    await refresh(true);
    if (r.ok) ensureController('開始ボタン', true);
  }

  async function onStop() {
    controller?.sleep(); // 見張りをすぐ止める(1秒ごとの確認を待たない)
    await rt.call({ t: 'stop' });
    await feedback.releaseWakeLock();
    warnings = [];
    await refresh(true);
  }

  // ---------------------------------------------------------------- 設定画面
  const dv = (id: string, fallback: string): string => (typeof settingsDraft?.[id] === 'string' ? (settingsDraft[id] as string) : fallback);
  const dc = (id: string, fallback: boolean): boolean => (typeof settingsDraft?.[id] === 'boolean' ? (settingsDraft[id] as boolean) : fallback);
  /**
   * 商品カタログ(有料版・Mellojoy 版。v1.6.0): 商品は、どの行も同じ「プルダウン+個数」で選ぶ(1つ目を特別扱いしない)。
   * 行は追加・削除できる(最大 MAX_ITEMS)。一覧に無い商品は「その他」で商品名を入力する。URL は自動(お店のトップ)。
   */
  const CATALOG_TOP = 'https://www.mellojoyjapan.com/';
  /** URL を自分で入力する方法(これまでの方法。商品ページのURL・いま開いているページから登録など)を使うか。null は保存してある設定から決める */
  let manualMode: boolean | null = null;
  const catalogAvailable = () => !isFree() && PROFILE.id === 'mellojoy';
  const useCatalog = () => catalogAvailable() && !(manualMode ?? (!!state?.product && state.product.url !== CATALOG_TOP));
  interface CatRow {
    /** '' = 未選択 / 'other' = 自分で入力 / 数字 = カタログの種類ID */
    cat: string;
    keyword: string;
    detail: string;
    qty: string;
    backup?: boolean;
  }
  let catRows: CatRow[] | null = null;
  function catRowsOf(p: Product | null): CatRow[] {
    if (catRows) return catRows;
    const toRow = (variantId: number | undefined, keyword: string, detail: string[], qty: number, backup = false): CatRow => {
      const item = variantId ? catalogById(variantId) : undefined;
      return { cat: item ? String(item.variantId) : keyword.trim() ? 'other' : '', keyword: item ? catalogKeyword(item) : keyword, detail: item ? '' : detail.join('、'), qty: String(qty || 1), ...(backup ? { backup: true } : {}) };
    };
    if (!p) return [{ cat: '', keyword: '', detail: '', qty: '1' }];
    if ((p.items?.length ?? 0) >= 2) return (p.items ?? []).map((it) => toRow(it.variantId, it.keyword, it.detail, it.quantity, it.backup === true));
    return [toRow(p.variantId, p.titleKeyword ?? '', p.optionKeywords ?? [], p.quantity)];
  }
  const catItemsOf = (rows: CatRow[]): ProductItem[] =>
    rows
      .map((r): ProductItem | null => {
        const item = /^\d+$/.test(r.cat) ? catalogById(Number(r.cat)) : undefined;
        const quantity = Number(r.qty || '1');
        if (item) return { keyword: catalogKeyword(item), detail: [], quantity, variantId: item.variantId, ...(r.backup ? { backup: true } : {}) };
        if (r.cat === 'other' && parseKeywordLines(r.keyword).length > 0)
          return draftToItem({ keyword: r.keyword, detail: r.detail, quantity: String(quantity), url: '', ...(r.backup ? { backup: true } : {}) });
        return null;
      })
      .filter((x): x is ProductItem => x !== null);
  /** URL の欄に出す値: カタログの商品だけなら、まとめたカートリンク。その他があれば、お店のトップ */
  function catUrlOf(rows: CatRow[]): string {
    const items = catItemsOf(rows);
    if (items.length === 0 || items.some((it) => !it.variantId)) return CATALOG_TOP;
    return `${CATALOG_TOP}cart/${items.map((it) => `${it.variantId}:${it.quantity}`).join(',')}`;
  }
  function catOptionsHtml(sel: string): string {
    const cat = mergedCatalog(overlay);
    const groups = [...new Set(cat.map((c) => c.group))];
    return (
      `<option value=""${sel === '' ? ' selected' : ''}>選んでください</option>` +
      groups
        .map((g) => `<optgroup label="${esc(g)}">${cat.filter((c) => c.group === g).map((c) => `<option value="${c.variantId}"${String(c.variantId) === sel ? ' selected' : ''}>${esc(c.name)}(${esc(c.code)})${c.price !== null ? ` ¥${c.price.toLocaleString('ja-JP')}` : ''}</option>`).join('')}</optgroup>`)
        .join('') +
      `<option value="other"${sel === 'other' ? ' selected' : ''}>その他(商品名を自分で入力する)</option>`
    );
  }
  function catalogBlockHtml(p: Product | null, e: (k: string) => string): string {
    const rows = catRowsOf(p);
    return `<p class="note" style="margin:0 0 4px" data-testid="cat-note">買いたい商品を選んでください(${MAX_ITEMS}個まで)。販売開始後、一覧に出た商品のうち買えるものを、まとめて1つのチェックアウトに入れます(売り切れの商品は入れません)。</p>
      <div class="f" data-testid="cat-search-box">
        <label class="f" style="margin:0">商品名・型番で探す(表記ゆれは吸収。型番は完全一致)<input type="text" autocomplete="off" data-testid="cat-search" placeholder="例: 極み・鮨 / Z072-2"></label>
        <div class="row" style="margin:4px 0"><button class="b sub small" data-testid="cat-search-go">探す</button></div>
        <div data-testid="cat-search-result" role="status" class="note" style="margin:0"></div>
      </div>
      <div data-testid="cat-rows">${rows
        .map(
          (r, i) => `<div class="item" data-cat-row="${i}" data-testid="cat-row-${i}" style="border:1px solid #ddd;border-radius:8px;padding:6px 8px;margin:6px 0">
        <div style="display:flex;justify-content:space-between;align-items:center"><b>${i + 1}つ目の商品</b><span>${rows.length > 1 ? `<button class="b sub small" data-testid="cat-up-${i}" data-cat-move="${i}" data-dir="-1" aria-label="上へ"${i === 0 ? ' disabled' : ''}>↑</button> <button class="b sub small" data-testid="cat-down-${i}" data-cat-move="${i}" data-dir="1" aria-label="下へ"${i === rows.length - 1 ? ' disabled' : ''}>↓</button> <button class="b sub small" data-testid="cat-del-${i}" data-cat-del="${i}">削除</button>` : ''}</span></div>
        <label class="f">商品名<select data-k="cat" data-testid="cat-sel-${i}" style="width:100%;font:inherit;padding:8px">${catOptionsHtml(r.cat)}</select></label>
        <div data-k="custom" data-testid="cat-custom-${i}" style="${r.cat === 'other' ? '' : 'display:none'}">
          <label class="f">商品名(自分で入力)<input type="text" autocomplete="off" data-k="keyword" data-testid="cat-kw-${i}" value="${esc(r.keyword)}"></label>
          <label class="f">種類(任意。改行・「、」・カンマで区切れます。書いた順が優先)<textarea rows="2" autocomplete="off" data-k="detail" data-testid="cat-detail-${i}" style="width:100%;box-sizing:border-box;font:inherit;padding:8px">${esc(r.detail)}</textarea></label>
        </div>
        <label class="f">個数<input type="number" inputmode="numeric" min="1" max="99" data-k="qty" data-testid="cat-qty-${i}" value="${esc(r.qty)}"></label>
        ${i > 0 ? `<label class="f" style="display:flex;gap:6px;align-items:flex-start"><input type="checkbox" data-k="backup" data-testid="cat-backup-${i}"${r.backup && !rows[i - 1]?.backup ? ' checked' : ''}${rows[i - 1]?.backup ? ' disabled' : ''}><span>${BK_HINT}</span></label>` : ''}
      </div>`,
        )
        .join('')}</div>
      ${rows.length < MAX_ITEMS ? '<div class="row"><button class="b sub small" data-testid="cat-add">+ 商品を追加</button></div>' : ''}
      ${e('items')}${e('titleKeyword')}${e('quantity')}
      <div class="row"><button class="b sub small" data-testid="mode-manual">URL を自分で入力する(これまでの方法)</button></div>
      <label class="f">URL(自動。選んだ商品のカートリンク)<input type="url" readonly data-testid="f-url" value="${esc(catUrlOf(rows))}" style="color:#555">${e('url')}</label>
      <p class="note" style="margin:0 0 4px">商品の一覧は ${CATALOG_VERSION} 時点です。販売開始と同時ではなく、一覧に商品が出てから、このリンク(買えるものだけ)を開きます。</p>`;
  }
  function wireCatalog() {
    on('mode-catalog', 'click', () => {
      manualMode = false;
      catRows = null;
      settingsDraft = null;
      settingsDirty = false;
      render();
    });
    const box = layer.querySelector<HTMLElement>('[data-testid="cat-rows"]');
    if (!box) return;
    const read = (): CatRow[] =>
      [...box.querySelectorAll<HTMLElement>('[data-cat-row]')].map((el) => {
        const g = (k: string) => el.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[data-k="${k}"]`)?.value ?? '';
        const bk = el.querySelector<HTMLInputElement>('[data-k="backup"]');
        return { cat: g('cat'), keyword: g('keyword'), detail: g('detail'), qty: g('qty'), ...(bk?.checked && !bk.disabled ? { backup: true } : {}) };
      });
    const syncUrl = () => {
      const u = q<HTMLInputElement>('f-url');
      if (u && catRows) u.value = catUrlOf(catRows);
    };
    box.addEventListener('change', (ev) => {
      const t = ev.target as HTMLElement;
      const rowEl = t.closest<HTMLElement>('[data-cat-row]');
      if (t.getAttribute('data-k') === 'cat' && rowEl) {
        const v = (t as HTMLSelectElement).value;
        const item = /^\d+$/.test(v) ? catalogById(Number(v)) : undefined;
        const kw = rowEl.querySelector<HTMLInputElement>('[data-k="keyword"]');
        if (kw) kw.value = item ? catalogKeyword(item) : v === 'other' ? (kw.value && CATALOG.some((c) => catalogKeyword(c) === kw.value) ? '' : kw.value) : '';
        const custom = rowEl.querySelector<HTMLElement>('[data-k="custom"]');
        if (custom) custom.style.display = v === 'other' ? '' : 'none';
      }
      catRows = read();
      settingsDirty = true;
      syncUrl();
    });
    box.addEventListener('input', () => {
      catRows = read();
      settingsDirty = true;
      syncUrl();
    });
    box.addEventListener('click', (ev) => {
      const mv = (ev.target as HTMLElement).closest<HTMLElement>('[data-cat-move]');
      if (mv) {
        catRows = moveItem(read(), Number(mv.getAttribute('data-cat-move')), Number(mv.getAttribute('data-dir')) as -1 | 1);
        settingsDirty = true;
        render();
        return;
      }
      const del = (ev.target as HTMLElement).closest<HTMLElement>('[data-cat-del]');
      if (!del) return;
      const i = Number(del.getAttribute('data-cat-del'));
      catRows = read().filter((_, j) => j !== i);
      settingsDirty = true;
      render();
    });
    /** 探して選ぶ: 1件に決まるときだけ自動で入れる。曖昧なときは、候補を出して、自分で選んでもらう(自動では選ばない) */
    const pick = (variantId: number) => {
      const rows = read();
      const at = rows.findIndex((r) => r.cat === '');
      const row: CatRow = { cat: String(variantId), keyword: '', detail: '', qty: '1' };
      if (at >= 0) rows[at] = { ...row, qty: rows[at]!.qty || '1' };
      else if (rows.length < MAX_ITEMS) rows.push(row);
      else return;
      catRows = rows;
      settingsDirty = true;
      render();
    };
    on('cat-search-go', 'click', () => {
      const out = q('cat-search-result');
      if (!out) return;
      const r = searchCatalog(q<HTMLInputElement>('cat-search')?.value ?? '', mergedCatalog(overlay));
      if (r.matches.length === 0) {
        out.textContent = '見つかりませんでした。言葉を変えるか、「その他」で商品名を入力してください。';
      } else if (r.auto) {
        out.textContent = `「${r.auto.name}(${r.auto.code})」を選びました。`;
        pick(r.auto.variantId);
      } else {
        out.innerHTML = `${r.matches.length}件に当てはまり、1つに決められません(自動では選びません)。候補から選んでください。<div data-testid="cat-candidates">${r.matches
          .slice(0, 12)
          .map((c) => `<button class="b sub small" style="display:block;width:100%;margin:4px 0;text-align:left;font-weight:600" data-testid="cat-cand-${c.variantId}" data-pick="${c.variantId}">${esc(c.name)}(${esc(c.code)})</button>`)
          .join('')}</div>`;
        for (const b of out.querySelectorAll<HTMLElement>('[data-pick]')) b.addEventListener('click', () => pick(Number(b.getAttribute('data-pick'))));
      }
    });
    on('mode-manual', 'click', () => {
      manualMode = true;
      settingsDirty = false;
      settingsDraft = null;
      render();
    });
    on('cat-add', 'click', () => {
      const rows = read();
      if (rows.length >= MAX_ITEMS) return;
      catRows = [...rows, { cat: '', keyword: '', detail: '', qty: '1' }];
      settingsDirty = true;
      render();
    });
  }

  function settingsHtml(s: AppState): string {
    const p = s.product;
    // 無料版: 制限する項目は、無料版の値を見せて、押せなくする(「有料版限定」)
    const free = isFree();
    const lock = free ? ' disabled' : '';
    const tag = free ? ' <span class="paid-only" data-testid="paid-only">有料版限定</span>' : '';
    const e = (k: string) => `<div class="err" data-testid="err-${k}" role="alert">${esc(fieldErrors[k] ?? '')}</div>`;
    // 詳細は、ふだんは折り畳む。中身がある・エラーがある・自分で開いたときは開いておく
    const detailOpen = detailsOpen || (p?.optionKeywords?.length ?? 0) > 0 || (p?.items?.length ?? 0) >= 2 || rowsOf(s).length > 0 || !!fieldErrors['optionKeywords'] || !!fieldErrors['items'];
    return `
      ${tierHtml()}${licenseCardHtml()}
      ${settingsFlash ? `<div class="notice" role="status" data-testid="flash">${esc(settingsFlash)}</div>` : ''}
      ${warnings.map((w) => `<div class="warn" role="alert">${esc(w)}</div>`).join('')}
      <h3>商品</h3>
      ${catalogAvailable() && !useCatalog() ? '<div class="row"><button class="b sub small" data-testid="mode-catalog">一覧から商品を選ぶ</button></div>' : ''}
      ${useCatalog() ? `${catalogBlockHtml(p, e)}
      <label class="f">価格の上限(円・1点あたり。空欄で上限なし)<input type="number" inputmode="numeric" min="1" data-testid="f-max" value="${esc(dv('f-max', String(p?.maxPrice ?? '')))}">${e('maxPrice')}</label>` : `
      <label class="f">${esc(PROFILE.urlLabel)}${tag}<input type="url" inputmode="url" autocomplete="off" data-testid="f-url" value="${esc(free ? FREE_TOP_URL : dv('f-url', p?.url ?? ''))}" placeholder="${esc(PROFILE.urlPlaceholder)}"${lock}>${e('url')}</label>
      <button class="b sub small" data-testid="from-page" style="width:100%;margin-top:6px"${lock}>いま開いているページから登録</button>
      <p class="note" style="margin:0 0 4px" data-testid="url-note">${esc(PROFILE.urlNote)}</p>
      <label class="f" data-testid="kw-wrap">商品名(複数のときは、1行に1つ。上が優先。どれか1つを含む商品を開く)${tag}<textarea rows="2" data-testid="f-keyword" style="width:100%;box-sizing:border-box;font:inherit;padding:8px" placeholder="${PROFILE.keywordPlaceholder}"${lock}>${free ? esc('無料版は商品の指定ができません(ランダムに1つ購入します)') : esc(dv('f-keyword', p?.titleKeyword ?? ''))}</textarea>${e('titleKeyword')}</label>
      <label class="f">希望数量${tag}<input type="number" inputmode="numeric" min="1" max="99" data-testid="f-qty" value="${esc(free ? String(FREE_QUANTITY) : dv('f-qty', String(p?.quantity ?? 1)))}"${lock}>${e('quantity')}</label>
      <label class="f">価格の上限(円・1点あたり。空欄で上限なし)<input type="number" inputmode="numeric" min="1" data-testid="f-max" value="${esc(dv('f-max', String(p?.maxPrice ?? '')))}">${e('maxPrice')}</label>
      <details data-testid="detail-box" style="margin:8px 0"${detailOpen ? ' open' : ''}>
        <summary data-testid="detail-toggle" style="cursor:pointer;font-weight:bold;padding:6px 0">詳細設定(種類の指定・ほかのアイテム)</summary>
      <label class="f">種類(任意。改行・「、」・カンマで区切れます。書いた順が優先。売り切れの種類は飛ばす。空なら、最初から選ばれているもの)${tag}<textarea rows="3" data-testid="f-options" style="width:100%;box-sizing:border-box;font:inherit;padding:8px" placeholder="${free ? '' : PROFILE.optionPlaceholder}"${lock}>${free ? '' : esc(dv('f-options', (p?.optionKeywords ?? []).join('\n')))}</textarea>${e('optionKeywords')}</label>
      <h4 style="margin:10px 0 4px">ほかのアイテム(2つ目以降・任意)${tag}</h4>
      ${free ? '<p class="note" style="margin:0 0 4px" data-testid="items-free">2つ目以降の商品の登録は、有料版で使えます。</p>' : `<p class="note" style="margin:0 0 4px" data-testid="items-note">${esc(PROFILE.itemsNote)}</p>`}
      ${(free ? [] : rowsOf(s))
        .map(
          (r, i) => `<div class="item" data-item-row="${i}" data-testid="item-${i}" style="border:1px solid #ddd;border-radius:8px;padding:6px 8px;margin:6px 0">
        <div style="display:flex;justify-content:space-between;align-items:center"><b>${i + 2}つ目</b><span><button class="b sub small" data-testid="item-up-${i}" data-i="${i}" data-dir="-1" aria-label="上へ"${i === 0 ? ' disabled' : ''}>↑</button> <button class="b sub small" data-testid="item-down-${i}" data-i="${i}" data-dir="1" aria-label="下へ"${i === rowsOf(s).length - 1 ? ' disabled' : ''}>↓</button> <button class="b sub small" data-testid="item-remove-${i}" data-i="${i}">削除</button></span></div>
        <label class="f">商品名<input type="text" autocomplete="off" data-k="keyword" data-testid="item-keyword-${i}" value="${esc(r.keyword)}"></label>
        <label class="f">詳細(任意。種類・キャラクターなど。改行・「、」・カンマで区切れます。書いた順が優先)<textarea rows="2" autocomplete="off" data-k="detail" data-testid="item-detail-${i}" style="width:100%;box-sizing:border-box;font:inherit;padding:8px">${esc(r.detail)}</textarea></label>
        <label class="f">個数<input type="number" inputmode="numeric" min="1" max="99" data-k="qty" data-testid="item-qty-${i}" value="${esc(r.quantity)}"></label>
        <label class="f">商品ページのURL(${PROFILE.itemUrlRequired ? '必須' : '任意'})<input type="url" inputmode="url" autocomplete="off" data-k="url" data-testid="item-url-${i}" value="${esc(r.url)}"></label>
        <label class="f" style="display:flex;gap:6px;align-items:flex-start"><input type="checkbox" data-k="backup" data-testid="item-backup-${i}"${r.backup && !(i > 0 && rowsOf(s)[i - 1]?.backup) ? ' checked' : ''}${i > 0 && rowsOf(s)[i - 1]?.backup ? ' disabled' : ''}><span>${BK_HINT}</span></label>
      </div>`,
        )
        .join('')}
      ${e('items')}
      ${free ? '' : '<div class="row"><button class="b sub small" data-testid="item-add">+ アイテムを追加</button><button class="b sub small" data-testid="item-from-page">いま開いている商品ページをアイテムに追加</button></div>'}`}
      </details>
      ${firstScopeHtml(s, e)}
      <h3>販売開始</h3>
      <label class="f">販売開始時刻(日本時間)<input type="time" data-testid="f-time" value="${esc(dv('f-time', s.settings.saleTime))}">${e('saleTime')}</label>
      <h3>自動購入(本番のお店・自己責任)</h3>
      <div class="autowarn" role="note" data-testid="auto-notice">
        ${esc(PROFILE.autoNoticeHow)}<br>
        お店の利用規約に反する使い方になることがあります。<br>
        本ツールはチェックアウト後の操作は行いません。
      </div>
      <label class="sw"><input type="checkbox" data-testid="f-auto" ${dc('f-auto', !!s.settings.autoPurchase) ? 'checked' : ''}>上の注意を読んで、自動購入をオンにする</label>
      <div class="row"><button class="b" data-testid="save">設定を保存</button></div>
      ${presetsHtml(s)}
      <div class="row"><button class="b ghost small" data-testid="reset">${confirmReset ? '本当に初期化する(もう一度タップ)' : '設定を初期化'}</button></div>`;
  }

  /** 初回商品の範囲(有料版・Mellojoy のみ。1か所)。既定は「希望商品のみ」(旧設定) */
  function firstScopeHtml(s: AppState, e: (k: string) => string): string {
    if (isFree() || PROFILE.id !== 'mellojoy') return '';
    const cur = dv('f-first-scope', s.product?.firstScope === 'all' ? 'all' : 'wanted');
    return `<h3>初回商品の範囲</h3>
      <label class="f">最初にチェックアウトへ進める商品
        <select data-testid="f-first-scope" style="width:100%;box-sizing:border-box;font:inherit;padding:8px">
          <option value="wanted"${cur === 'all' ? '' : ' selected'}>希望商品のみ(これまでの設定・既定)</option>
          <option value="all"${cur === 'all' ? ' selected' : ''}>一覧の全商品(希望品が買えないときだけ)</option>
        </select>${e('firstScope')}
      </label>
      <p class="note" style="margin:0 0 4px" data-testid="first-scope-note">「一覧の全商品」: 希望品が買えないとき、お店の一覧で買える最初の1種類を、1個だけ仮にチェックアウトへ進めます(希望外の商品です)。希望品が同時に買えるときは希望品が先です。順番待ちの間に希望品が買える状態になれば、仮の1個だけ外して希望品にします。順番の保持は保証されません。待機列や制限は避けません。</p>`;
  }

  /** 購入設定プリセット(この端末の中だけ)。保存するのは、いま「保存」してある設定。読み込んでも開始せず、自動購入は変えない */
  function presetsHtml(s: AppState): string {
    const running = s.run.running;
    return `<details data-testid="presets-box" style="margin:8px 0"${presets.length > 0 || presetMsg ? ' open' : ''}>
      <summary style="cursor:pointer;font-weight:bold;padding:6px 0">購入設定のプリセット(${presets.length}件)</summary>
      <p class="note" style="margin:0 0 4px">いま入力している商品・数量・価格上限・本命/予備・並び順・販売時刻を、名前を付けて、この端末に残します。読み込んでも「開始」はしません。自動購入のオン/オフは、プリセットでは変わりません(秘密・通知の項目も入りません)。${isFree() ? '無料版は、価格上限と販売時刻だけ読み込みます。' : ''}</p>
      ${presetMsg ? `<div class="notice" role="status" data-testid="preset-msg">${esc(presetMsg)}</div>` : ''}
      <label class="f">プリセットの名前(${30}文字まで。同じ名前は上書き)<input type="text" autocomplete="off" maxlength="30" data-testid="preset-name" value="${esc(presetNameDraft)}"></label>
      <div class="row"><button class="b sub small" data-testid="preset-save">いまの入力内容を、プリセットに保存(本設定は変えません)</button></div>
      <ul class="plain" data-testid="preset-list" style="list-style:none;padding:0">${presets
        .map(
          (p, i) => `<li style="border:1px solid #ddd;border-radius:8px;padding:6px 8px;margin:6px 0" data-testid="preset-${i}">
        <b>${esc(p.name)}</b><br><span class="note">${p.items.length}商品・${esc(yen(p.maxPrice))}・${esc(p.saleTime)}${p.items.some((it) => it.backup) ? '・予備あり' : ''}</span>
        <div class="row" style="margin:4px 0 0"><button class="b sub small" data-testid="preset-load-${i}" data-name="${esc(p.name)}"${running ? ' disabled' : ''}>読み込む(開始しません)</button><button class="b ghost small" data-testid="preset-del-${i}" data-name="${esc(p.name)}">削除</button></div></li>`,
        )
        .join('')}</ul>
      ${running ? '<p class="note">実行中は読み込めません。停止してから読み込んでください。</p>' : ''}
    </details>`;
  }

  function wirePresets(s: AppState, compose: () => { product: Product | null; settings: Settings } | null) {
    const done = (msg: string) => {
      presetMsg = msg;
      render();
    };
    on('preset-save', 'click', async () => {
      const name = q<HTMLInputElement>('preset-name')?.value ?? '';
      presetNameDraft = name;
      // 入力中の内容を検証し、そのままプリセットに保存する。本設定(保存済みの商品・設定)と自動購入は変えない
      const c = compose();
      if (!c) {
        presetMsg = '入力内容に誤りがあるため、プリセットに保存していません(赤字の項目を直してください)。';
        return render();
      }
      const r = savePreset(presets, name, c.product, c.settings, new Date(now()).toISOString());
      if (!r.ok) return done(r.message);
      presets = r.presets;
      await kv.set('presets', presets);
      presetNameDraft = '';
      done(`プリセット「${name.trim().slice(0, 30)}」を、いまの入力内容で保存しました。本設定は変えていません(「設定を保存」を押すまで、実行に使う設定はそのままです)。`);
    });
    for (const b of layer.querySelectorAll<HTMLButtonElement>('[data-testid^="preset-load-"]')) {
      b.addEventListener('click', async () => {
        const p = presets.find((x) => x.name === b.dataset['name']);
        if (!p) return;
        if (s.run.running) return done('実行中は読み込めません。停止してから読み込んでください。');
        const out = applyPreset(p, { product: s.product, settings: s.settings }, isFree());
        if (out.product && !isFree()) {
          const pv = validateProduct(out.product, [], 'https://demo.stock-assist.invalid');
          if (!pv.ok) return done(`このプリセットは、いまの条件では読み込めません(${Object.values(pv.errors).join(' / ')})。`);
        }
        if (out.product) await rt.call({ t: 'saveProduct', product: out.product });
        await rt.call({ t: 'saveSettings', settings: out.settings });
        settingsDraft = null;
        itemsDraft = null;
        catRows = null;
        manualMode = null;
        settingsDirty = false;
        presetMsg = `プリセット「${p.name}」を読み込みました。開始はしていません。自動購入は「${out.settings.autoPurchase ? 'ON' : 'OFF'}」のままです(プリセットでは変わりません)。`;
        await refresh(true);
      });
    }
    for (const b of layer.querySelectorAll<HTMLButtonElement>('[data-testid^="preset-del-"]')) {
      b.addEventListener('click', async () => {
        presets = deletePreset(presets, b.dataset['name'] ?? '');
        await kv.set('presets', presets);
        done('プリセットを削除しました。');
      });
    }
  }

  function wireSettings(s: AppState) {
    wireLicenseCard();
    wirePresets(s, () => compose());
    wireTier();
    wireCatalog();
    const val = (id: string) => (q<HTMLInputElement>(id)?.value ?? '').trim();
    const chk = (id: string) => q<HTMLInputElement>(id)?.checked ?? false;
    on('from-page', 'click', () => {
      const u = new URL(win.location.href);
      // 商品の選択肢(バリエーション)を選んだときに付く ?variant=… は残す(再読み込みしても、選んだ商品のままにするため)。
      // それ以外の追跡用などのパラメータは捨てる。
      // アドレスに無いときは、商品ページの購入フォームで、いま選ばれている選択肢の番号を読み取る。
      const fromForm = doc
        .querySelector<HTMLInputElement | HTMLSelectElement>('form[action*="/cart/add"] select[name="id"], form[action*="/cart/add"] input[name="id"]:checked, form[action*="/cart/add"] input[name="id"]:not([type="radio"])')
        ?.value;
      const variant = u.searchParams.get('variant') ?? fromForm ?? null;
      const url = `${u.origin}${u.pathname}${variant && /^\d{1,20}$/.test(variant) ? `?variant=${variant}` : ''}`;
      (q<HTMLInputElement>('f-url') as HTMLInputElement).value = url;
      const found = findAdapter(url);
      if (!found) warnings = ['このサイトは自動対応していません(通知とカウントダウンのみ使えます)。'];
      else if (found.id !== 'mock-store' && found.productKey(new URL(url)) === null)
        warnings = [
          val('f-keyword')
            ? PROFILE.listingWithKeyword
            : 'いま開いているのは、商品のページではありません。販売開始まで商品ページが出ないときは、下の「商品名」を入れてください。すでに商品ページがあるなら、そのページを開いてから、もう一度押してください。',
        ];
      else warnings = [];
    });
    /** 行を変えて描き直す(打ちかけの内容は覚えておく。描き直しのときに、画面の古い行で上書きしない) */
    const rerenderRows = (next?: ItemRow[]): void => {
      captureSettingsDraft();
      if (next) itemsDraft = next;
      settingsDirty = false;
      (root.activeElement as HTMLElement | null)?.blur?.();
      render();
    };
    const box = layer.querySelector<HTMLDetailsElement>('[data-testid="detail-box"]');
    box?.addEventListener('toggle', () => {
      detailsOpen = box.open;
    });
    for (const b of layer.querySelectorAll<HTMLButtonElement>('[data-testid^="item-up-"], [data-testid^="item-down-"]')) {
      b.addEventListener('click', () => {
        readRows();
        rerenderRows(moveItem(itemsDraft ?? [], Number(b.dataset['i']), Number(b.dataset['dir']) as -1 | 1));
      });
    }
    on('item-add', 'click', () => {
      readRows();
      const rows = itemsDraft ?? [];
      if (rows.length >= MAX_ITEMS - 1) {
        warnings = [`アイテムは${MAX_ITEMS}個までです`];
        return rerenderRows();
      }
      rerenderRows([...rows, emptyDraft()]);
    });
    for (const b of layer.querySelectorAll<HTMLButtonElement>('[data-testid^="item-remove-"]')) {
      b.addEventListener('click', () => {
        readRows();
        const i = Number(b.dataset['i']);
        rerenderRows((itemsDraft ?? []).filter((_, j) => j !== i));
      });
    }
    on('item-from-page', 'click', () => {
      readRows();
      const u = new URL(win.location.href);
      const found = findAdapter(u.toString());
      if (!found || found.id === 'mock-store' || found.productKey(u) === null) {
        warnings = ['いま開いているのは、商品ページではありません。買いたい商品の商品ページを開いてから、もう一度押してください。'];
        return rerenderRows();
      }
      const fromForm = doc.querySelector<HTMLInputElement | HTMLSelectElement>('form[action*="/cart/add"] select[name="id"], form[action*="/cart/add"] input[name="id"]:checked, form[action*="/cart/add"] input[name="id"]:not([type="radio"])')?.value;
      const variant = u.searchParams.get('variant') ?? fromForm ?? null;
      const path = u.pathname.replace(/^\/collections\/[^/]+(?=\/products\/)/i, '');
      const url = `${u.origin}${path}${variant && /^\d{1,20}$/.test(variant) ? `?variant=${variant}` : ''}`;
      const rows = itemsDraft ?? [];
      if (rows.some((r) => r.url === url) || val('f-url') === url) {
        warnings = ['この商品ページは、もう登録されています。'];
        return rerenderRows();
      }
      if (rows.length >= MAX_ITEMS - 1) {
        warnings = [`アイテムは${MAX_ITEMS}個までです`];
        return rerenderRows();
      }
      const title = (doc.querySelector('h1')?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
      warnings = [];
      rerenderRows([...rows, { keyword: title, detail: '', quantity: '1', url }]);
    });
    /** いまの入力内容を組み立てて検証する(保存はしない)。誤りがあれば画面に出して null */
    const compose = (): { product: Product | null; settings: Settings } | null => {
      const maxRaw = val('f-max');
      const url = val('f-url');
      const free = isFree();
      // 無料版: 有料版限定の項目(URL・商品名・種類・個数・複数のアイテム)は、保存してある内容のまま(有料版に切り替えたら、それで動く)。価格の上限だけ変える
      const freeSaved: Product | null = free
        ? s.product
          ? { ...s.product, maxPrice: maxRaw === '' ? null : Number(maxRaw) }
          : maxRaw === ''
            ? null
            : { id: 'p1', name: '無料版の対象商品', url: FREE_TOP_URL, quantity: FREE_QUANTITY, maxPrice: Number(maxRaw), enabled: true }
        : null;
      // カタログ(有料版・Mellojoy 版): どの行も同じ形。保存するのは、お店のトップ(見張る一覧)と、行ごとの商品名・個数・種類ID
      const catItems = useCatalog() ? catItemsOf(catRowsOf(s.product)) : null;
      const catProduct: Product | null =
        catItems && catItems.length > 0
          ? applyItems(
              {
                id: s.product?.id ?? 'p1',
                name: `${(catItems[0]!.variantId ? catalogById(catItems[0]!.variantId)?.name : null) ?? catItems[0]!.keyword.split('\n')[0]}${catItems.length > 1 ? ` ほか${catItems.length - 1}件` : ''}`.slice(0, 80),
                url: CATALOG_TOP,
                quantity: catItems[0]!.quantity,
                maxPrice: maxRaw === '' ? null : Number(maxRaw),
                enabled: true,
              },
              catItems,
            )
          : null;
      const urlSaved = url;
      if (!free) readRows();
      // 先頭の商品も、2つ目以降も、同じ変換(draftToItem)で作る。1つなら単品、2つ以上なら複数として保存(applyItems)
      const extra = (free || catItems ? [] : (itemsDraft ?? rowsOf(s)))
        .filter((r) => r.keyword.trim() || r.detail.trim() || r.url.trim())
        .map(draftToItem);
      let product: Product | null;
      if (free) product = freeSaved;
      else if (catItems) product = catProduct;
      else if (urlSaved === '') product = null;
      else {
        let isPage = false;
        try {
          isPage = findAdapter(urlSaved)?.productKey(new URL(urlSaved)) != null;
        } catch {
          isPage = false;
        }
        const kwRaw = q<HTMLTextAreaElement>('f-keyword')?.value ?? '';
        const firstItem = draftToItem({ keyword: kwRaw, detail: q<HTMLTextAreaElement>('f-options')?.value ?? '', quantity: val('f-qty'), url: extra.length > 0 && isPage ? urlSaved : '' });
        const base: Product = {
          id: s.product?.id ?? 'p1',
          name: deriveProductName(urlSaved, kwRaw),
          url: urlSaved,
          quantity: firstItem.quantity,
          maxPrice: maxRaw === '' ? null : Number(maxRaw),
          enabled: true,
        };
        product = applyItems(base, [firstItem, ...extra]);
        if (extra.length > 0) product.name = `${product.name} ほか${extra.length}件`.slice(0, 80);
      }
      if (product && !free && PROFILE.id === 'mellojoy' && q<HTMLSelectElement>('f-first-scope')?.value === 'all') product = { ...product, firstScope: 'all' };
      const settings: Settings = {
        saleTime: val('f-time'),
        days: s.settings.days,
        autoPurchase: chk('f-auto'),
      };
      fieldErrors = {};
      if (product && !free) {
        const pv = validateProduct(product, [], 'https://demo.stock-assist.invalid');
        if (!pv.ok) fieldErrors = { ...pv.errors };
      } else if (free && product && product.maxPrice !== null && !(Number.isInteger(product.maxPrice) && product.maxPrice >= 1 && product.maxPrice <= 10_000_000)) {
        fieldErrors = { maxPrice: '価格の上限は、1以上の整数で入れてください(空欄で上限なし)' };
      }
      const sv = validateSettings(settings);
      if (!sv.ok) fieldErrors = { ...fieldErrors, ...sv.errors };
      if (Object.keys(fieldErrors).length > 0) {
        settingsDraft = {
          'f-url': val('f-url'), 'f-qty': val('f-qty'), 'f-max': val('f-max'), 'f-time': val('f-time'),
          'f-keyword': val('f-keyword'), 'f-options': q<HTMLTextAreaElement>('f-options')?.value ?? '', 'f-auto': chk('f-auto'), 'f-first-scope': val('f-first-scope') || 'wanted',
        };
        settingsFlash = '';
        warnings = ['入力内容を確認してください(赤字の項目)。'];
        render();
        return null;
      }
      return { product, settings };
    };
    on('save', 'click', async () => {
      const c = compose();
      if (!c) return;
      const { product, settings } = c;
      warnings = [];
      settingsDraft = null;
      itemsDraft = null;
      catRows = null;
      settingsDirty = false;
      await rt.call({ t: 'saveProduct', product });
      await rt.call({ t: 'saveSettings', settings });
      settingsFlash = '設定を保存しました。';
      await refresh(true);
    });
    on('reset', 'click', async () => {
      if (!confirmReset) {
        confirmReset = true;
        return render();
      }
      confirmReset = false;
      settingsDraft = null;
      itemsDraft = null;
      catRows = null;
      settingsDirty = false;
      await rt.call({ t: 'resetAll' });
      settingsFlash = '設定を初期化しました。';
      await refresh(true);
    });
  }

  /** 販売前の診断(通信はしない)と、ログからの失敗の分類 */
  function diagnosisHtml(): string {
    if (!state) return '';
    const mark: Record<Check['level'], string> = { ok: '✅ OK', warn: '⚠️ 注意', ng: '❌ 要修正' };
    const checks = preflight({ now: now(), settings: state.settings, product: state.product, run: state.run, flow: state.flow });
    const f = classifyFailure(logs, state.run, state.flow);
    return `<h3>販売前の診断</h3>
      <ul class="diag" data-testid="preflight">${checks.map((c) => `<li data-level="${c.level}" data-id="${c.id}">${mark[c.level]} ${esc(c.label)}: ${esc(c.detail)}</li>`).join('')}</ul>
      <h3>失敗の原因(ログから分類)</h3>
      <div class="notice" data-testid="failure" data-category="${f.category}">
        <b>${esc(f.label)}</b>${f.certain ? '' : '(ログに根拠がないため、判断できません)'}<br>
        ${f.evidence.length > 0 ? `根拠: ${f.evidence.map(esc).join(' / ')}<br>` : ''}対処: ${esc(f.solution)}
      </div>`;
  }

  /** 通信品質: お店へのHTTPリクエスト1回ごとの実測ms(既存の通信を測っただけ。経過時間とは別) */
  function netHtml(): string {
    const ms = (v: number) => (Number.isFinite(v) ? `${Math.round(v)}ms` : '-');
    return `<h3>通信品質(1回の通信の所要ms)</h3>
      <div class="notice" data-testid="net-quality">
        <ul style="margin:4px 0;padding-left:18px">${NET_KINDS.map((k) => {
          const m = summarize(netSink.view()[k]);
          return `<li data-kind="${k}">${esc(NET_LABEL[k])}: ${m.count === 0 ? '記録なし' : `${m.count}件・中央値 ${ms(m.answered.median)}・最大 ${ms(m.answered.max)}・エラー ${m.httpErrors + m.errors}・タイムアウト ${m.timeouts}`}</li>`;
        }).join('')}</ul>
        <span class="note">上の「実測の所要時間」は、販売開始時刻からの経過です。こちらは、通信1回にかかった時間で、別のものです。直近${100}件(種別ごと)まで。URLや個人情報は残しません。追加の通信はしていません。</span>
      </div>`;
  }

  /** 成績の集計: ログの実測の所要時間(種類別。新しい通信はしない)と、手で記録した結果 */
  function scoreHtml(): string {
    const b = scoreboard(logs, records);
    const sec = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(2)}秒` : '-');
    const kinds: DurationKind[] = ['detect', 'cart', 'queue', 'checkout', 'lag'];
    return `<h3>成績(この端末の中だけ)</h3>
      <div class="notice" data-testid="score">
        <b>実測の所要時間(ログの記録。種類ごとに別々に集計)</b>
        <ul style="margin:4px 0;padding-left:18px" data-testid="score-kinds">${kinds
          .map((k) => `<li data-kind="${k}">${esc(DURATION_LABEL[k])}: ${b.kinds[k].count === 0 ? '記録なし' : `${b.kinds[k].count}回・中央値 ${sec(b.kinds[k].median)}・最速 ${sec(b.kinds[k].min)}・最遅 ${sec(b.kinds[k].max)}`}</li>`)
          .join('')}</ul>
        <b>結果(区別して数えます)</b>
        <ul style="margin:4px 0;padding-left:18px" data-testid="score-outcomes">
          <li>止まった・失敗(ログの記録): ${b.outcomes.failed}件</li>
          <li>順番待ちの画面に着いた(まだ決済ではありません): ${b.outcomes.queued}回</li>
          <li>チェックアウト画面に着いた(支払いの確定ではありません): ${b.outcomes.checkout}回</li>
          <li>自分で記録: 買えた ${b.outcomes.bought}件・買えなかった ${b.outcomes.missed}件</li>
        </ul>
        ${b.products.length > 0 ? `<ul style="margin:6px 0 0;padding-left:18px" data-testid="score-products">${b.products.map((p) => `<li>${esc(p.name)}: 見つけた ${p.found}回${p.found > 0 ? `(中央値 ${sec(p.detect.median)})` : ''}・買えた ${p.bought}・買えなかった ${p.missed}</li>`).join('')}</ul>` : ''}
      </div>
      ${netHtml()}
      <p class="note" style="margin:4px 0">購入が終わったら、結果を自分で記録してください(「${esc(state?.product?.name ?? '商品未設定')}」として記録します。ツールは、購入の完了を自動では判断しません)。</p>
      <div class="row"><button class="b sub small" data-testid="rec-ok">買えた(記録)</button><button class="b sub small" data-testid="rec-ng">買えなかった(記録)</button><button class="b ghost small" data-testid="rec-clear"${records.length === 0 ? ' disabled' : ''}>記録を消す</button></div>`;
  }

  // ---------------------------------------------------------------- ログ画面
  function logsHtml(): string {
    const items = [...logs].reverse();
    return `
      ${diagnosisHtml()}
      ${scoreHtml()}
      <div class="row"><button class="b ghost small" data-testid="clear-logs">${confirmClear ? '本当に削除する(もう一度タップ)' : 'ログを削除'}</button></div>
      <div class="row"><button class="b sub small" data-testid="copy-diag">診断情報をコピー</button><button class="b sub small" data-testid="copy-logs">ログをすべてコピー</button></div>
      <p class="note" data-testid="diag-msg" role="status" style="margin:0"></p>
      <p class="note" style="margin-top:0">画面には直近100件を表示します(保存は最大1000件。「ログをすべてコピー」は保存分の全件)。パスワード・カード情報・Cookie は記録されません。</p>
      ${items.length === 0 ? '<div class="empty" data-testid="logs-empty">まだログはありません</div>' : ''}
      <div data-testid="log-list">${items
        .map(
          (l) => `<div class="log"><div class="t">${esc(l.date.slice(5))} ${esc(l.time.slice(0, 8))}${l.durationMs === undefined ? '' : ` ・ ${l.durationMs}ms`}</div>
          <div class="e">${esc(l.event)}</div><div class="r">${esc(l.product)} / ${esc(l.state)}${l.error ? ` / ${esc(l.error)}` : ''}</div></div>`,
        )
        .join('')}</div>`;
  }

  /** 原因の特定のために、そのまま貼り付けて送れる診断情報を作る(ライセンスキー・パスワード・Cookie は含めない) */
  function diagnosticsText(): string {
    const s = state;
    const p = s?.product ?? null;
    const u = new URL(win.location.href);
    const variant = u.searchParams.get('variant');
    const pageUrl = `${u.origin}${u.pathname}${variant ? `?variant=${variant}` : ''}`;
    const adapter = findAdapter(win.location.href);
    let page: string[] = [];
    try {
      page = adapter?.describe ? adapter.describe(doc, u) : [];
    } catch (e) {
      page = [`読み取りに失敗: ${e instanceof Error ? e.message : String(e)}`];
    }
    const tz = toJst(now());
    const lines = [
      `${PROFILE.appTitle} 診断情報`,
      `バージョン: v${d.version}${d.build ? ` (build ${d.build})` : ''} / 保存方式: ${kv.kind}`,
      `日時(日本時間): ${tz.date} ${tz.time}`,
      `端末: ${win.navigator.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 120)}`,
      `いまのページ: ${pageUrl}`,
      `ライセンス: ${lic?.state ?? '-'}`,
      '',
      '[設定]',
      `販売開始: ${s?.settings.saleTime ?? '-'} / 自動購入: ${s?.settings.autoPurchase ? 'ON' : 'OFF'}`,
      `商品URL: ${p?.url ?? '(未設定)'}`,
      `商品名: ${p?.name ?? '-'} / 数量: ${p?.quantity ?? '-'} / 価格上限: ${p ? yen(p.maxPrice) : '-'}`,
      `商品名(複数行): ${(p?.titleKeyword ?? '(なし)').replace(/\n/g, ' / ')} / 種類: ${(p?.optionKeywords ?? []).join(' | ') || '(なし)'}`,
      '',
      '[実行状態]',
      s ? `実行中: ${s.run.running ? 'はい' : 'いいえ'} / 状態: ${s.run.status} / 次の販売開始: ${s.run.nextSaleAt ? new Date(s.run.nextSaleAt).toISOString() : '-'} / 直近の販売開始: ${s.run.lastSaleAt ? new Date(s.run.lastSaleAt).toISOString() : '-'} / 最後のエラー: ${s.run.lastError ?? '-'}` : '(状態なし)',
      s?.flow ? `フロー: ${s.flow.step} / カート追加の実行: ${s.flow.cartAttempted ? '済み' : 'まだ'} / 停止コード: ${s.flow.stopCode ?? '-'}` : '',
      '',
      '[いまのページの読み取り]',
      ...(page.length > 0 ? page : ['(このサイトの読み取り情報はありません)']),
      '',
      '[ログ(新しい順、最大40件)]',
      ...[...logs]
        .reverse()
        .slice(0, 40)
        .map((l) => `${l.date.slice(5)} ${l.time.slice(0, 12)} ${l.event} / ${l.product} / ${l.state}${l.error ? ` / ${l.error}` : ''}${l.durationMs === undefined ? '' : ` / ${l.durationMs}ms`}`),
    ];
    return lines.filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n');
  }

  /** 保存してあるログを、すべて、古い順の文章にする(画面に出るのは直近100件だが、これは保存分の全件) */
  async function allLogsText(): Promise<string> {
    const all = await rt.store.getLogs();
    const head = [
      `${PROFILE.appTitle} ログ(すべて・古い順)`,
      `バージョン: v${d.version}${d.build ? ` (build ${d.build})` : ''}`,
      `件数: ${all.length}件${all.length > 0 ? ` / ${all[0]!.date.slice(5)} ${all[0]!.time.slice(0, 8)} 〜 ${all[all.length - 1]!.date.slice(5)} ${all[all.length - 1]!.time.slice(0, 8)}` : ''}`,
      '(時刻は日本時間。形式: 月-日 時:分:秒.ミリ秒 | イベント | 商品 / 状態 | エラー | 所要ms)',
      '',
    ];
    const lines = all.map((l) => `${l.date.slice(5)} ${l.time.slice(0, 12)} | ${l.event} | ${l.product} / ${l.state}${l.error ? ` | ${l.error}` : ''}${l.durationMs === undefined ? '' : ` | ${l.durationMs}ms`}`);
    return [...head, ...(lines.length > 0 ? lines : ['(ログはありません)'])].join('\n');
  }

  /** クリップボードにコピー。できない環境では、下の枠に全文を出して、手でコピーしてもらう */
  async function copyOrShow(text: string, doneMsg: string) {
    const msg = q('diag-msg');
    try {
      await win.navigator.clipboard.writeText(text);
      if (msg) msg.textContent = doneMsg;
    } catch {
      if (msg) msg.innerHTML = '自動でコピーできませんでした。下の枠の文字を、長押しで全部選んで、コピーしてください。<textarea readonly rows="10" style="width:100%;box-sizing:border-box;font-size:11px"></textarea>';
      const ta = msg?.querySelector('textarea');
      if (ta) ta.value = text;
    }
  }

  function wireLogs() {
    const record = async (ok: boolean) => {
      const t = toJst(now());
      records = addRecord(records, { ts: new Date(now()).toISOString(), date: t.date, time: t.time.slice(0, 8), product: (state?.product?.name ?? '商品未設定').slice(0, 80), ok });
      await kv.set('purchase-records', records);
      render();
    };
    on('rec-ok', 'click', () => void record(true));
    on('rec-ng', 'click', () => void record(false));
    on('rec-clear', 'click', async () => {
      records = [];
      await kv.set('purchase-records', records);
      render();
    });
    on('copy-diag', 'click', async () => {
      await copyOrShow(diagnosticsText(), '診断情報をコピーしました。メモやメッセージに貼り付けて、送ってください。');
    });
    on('copy-logs', 'click', async () => {
      const text = await allLogsText();
      const count = /件数: (\d+)件/.exec(text)?.[1] ?? '0';
      await copyOrShow(text, `ログを${count}件コピーしました。メモやメッセージに貼り付けて、送ってください。`);
    });
    on('clear-logs', 'click', async () => {
      if (!confirmClear) {
        confirmClear = true;
        return render();
      }
      confirmClear = false;
      await rt.call({ t: 'clearLogs' });
      await refresh(true);
    });
  }

  // ---------------------------------------------------------------- 使い方・バージョン
  function aboutHtml(s: AppState): string {
    const diag = feedback.diagnostics();
    return `
      <h3>バージョン</h3>
      <p class="note" data-testid="version" style="margin-top:0">${esc(PROFILE.appTitle)} v${esc(d.version)}${d.build ? ` (build ${esc(d.build)})` : ''} / 保存方式: ${esc(kv.kind)}</p>
      <h3>基本の使いかた</h3>
      <ul class="plain"><li>「設定」で商品と販売開始時刻を保存します。</li><li>「開始」を押して、Safariを前面に開いたまま待ちます。</li><li>状態は画面に表示されます(通知音・端末通知はありません)。</li><li>購入と決済は、ご自身で行います。</li></ul>
      <div class="row"><button class="b sub small" data-testid="replay-tutorial">はじめの説明をもう一度見る</button></div>
      <h3>できないこと</h3>
      <ul class="plain"><li>購入の成功は保証できません。</li><li>画面ロック中・他アプリ使用中の動作は保証できません。</li><li>CAPTCHA・購入制限・順番待ち・アクセス制限は回避しません。</li><li>お店の利用規約を守ってご利用ください。</li></ul>
      <h3>対応環境</h3><p class="note" style="margin-top:0">${esc(SUPPORTED)}</p>
      <h3>更新手順</h3><p class="note" style="margin-top:0">noteの記事から新しい .user.js を入手し、Userscripts のフォルダ内の古いファイルと差し替えてください。設定は引き継がれます。</p>
      <h3>更新履歴</h3><ul class="plain">${(PROFILE.changes ?? CHANGELOG).map((c) => `<li>v${esc(c.v)}: ${esc(c.note)}</li>`).join('')}</ul>
      <h3>この端末の状態(診断)</h3>
      <ul class="diag" data-testid="diag"><li>画面スリープ防止: ${diag.wakeLock}</li><li>表示状態: ${doc.visibilityState}</li></ul>`;
  }

  function wireAbout() {
    on('replay-tutorial', 'click', () => {
      tutorialStep = 0;
      render();
    });
  }

  // ---------------------------------------------------------------- チュートリアル
  const TUTORIAL = [
    { h: `${PROFILE.appTitle} へようこそ`, p: '限定商品の販売開始を見逃さないための、非公式の購入支援ツールです。お店とは関係がありません。' },
    { h: '使いかたは3ステップ', p: '① 「設定」で商品と販売開始時刻を保存 ② 「開始」を押してSafariを開いたまま待つ ③ 状態は画面に表示されます。購入と決済はご自身で行います。' },
    { h: 'まずは「操作リハーサル」', p: '本番ではなく、模擬のお店で流れを試せます(本物のお店にはつながらず、設定も変わりません)。販売の自動操作は、お店の許諾が確認できた範囲だけ有効です。' },
  ];

  function tutorialHtml(): string {
    const t = TUTORIAL[tutorialStep];
    if (!t) return '';
    const last = tutorialStep === TUTORIAL.length - 1;
    return `<div class="tut" role="dialog" aria-modal="true" aria-label="はじめの説明"><div class="card">
      <h2>${esc(t.h)}</h2><p>${esc(t.p)}</p>
      <div class="dots" aria-hidden="true">${TUTORIAL.map((_, i) => (i === tutorialStep ? '●' : '○')).join('')}</div>
      <div class="row"><button class="b sub small" data-testid="tut-skip">スキップ</button><button class="b small" data-testid="tut-next">${last ? 'はじめる' : '次へ'}</button></div></div></div>`;
  }

  function wireTutorial() {
    const finish = async () => {
      tutorialStep = -1;
      prefs = { ...prefs, tutorialDone: true };
      await savePrefs();
      render();
    };
    on('tut-skip', 'click', finish);
    on('tut-next', 'click', () => {
      if (tutorialStep >= TUTORIAL.length - 1) return void finish();
      tutorialStep += 1;
      render();
    });
  }

  // ---------------------------------------------------------------- デモ
  function demoPickerHtml(): string {
    return `<div class="wrap"><div class="sheet" role="dialog" aria-label="デモの選択"><div class="pad">
      <div class="head"><span class="title">操作リハーサルを選ぶ</span><button class="ico" data-testid="demo-close" aria-label="閉じる">×</button></div>
      <p class="note" style="margin-top:0" data-testid="rehearsal-note"><b>本番ではありません。</b>お店(本物のサイト)には一切つながりません。画面の中の模擬のお店だけで動き、保存してある商品・設定・自動購入は変わりません(終了後も、そのままです)。</p>
      ${SCENARIOS.map((s) => `<button class="scn" data-testid="scn-${s.id}"><b>${esc(s.label)}</b><span>${esc(s.description)}</span></button>`).join('')}
    </div></div></div>`;
  }

  /**
   * デモ画面は1度だけ作って使い回す。画面更新のたびに作り直すと、中の模擬ストア(iframe)が
   * 消えてしまい、在庫復活などの動作が止まるため。
   */
  let demoEl: HTMLElement | null = null;
  function demoOverlay(v: StatusView): HTMLElement {
    if (demoEl) {
      if (demoEl.parentNode !== layer) {
        layer.replaceChildren(demoEl);
      }
      const st = demoEl.querySelector('[data-testid="demo-status"]');
      if (st) {
        st.textContent = v.label;
        st.className = `badge ${v.tone}`;
      }
      const dt = demoEl.querySelector('[data-testid="demo-detail"]');
      if (dt) dt.textContent = `${demo?.scenario.description ?? ''} ${v.detail}`;
      return demoEl;
    }
    const el = doc.createElement('div');
    demoEl = el;
    layer.replaceChildren(el);
    el.className = 'overlay';
    el.innerHTML = `<div class="bar"><span class="title" data-testid="rehearsal-title">操作リハーサル(模擬のお店・本番ではありません)</span><span class="badge ${v.tone}" data-testid="demo-status">${esc(v.label)}</span>
      <button class="b sub small" data-testid="demo-end" style="flex:none;margin-left:auto;padding:0 14px">終了</button>
      <div class="detail" style="width:100%;margin:0" data-testid="demo-detail">${esc(demo?.scenario.description ?? '')} ${esc(v.detail)}</div></div><div class="frame" data-testid="demo-frame"></div>`;
    el.querySelector('[data-testid="demo-end"]')?.addEventListener('click', async () => {
      await demo?.end();
      demo = null;
      demoEl = null;
      await refresh(true);
    });
    return el;
  }

  async function launchDemo(scenario: Scenario, cfgOverride?: Partial<MockCfg>): Promise<DemoSession> {
    if (blocked()) throw new Error('license required');
    demoPicker = false;
    const holder = doc.createElement('div');
    // オーバーレイを先に描画して iframe の入れ物を確保する
    demo = { scenario, engine: null as never, end: async () => undefined };
    render();
    const frameHost = demoEl?.querySelector<HTMLElement>('[data-testid="demo-frame"]') ?? holder;
    const session = await startDemo({ doc, container: frameHost, rt, scenario, ...(d.now ? { now: d.now } : {}), ...(cfgOverride ? { cfgOverride } : {}) });
    demo = session;
    await refresh(true);
    return session;
  }

  // ---------------------------------------------------------------- 時計・カウントダウン
  function updateClock() {
    const c = q('clock');
    const cd = q('countdown');
    if (!state) return;
    if (c) c.textContent = toJst(now()).time.slice(0, 8);
    if (cd) {
      const r = state.run;
      cd.textContent = r.running && r.mode === 'live' && r.nextSaleAt ? formatCountdown(r.nextSaleAt - now()) : r.running && r.mode === 'demo' ? 'デモ中' : '--:--:--';
    }
    // 販売開始の時刻を過ぎたまま「開始」されていない場合の警告
  }

  // 販売開始の時刻ちょうどに、販売開始の記録をつける(250ms の確認を待たない)
  let preciseAt: number | null = null;
  let preciseTimer: ReturnType<typeof setTimeout> | null = null;
  function armPrecise() {
    const at = state?.run.running ? state.run.nextSaleAt : null;
    if (!at || at === preciseAt) return;
    const wait = at - now();
    if (wait < 0 || wait > 3_600_000) return;
    if (preciseTimer) clearTimeout(preciseTimer);
    preciseAt = at;
    preciseTimer = setTimeout(() => {
      if (!blocked()) void rt.tick();
    }, wait + 2);
  }

  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      if (!blocked()) await rt.tick();
      updateClock();
      await refresh();
      armPrecise();
      ensureController('実行中なのに止まっていたため');
      if (demo && state) {
        const v = view();
        const st = q('demo-status');
        if (st) {
          st.textContent = v.label;
          st.className = `badge ${v.tone}`;
        }
        const dt = q('demo-detail');
        if (dt) dt.textContent = `${demo.scenario.description} ${v.detail}`;
      }
    } finally {
      busy = false;
    }
  }

  // ---------------------------------------------------------------- 画面の見え方・通信(FR-08)
  function onVisibility() {
    if (doc.visibilityState === 'hidden') {
      hiddenAt = now();
      return;
    }
    rt.area.invalidate(); // 他のタブで書き換えられた可能性があるので読み直す
    const away = hiddenAt === null ? 0 : now() - hiddenAt;
    hiddenAt = null;
    if (state?.run.running) {
      void feedback.acquireWakeLock();
      if (away > 3000) {
        const msg = `約${Math.round(away / 1000)}秒間、画面が見えない状態でした。その間は画面の表示が遅れている可能性があります。`;
        addWarning(msg);
        void rt.store.addLog({ product: state.activeProduct?.name ?? '-', event: '画面が見えない状態から復帰', state: 'visibility', durationMs: away }, now());
      }
    }
    void tick();
    void backgroundLicense();
  }
  const onOffline = () => {
    addWarning('通信が切断されました。通信が戻るまで、サイトの表示が更新されない場合があります。');
    void rt.store.addLog({ product: state?.activeProduct?.name ?? '-', event: '通信が切断', state: 'offline' }, now());
  };
  const onOnline = () => {
    warnings = warnings.filter((w) => !w.startsWith('通信が切断'));
    void refresh(true);
  };
  doc.addEventListener('visibilitychange', onVisibility);
  win.addEventListener('pageshow', onVisibility);
  win.addEventListener('offline', onOffline);
  win.addEventListener('online', onOnline);
  win.addEventListener('pointermove', onPillMove, { passive: false });
  win.addEventListener('pointerup', onPillUp);
  win.addEventListener('pointercancel', onPillUp);
  win.addEventListener('resize', onViewportChange);
  win.addEventListener('orientationchange', onViewportChange);

  // ---------------------------------------------------------------- 起動
  if (license) lic = await license.status();
  if (!blocked()) await rt.service.restore(); // 休止中に販売開始時刻を過ぎていたら、通知して次回へ送る
  await refresh(true);
  const started = state as AppState | null;
  if (started?.run.running && started.run.mode === 'live') void feedback.acquireWakeLock();

  // 登録した商品と同じサイトのページなら、表示内容を読み取って通知する(自動操作は許諾された機能のみ)
  const adapter = findAdapter(win.location.href);
  function makeController(): void {
    if (!adapter || adapter.id === 'mock-store' || blocked()) return;
    controller?.stop();
    controller = new Controller({
      adapter,
      doc,
      href: () => win.location.href,
      bridge: rt.bridge,
      navigate: (url) => win.location.assign(url),
      pollMs: 1000,
      fetch: measured((input, init) => win.fetch(input, init), recordNet),
      onProgress: (p) => showProgress(p),
      onObserve: observe,
    });
    void controller.start();
  }
  makeController();
  /**
   * 「開始」したのに、このページの見張りが止まったままなら、作り直す。
   * (ページを開いたとき実行中でなかった・同じページで「停止→開始」した場合。以前は、再読み込みするまで動かなかった)
   * 開始ボタンのあと(すぐ)と、定期の確認(2秒に1回まで)から呼ぶ。
   */
  let remadeAt = 0;
  ensureController = (why: string, force = false) => {
    if (!adapter || adapter.id === 'mock-store' || blocked()) return;
    if (!state?.run.running || state.run.mode !== 'live') return;
    if (controller && !controller.dormant) return;
    if (!force && now() - remadeAt < 2000) return;
    remadeAt = now();
    void rt.store.addLog({ product: state.activeProduct?.name ?? '-', event: `このページで見張りを開始(${why})`, state: 'diag' }, now());
    makeController();
  };

  layer.addEventListener('input', () => { if (screen === 'settings') settingsDirty = true; });
  layer.addEventListener('change', () => { if (screen === 'settings') settingsDirty = true; });
  layerClickDelegate();
  function layerClickDelegate() {
    // デモ選択のボタンは描画のたびに作り直されるため、委譲で受ける
    layer.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest('[data-testid]') as HTMLElement | null;
      const id = t?.getAttribute('data-testid') ?? '';
      if (id.startsWith('scn-')) {
        const sc = SCENARIOS.find((s) => s.id === id.slice(4));
        if (sc) void launchDemo(sc);
      } else if (id === 'demo-close') {
        demoPicker = false;
        render();
      }
    });
  }

  const timer = setInterval(() => void tick(), 250);
  // 認証の更新は、発行から6時間たっていれば行う(30分ごとに確認。販売開始の直前・購入フロー中は避ける)
  const licenseTimer = setInterval(() => void backgroundLicense(), 30 * 60_000);
  void backgroundLicense();

  return {
    rt,
    host,
    scenarios: SCENARIOS,
    license,
    /** テスト用: 認証の確認・更新を今すぐ行う */
    checkLicense: () => backgroundLicense(true),
    tick,
    runDemo: launchDemo,
    destroy() {
      clearInterval(timer);
      if (preciseTimer) clearTimeout(preciseTimer);
      clearInterval(licenseTimer);
      netSink.dispose();
      win.removeEventListener('pagehide', flushNet);
      doc.removeEventListener('visibilitychange', onHiddenFlush);
      controller?.stop();
      doc.removeEventListener('visibilitychange', onVisibility);
      win.removeEventListener('pageshow', onVisibility);
      win.removeEventListener('offline', onOffline);
      win.removeEventListener('online', onOnline);
      win.removeEventListener('pointermove', onPillMove);
      win.removeEventListener('pointerup', onPillUp);
      win.removeEventListener('pointercancel', onPillUp);
      win.removeEventListener('resize', onViewportChange);
      win.removeEventListener('orientationchange', onViewportChange);
      host.remove();
    },
  };
}

export { ERROR_GUIDE };



