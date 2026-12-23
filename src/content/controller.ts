import type { SiteAdapter } from '../adapters/types';
import { jstClock } from '../core/scheduler';
import { decide, DEFAULT_FLOW_TIMEOUT_MS, DEFAULT_QUEUE_TIMEOUT_MS } from '../core/flow';
import { ERROR_GUIDE } from '../core/errors';
import type { NewLog } from '../core/log';
import { normText, parseKeywordLines } from '../core/text';
import { runFast, type FastDeps, type FastResult } from './fastpath';
import { itemsOf, runFastItems, type ItemsMode } from './fastitems';
import type {
  Capabilities,
  FlowState,
  PageSnapshot,
  ProductLink,
  StockStatus,
  Timestamps,
} from '../types';
import type { CtxResponse, FlowPatch, NotifyKind } from '../types/messages';

export interface Bridge {
  ctx(): Promise<CtxResponse>;
  flow(patch: FlowPatch, status?: StockStatus, log?: NewLog): Promise<FlowState | null>;
  notify(key: string, title: string, message: string, kind: NotifyKind, markT5?: boolean): Promise<boolean>;
  halt(code: import('../types').ErrorCode, reason: string): Promise<void>;
}

export interface ControllerDeps {
  adapter: SiteAdapter;
  doc: Document;
  href: () => string;
  bridge: Bridge;
  now?: () => number;
  navigate: (url: string) => void;
  flowTimeoutMs?: number;
  queueTimeoutMs?: number;
  /** DOM の変化がなくても定期的に確認する間隔(ms)。0 で無効 */
  pollMs?: number;
  /** 再読み込みの回数を、ページをまたいで覚えるための保存先(省略時は sessionStorage) */
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  /** 再読み込みの間隔のばらつき用(テストで固定できるようにする) */
  random?: () => number;
  /** 高速モードの通信。渡されないときは、高速モードを使わない */
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /**
   * 画面に出す進み具合(高速モードの確認・再読み込みの予定など)。
   * 高速モードの間は画面を切り替えないため、これが無いと「止まっている」ように見える。
   */
  onProgress?: (p: Progress) => void;
  /** 高速モードで、見つけたら、カートに入れずにチェックアウトを直接開く(省略時 true。サイトが対応しているときだけ) */
  directCheckout?: boolean;
  /** 高速モードで、一覧ページの印付きURLと、一覧のデータ版を使う(省略時 true) */
  fastSources?: boolean;
  /** 通常の取得で読めた商品データの通知(カタログの価格の反映用。新しい通信はしない) */
  onObserve?: FastDeps['observe'];
}

/** 画面に出す進み具合 */
export interface Progress {
  /** 短い見出し(閉じたパネルにも出す) */
  short: string;
  /** 1〜2行の説明 */
  text: string;
  at: number;
}

/** ページ移動の理由の記録(sessionStorage) */
const NAV_KEY = 'stock-assist:nav';

/** 利用者の設定と、サイトごとの許可から、いま使ってよい機能を決める */
export function effectiveCaps(adapter: SiteAdapter, autoPurchase: boolean | undefined): Capabilities {
  if (autoPurchase === true && adapter.automationCapabilities) return adapter.automationCapabilities;
  return adapter.capabilities;
}

/**
 * ページ上での実行役。判断は core/flow.decide() に任せ、ここでは
 *  1) ページを読み取り(adapter.parse)
 *  2) 判断を仰ぎ
 *  3) 結果を実行(クリック・遷移・バックグラウンドへの報告)
 * だけを行う。ユーザー情報の入力・送信は一切行わない。
 */
export class Controller {
  private ctx: CtxResponse | null = null;
  private busy = false;
  private again = false;
  private ended = false;
  private observer: MutationObserver | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private kickTimer: ReturnType<typeof setTimeout> | null = null;
  /** このページで、選びたい種類の選択を済ませたか */
  private optionDone = false;
  /** 種類を選んだあと、ページの表示が切り替わるのを待つ時刻 */
  private settleUntil = 0;
  /** 高速モードが動いている間は、いつもの再読み込みや、一覧からの移動はしない */
  private fastRunning = false;
  /** 順番待ちの画面で、残りのアイテムを足している途中か(v1.6.3) */
  private queueAdding = false;
  private saleArmedFor: number | null = null;
  /** 販売開始の時刻に向けたタイマー(stop() で止める) */
  private saleTimer: ReturnType<typeof setTimeout> | null = null;
  private pumpTimer: ReturnType<typeof setTimeout> | null = null;
  /** 販売開始の5秒前の確認(カートの中身・お店への接続の準備) */
  private preTimer: ReturnType<typeof setTimeout> | null = null;
  private lastStatus: StockStatus | null = null;
  private lastDiag = '';
  private diagCount = 0;
  private lastCtxAt = 0;
  private readonly now: () => number;
  private readonly createdAt: number;

  constructor(private d: ControllerDeps) {
    this.now = d.now ?? (() => Date.now());
    this.createdAt = this.now();
  }

  /**
   * 実行中でなかった(または停止された)ため、このページでは何もしていない状態。
   * 画面側は、これが true のまま「開始」されたら、新しい Controller を作り直す
   * (以前は、ページを開いたときに1回だけ作っていたため、同じページで「停止→開始」すると、再読み込みするまで動かなかった)。
   * エラーで止まったあとも true(同じページで、もう一度「開始」できるように)。ページ移動のための停止(go)では true にしない。
   */
  get dormant(): boolean {
    return this.isDormant || (this.ended && !this.navigating);
  }
  private isDormant = false;
  /** 利用者が「停止」を押したとき: すぐ止めて、休止中にする(次の「開始」で作り直される) */
  sleep(): void {
    this.stop();
    this.isDormant = true;
  }
  /** ツールがページを移動させた(このページでは、もう何もしない) */
  private navigating = false;

  async start(): Promise<void> {
    const ctx = await this.d.bridge.ctx();
    this.ctx = ctx;
    this.lastCtxAt = this.now();
    if (!ctx.active || !ctx.product) {
      this.isDormant = true;
      return;
    }
    // 登録された商品と同じサイトのページだけを対象にする
    try {
      if (new URL(ctx.product.url).host !== new URL(this.d.href()).host) {
        this.isDormant = true;
        return;
      }
    } catch {
      this.isDormant = true;
      return;
    }
    this.observer = new MutationObserver(() => this.kick());
    this.observer.observe(this.d.doc.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    const poll = this.d.pollMs ?? 1000;
    if (poll > 0) this.timer = setInterval(() => this.kick(), poll);
    this.logArrivalFrom(ctx);
    this.d.doc.defaultView?.addEventListener('pagehide', this.onHide);
    await this.evaluate();
  }

  stop(): void {
    this.ended = true;
    this.d.doc.defaultView?.removeEventListener('pagehide', this.onHide);
    if (this.preTimer) clearTimeout(this.preTimer);
    this.preTimer = null;
    this.observer?.disconnect();
    if (this.timer) clearInterval(this.timer);
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    if (this.kickTimer) clearTimeout(this.kickTimer);
    if (this.saleTimer) clearTimeout(this.saleTimer);
    if (this.pumpTimer) clearTimeout(this.pumpTimer);
    this.reloadTimer = null;
    this.kickTimer = null;
    this.saleTimer = null;
    this.pumpTimer = null;
  }

  private ssGet(key: string): string | null {
    const store = this.d.storage ?? safeSession();
    try {
      return store ? store.getItem(key) : null;
    } catch {
      return null;
    }
  }
  private ssSet(key: string, v: string): boolean {
    const store = this.d.storage ?? safeSession();
    if (!store) return false;
    try {
      store.setItem(key, v);
      return true;
    } catch {
      return false;
    }
  }
  /**
   * ツールがページを移動するときは、必ずここを通す。移動の理由を sessionStorage に残し、次のページで
   * 「ツールが移動した」のか「利用者の操作・再読み込み」なのかを、ログに出せるようにする。
   */
  private go(url: string, why: string): void {
    this.navigating = true;
    this.ssSet(NAV_KEY, JSON.stringify({ at: this.now(), by: 'tool', why, from: this.pathOf(this.d.href()).slice(0, 60) }));
    this.d.navigate(url);
  }
  /** ページを離れるとき(ツールが移動していなければ、利用者の操作・再読み込み・お店の移動) */
  private readonly onHide = (): void => {
    try {
      const prev = JSON.parse(this.ssGet(NAV_KEY) ?? 'null') as { at?: number; by?: string } | null;
      if (prev?.by === 'tool' && typeof prev.at === 'number' && this.now() - prev.at < 5000) return;
      this.ssSet(NAV_KEY, JSON.stringify({ at: this.now(), by: 'other', from: this.pathOf(this.d.href()).slice(0, 60), fast: this.fastRunning }));
    } catch {
      /* 記録できなくても、動作には影響しない */
    }
  };
  /** 前のページから、どう移ってきたかを記録する(販売開始の前後10分だけ) */
  private logArrivalFrom(ctx: CtxResponse): void {
    const raw = this.ssGet(NAV_KEY);
    if (!raw) return;
    this.ssSet(NAV_KEY, '');
    let prev: { at?: number; by?: string; why?: string; from?: string; fast?: boolean };
    try {
      prev = JSON.parse(raw) as typeof prev;
    } catch {
      return;
    }
    const t = this.now();
    if (typeof prev.at !== 'number' || t - prev.at > 120_000 || t < prev.at) return;
    const near = [ctx.run.lastSaleAt, ctx.run.nextSaleAt].some((x) => typeof x === 'number' && Math.abs(t - x) < 10 * 60_000);
    if (!near) return;
    let navType = '';
    try {
      const e = this.d.doc.defaultView?.performance?.getEntriesByType?.('navigation')?.[0] as { type?: string } | undefined;
      if (e?.type) navType = `・読み込みの種類=${e.type === 'reload' ? '再読み込み' : e.type === 'back_forward' ? '戻る/進む' : e.type === 'navigate' ? '移動' : e.type}`;
    } catch {
      /* 無視 */
    }
    // ツールの移動の記録でも、15秒以上前のものは、今回の移動とは別(その後に、利用者が再読み込みした等)
    const toolNow = prev.by === 'tool' && t - prev.at < 15_000;
    const who = toolNow
      ? `ツールが移動(${prev.why ?? '-'})`
      : `ツール以外(利用者の操作・再読み込み・お店の移動)${prev.fast ? '・高速モードの途中だった' : ''}${prev.by === 'tool' ? `・前回のツールの移動(${prev.why ?? '-'})は${Math.round((t - prev.at) / 1000)}秒前` : ''}`;
    void this.d.bridge.flow({}, undefined, {
      product: ctx.product?.name ?? '-',
      event: `ページ移動: ${who}・前のページ=${prev.from ?? '-'}・${t - prev.at}msかかった${navType}`.slice(0, 400),
      state: 'diag',
    });
  }
  private progress(short: string, text: string): void {
    try {
      this.d.onProgress?.({ short, text, at: this.now() });
    } catch {
      /* 表示の失敗は、動作に影響させない */
    }
  }
  private pathOf(href: string): string {
    try {
      return new URL(href, this.d.href()).pathname;
    } catch {
      return href;
    }
  }
  private visitedList(ctx: CtxResponse): string[] {
    const flow = ctx.flow;
    const last = ctx.run.lastSaleAt;
    if (!flow || last === null || last === undefined) return [];
    try {
      const a = JSON.parse(this.ssGet(`stock-assist:visited:${flow.runId}:${last}`) ?? '[]') as unknown;
      return Array.isArray(a) ? a.map(String) : [];
    } catch {
      return [];
    }
  }
  private addVisited(ctx: CtxResponse, path: string): void {
    const flow = ctx.flow;
    const last = ctx.run.lastSaleAt;
    if (!flow || last === null || last === undefined) return;
    const list = this.visitedList(ctx);
    if (!list.includes(path)) this.ssSet(`stock-assist:visited:${flow.runId}:${last}`, JSON.stringify([...list, path].slice(-20)));
  }

  /**
   * 販売開始の直後だけ、利用者が開いているページ(商品ページ、または商品を探すための一覧ページ)を、
   * 間隔と回数を絞って再読み込みする。
   * 条件: 自動購入がオン / (商品ページで、在庫なしの表示 もしくは 選びたい種類が選べない)、または(一覧ページ) /
   *       販売開始時刻から windowMs 以内 / 上限回数未満。
   * 回数は、ページが読み込み直されても数えられるよう、sessionStorage に記録する。
   * 一覧から開いた商品ページで、同じページを3回読み直しても買えないときは、一覧に戻って、ほかの商品を探す。
   */
  private maybeScheduleReload(ctx: CtxResponse, snap: PageSnapshot, caps: Capabilities, forceOut = false): void {
    const policy = this.d.adapter.reload;
    if (!policy || !caps.autoMonitor || this.ended || this.reloadTimer) return;
    const isProductOut = snap.kind === 'product' && (snap.stock === 'out' || forceOut);
    const isListing = snap.kind === 'listing';
    if (!isProductOut && !isListing) return;
    const last = ctx.run.lastSaleAt;
    if (last === null || last === undefined) return;
    const t = this.now();
    if (t - last > policy.windowMs || t < last) return;
    const flow = ctx.flow;
    if (!flow || flow.cartAttempted) return;
    const key = `stock-assist:reload:${flow.runId}:${last}`;
    if (!(this.d.storage ?? safeSession())) return; // 回数を記録できないときは、再読み込みしない(安全側)
    const raw = this.ssGet(key);
    const n = Number(raw ?? '0') || 0;
    if (n >= policy.maxAttempts) return;
    const keyword = (ctx.product?.titleKeyword ?? '').trim();
    const here = this.pathOf(this.d.href());
    const hkey = `stock-assist:hits:${flow.runId}:${last}:${here}`;
    const hits = Number(this.ssGet(hkey) ?? '0') || 0;
    // 一覧から開いた商品ページを、3回読み直しても買えない → 一覧へ戻る
    const backToListing = keyword !== '' && snap.kind === 'product' && hits >= 3 && !!ctx.product?.url;
    const rand = this.d.random ?? Math.random;
    // 最初の1回は、すぐ(販売開始の直後を逃さない)。以降は、間隔を空ける。
    const wait = n === 0 ? 250 : Math.round(policy.intervalMs * (0.85 + rand() * 0.4));
    this.progress(
      '再読み込み中',
      backToListing
        ? `買えなかったので、一覧ページへ戻ります(${n + 1}/${policy.maxAttempts}回目)`
        : `${snap.kind === 'listing' ? '一覧ページ' : '商品ページ'}を再読み込みします(${n + 1}/${policy.maxAttempts}回目・約${Math.max(1, Math.round(wait / 1000))}秒後)`,
    );
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      if (this.ended) return;
      if (!this.ssSet(key, String(n + 1))) return;
      const target = backToListing ? (ctx.product?.url as string) : this.d.href();
      if (backToListing) this.addVisited(ctx, here);
      else if (snap.kind === 'product') this.ssSet(hkey, String(hits + 1));
      const label = backToListing
        ? '買えなかったので、一覧ページへ戻る'
        : snap.kind === 'listing'
          ? '一覧ページを再読み込み'
          : '商品ページを再読み込み';
      void this.d.bridge
        .flow({}, 'out_of_stock', { product: ctx.product?.name ?? '-', event: `${label}(${n + 1}/${policy.maxAttempts}回目)`, state: 'out_of_stock' })
        .finally(() => this.go(target, label));
    }, wait);
  }

  /**
   * 原因の特定のためのログ。ページの読み取り結果が変わったときだけ、1行で記録する(同じ内容は記録しない。1ページあたり最大 20 件)。
   * 「動かなかった」ときに、どのページを、どう読み取って、何をしなかったかが、ログに残る。
   */
  private logDiag(ctx: CtxResponse, snap: PageSnapshot, extra: string[]): void {
    if (this.diagCount >= 20) return;
    const kws = parseKeywordLines(ctx.product?.titleKeyword ?? '').map(normText).filter(Boolean);
    const kw = kws.length > 0;
    const matches = kw && snap.links ? snap.links.filter((l) => kws.some((k) => normText(l.text).includes(k))).length : 0;
    const base = this.d.adapter.describe ? this.d.adapter.describe(this.d.doc, new URL(this.d.href())) : [`ページ=${snap.kind}`];
    const lines = [...base, ...(kw && snap.kind === 'listing' ? [`キーワード一致=${matches}件`] : []), ...extra];
    const text = lines.join(' / ');
    const sig = `${snap.kind}|${snap.stock ?? ''}|${snap.links?.length ?? ''}|${matches}|${snap.cartQuantity ?? ''}|${extra.join(',')}`;
    if (sig === this.lastDiag) return;
    this.lastDiag = sig;
    this.diagCount++;
    void this.d.bridge.flow({}, undefined, {
      product: ctx.product?.name ?? '-',
      event: `読み取り: ${text}`.slice(0, 400),
      state: 'diag',
    });
  }
  /**
   * 商品URLにお店のトップページ・一覧ページを登録し、「商品名のキーワード」を設定しているとき、
   * 販売開始のあとに、一覧に並んだ商品から、キーワードを含むものを探して開く。
   * 見つからなければ、間隔を空けて一覧を再読み込みする。戻り値が true なら、このページでの判断は終わり。
   */
  private async handleListing(ctx: CtxResponse, snap: PageSnapshot, caps: Capabilities): Promise<boolean> {
    const product = ctx.product as NonNullable<CtxResponse['product']>;
    // 商品名のキーワードは、1行に1つ(複数可)。上の行が優先。どれか1つを含む商品を開く。
    const keywords = parseKeywordLines(product.titleKeyword ?? '').map(normText).filter(Boolean);
    if (keywords.length === 0 || !caps.autoMonitor) return false;
    await this.setStatus('waiting');
    const policy = this.d.adapter.reload;
    const last = ctx.run.lastSaleAt;
    if (!policy || last === null || last === undefined) return true; // 販売開始の時刻まで、何もしない
    const t = this.now();
    if (t < last || t - last > policy.windowMs) return true;
    const visited = this.visitedList(ctx);
    let hit: ProductLink | undefined;
    for (const k of keywords) {
      hit = (snap.links ?? []).find((l) => normText(l.text).includes(k) && !visited.includes(this.pathOf(l.href)));
      if (hit) break;
    }
    if (hit) {
      this.addVisited(ctx, this.pathOf(hit.href));
      await this.d.bridge.flow({}, 'waiting', { product: product.name, event: '商品ページを開く(商品名のキーワードに一致)', state: 'waiting' });
      this.progress('商品ページへ', '商品名に一致した商品が見つかりました。商品ページを開きます');
      this.stop();
      this.go(hit.href, '商品名に一致した商品ページを開く');
      return true;
    }
    this.maybeScheduleReload(ctx, snap, caps);
    return true;
  }
  /**
   * 販売開始の時刻が近いとき、その時刻の直後に、すぐ動けるようにする。
   * (1秒おきの確認を待たずに、時刻になったら、短い間隔で、販売開始の記録を見に行く)
   */
  private armSale(ctx: CtxResponse, caps: Capabilities): void {
    if (!this.d.adapter.fastPath || !this.d.fetch || !caps.autoMonitor) return;
    const at = ctx.run.nextSaleAt;
    if (!at || at === this.saleArmedFor) return;
    const delay = at - this.now();
    if (delay < -1000 || delay > 3_600_000) return;
    this.saleArmedFor = at;
    this.saleTimer = setTimeout(() => {
      this.saleTimer = null;
      this.pumpSale(at);
    }, Math.max(0, delay));
    // カートの中身の確認: いま(時間があれば)と、販売開始の5秒前。
    // 5秒前の確認は、お店への接続を温めておく役目もある(12-08 は、最初の一覧の読み込みだけ 938ms かかった)
    if (delay > 30_000) void this.preflight(ctx, '事前');
    if (delay > 5_000) {
      this.preTimer = setTimeout(() => {
        this.preTimer = null;
        void this.preflight(ctx, '5秒前');
      }, delay - 5_000);
    }
  }

  /**
   * 販売開始の前に、カートの中身を読む(記録と、お知らせ)。
   * カートに商品が残っていると、カートに入れたあとの確認で「想定外」になって止まるため、前もって知らせる。
   */
  private async preflight(ctx: CtxResponse, label: string): Promise<void> {
    const f = this.d.fetch;
    if (!f || this.ended) return;
    const product = ctx.product?.name ?? '-';
    const log = (event: string) => void this.d.bridge.flow({}, undefined, { product, event: event.slice(0, 400), state: 'diag' });
    const a = this.now();
    try {
      const res = await f(`${new URL(this.d.href()).origin}/cart.js`, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
      const ms = this.now() - a;
      if (!res.ok) {
        log(`販売開始前の確認(${label}): カート HTTP ${res.status}・${ms}ms`);
        return;
      }
      const cart = (await res.json().catch(() => null)) as { items?: { quantity?: unknown }[] } | null;
      const items = Array.isArray(cart?.items) ? cart.items : [];
      const qty = items.reduce((s, i) => s + (Number(i?.quantity) || 0), 0);
      log(`販売開始前の確認(${label}): カート HTTP 200・${ms}ms・${items.length === 0 ? '空' : `${items.length}行(${qty}個)・商品が入っています`}`);
      if (items.length > 0 && !this.ended && ctx.flow) {
        void this.d.bridge.notify(
          `cartpre:${ctx.flow.runId}:${ctx.run.nextSaleAt ?? 0}`,
          'カートに商品が入っています',
          '販売開始の前に、カートを空にしてください。入ったままだと、チェックアウトに混ざったり、途中で止まったりすることがあります。',
          'error',
          false,
        );
      }
    } catch (e) {
      log(`販売開始前の確認(${label}): カートを読めませんでした(${e instanceof Error ? e.message : String(e)}・${this.now() - a}ms)`);
    }
  }
  private pumpSale(at: number): void {
    const begun = this.now();
    const run = () => {
      if (this.ended) return;
      if ((this.ctx?.run.lastSaleAt ?? 0) >= at) {
        this.kick();
        return;
      }
      if (this.now() - begun > 3000) return;
      this.lastCtxAt = 0; // 販売開始の記録を、すぐ読み直す
      this.kick();
      this.pumpTimer = setTimeout(run, 40);
    };
    run();
  }

  /**
   * 高速モードを始める条件: 自動購入がオン / 販売開始から windowMs 以内 / まだカートに入れていない /
   * 商品ページ・一覧ページ(それ以外のページは、いつもの処理) / この販売開始で、まだ終わっていない。
   * 戻り値が true のあいだは、このページでの、ほかの処理はしない。
   */
  private maybeStartFast(ctx: CtxResponse, snap: PageSnapshot, caps: Capabilities, product: NonNullable<CtxResponse['product']>): boolean {
    if (this.fastRunning) return true;
    const policy = this.d.adapter.fastPath;
    const fetcher = this.d.fetch;
    if (!policy || !fetcher || !caps.autoMonitor || !caps.autoCart || this.ended) return false;
    const last = ctx.run.lastSaleAt;
    const flow = ctx.flow;
    if (last === null || last === undefined || !flow || flow.cartAttempted) return false;
    const t = this.now();
    // 複数のアイテム(2つ以上)は、高速モードのあとも、再読み込みの時間(2分)まで、同じ方法で(約2秒おきに)確かめる
    // カタログで選んだ商品(1つでも)も同じ扱い(v1.6.0)
    const multi = itemsOf(product) !== null;
    const window = multi ? Math.max(policy.windowMs, this.d.adapter.reload?.windowMs ?? 0) : policy.windowMs;
    if (t < last || t - last > window) return false;
    if (snap.kind !== 'product' && snap.kind !== 'listing' && snap.kind !== 'unknown') return false;
    // 一覧ページを読まないお店(productOnly)は、登録したURLが商品ページのときだけ。一覧のURLなら、いつもの処理(再読み込み)で探す
    if (policy.productOnly) {
      if (multi ? !(product.items ?? []).some((it) => !!it.url && productUrlFor(this.d.adapter, it.url) !== null) : productUrlFor(this.d.adapter, product.url) === null) return false;
    }
    const key = `stock-assist:fast:${flow.runId}:${last}`;
    if (!(this.d.storage ?? safeSession()) || this.ssGet(key) === 'done') return false;
    this.fastRunning = true;
    void this.runFastPath(ctx, product, last, key, fetcher);
    return true;
  }

  private async runFastPath(
    ctx: CtxResponse,
    product: NonNullable<CtxResponse['product']>,
    last: number,
    key: string,
    fetcher: NonNullable<ControllerDeps['fetch']>,
  ): Promise<void> {
    const base = this.d.adapter.fastPath as NonNullable<SiteAdapter['fastPath']>;
    // 確認の開始を遅らせるのは、販売開始の時刻(ちょうどの分)を待っていたときだけ。
    // 止まったあとに開始し直したとき(販売開始の記録が、その時刻になる)は、すぐ確認する
    const onTime = last % 60_000 < 2_000;
    const policy = onTime ? base : { ...base, startDelayMs: 0 };
    const flow = ctx.flow as FlowState;
    if (!onTime)
      void this.d.bridge.flow({}, undefined, { product: product.name, event: `開始し直し: このあとの「販売開始から」は、開始し直した時刻(${jstClock(last)})からの時間です(予定の販売開始時刻からではありません)`, state: 'diag' });
    const logLine = (event: string, state = 'diag') => void this.d.bridge.flow({}, undefined, { product: product.name, event: event.slice(0, 400), state });
    let r: FastResult;
    try {
      this.progress('高速モード確認中', '高速モードを始めました。画面は切り替えずに、裏でお店のデータを読んでいます');
      await this.d.bridge.flow({}, 'waiting', { product: product.name, event: `高速モード開始(画面を切り替えず、裏で約${policy.intervalMs / 1000}秒おきに確認${policy.startDelayMs ? `・販売開始の${policy.startDelayMs / 1000}秒後から` : ''}${policy.productOnly ? '・商品データだけ' : ''})`, state: 'waiting' });
      // productOnly のお店は、商品データを `/products/<名前>.js` で読む(一覧の中の商品URL `/collections/…/products/…` でも)
      const fastProduct = policy.productOnly ? { ...product, url: productUrlFor(this.d.adapter, product.url) ?? product.url } : product;
      const deps: FastDeps = this.fastDeps(product, fetcher);
      const itemsMode: ItemsMode = this.d.adapter.queueAddItems && this.rowCount(product) >= 1 ? 'cart' : 'link';
      // 初回商品の範囲「一覧の全商品」(順番待ちの間に足す仕組みのあるお店だけ)
      const anyFirst = this.d.adapter.queueAddItems === true && product.firstScope === 'all';
      if (itemsOf(product) !== null) {
        // 複数のアイテム・カタログの商品: 販売開始から20秒は高速モードの間隔、そのあと2分までは再読み込みと同じ約2秒おき(読むものの数に合わせて広げる)
        r = { status: 'timeout', polls: 0 };
        if (this.now() - last <= policy.windowMs) r = await runFastItems(product, last, policy, deps, '高速', { mode: itemsMode, ...(anyFirst ? { anyFirst: true } : {}) });
        const reload = this.d.adapter.reload;
        if (r.status === 'timeout' && reload && !this.ended) {
          logLine(`高速モード(複数)の${policy.windowMs / 1000}秒で買えなかったため、約${reload.intervalMs / 1000}秒おきに、販売開始から${reload.windowMs / 1000}秒まで確かめます`);
          r = await runFastItems(product, last, { windowMs: reload.windowMs, intervalMs: reload.intervalMs, maxInFlight: 1, ...(policy.productOnly ? { productOnly: true } : {}) }, deps, '再確認', { mode: itemsMode, ...(anyFirst ? { anyFirst: true } : {}) });
        }
      } else {
        r = await runFast(fastProduct, last, policy, deps);
      }
    } catch (e) {
      r = { status: 'failed', reason: e instanceof Error ? e.message : String(e), cartTouched: false };
    }
    this.fastRunning = false;
    if (this.ended) return;
    this.ssSet(key, 'done');
    await this.afterFast(r, product, last, flow, policy);
  }

  /** 高速モードで使う、通信・記録などの道具 */
  private fastDeps(product: NonNullable<CtxResponse['product']>, fetcher: NonNullable<ControllerDeps['fetch']>): FastDeps {
    const logLine = (event: string, state = 'diag') => void this.d.bridge.flow({}, undefined, { product: product.name, event: event.slice(0, 400), state });
    return {
      fetch: fetcher,
      now: this.now,
      sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
      parseHtml: (html) => new DOMParser().parseFromString(html, 'text/html'),
      adapter: this.d.adapter,
      ...(this.d.onObserve ? { observe: this.d.onObserve } : {}),
      shouldContinue: () => !this.ended,
      canProceed: async () => {
        // 最新の状態で、確かめる(実行が止められた・商品が無効になった・すでにカートに入れた、なら進まない)
        if (!(await this.refreshCtx(true))) return false;
        const c = this.ctx as CtxResponse;
        return !!c.product?.enabled && !!c.flow && c.flow.step !== 'stopped' && c.flow.step !== 'done' && !c.flow.cartAttempted;
      },
      markAttempt: async (attempted, detail) => {
        // 戻すとき(カートに入っていないと確かめたとき)は releaseAttempt。cartAttempted: false だけでは、記録は戻らない
        const next = await this.d.bridge.flow(attempted ? { cartAttempted: true } : { releaseAttempt: true }, attempted ? 'in_stock' : undefined, {
          product: product.name,
          event: detail,
          state: attempted ? 'in_stock' : 'diag',
        });
        if (next) this.ctx = { ...(this.ctx as CtxResponse), flow: next };
      },
      log: (m) => logLine(m),
      progress: (p) =>
        this.progress('高速モード確認中', `高速モードで確認中(画面は切り替えず、裏で読んでいます)・販売開始から${(p.elapsedMs / 1000).toFixed(1)}秒・確認${p.polls}回 — ${p.text}`),
      // 見つけたら、カートに入れずに、チェックアウトを直接開く(サイトが対応しているとき)
      directCheckout: this.d.directCheckout ?? true,
      // 一覧ページのURLに毎回違う印を付け、一覧のデータ版も同時に読む(どちらが早く見つけるかを記録)
      bustCache: this.d.fastSources ?? true,
      // 一覧のデータ版(products.json)は読まない(v1.5.3。実機で、一覧ページより先に見つけたことが一度もなかった)
      jsonListing: false,
      listingCard: this.d.fastSources ?? true,
      // 一覧ページの「商品の並び」の部分だけを読む(いま開いている一覧ページが、設定の一覧ページと同じときだけ)
      ...(this.d.fastSources ?? true ? sectionOf(new URL(product.url), this.d.href()) : {}),
      // 返事が来ない通信で、確認が止まらないように(打ち切って読み直す)
      timer: (ms) => {
        let id: ReturnType<typeof setTimeout> | undefined;
        const promise = new Promise<void>((res) => {
          id = setTimeout(res, ms);
        });
        return { promise, cancel: () => clearTimeout(id) };
      },
    };
  }

  /** 高速モードの結果に合わせて、次へ進む */
  private async afterFast(r: FastResult, product: NonNullable<CtxResponse['product']>, last: number, flow: FlowState, policy: NonNullable<SiteAdapter['fastPath']>): Promise<void> {
    const logLine = (event: string, state = 'diag') => void this.d.bridge.flow({}, undefined, { product: product.name, event: event.slice(0, 400), state });
    const url = new URL(this.d.href());
    switch (r.status) {
      case 'direct': {
        // チェックアウトを直接開く。着いた先(チェックアウト)は、いつもの処理で「支払い画面へ引き渡し」になる。
        // 売り切れなどでカートの画面に戻されたときは、検知の時刻から制限時間(60秒)で止まる
        await this.d.bridge.flow(
          { step: 'carted', detectedAt: r.detectedAt, timestamps: { T1: r.detectedAt, T2: r.detectedAt } },
          'in_stock',
          { product: product.name, event: `高速: チェックアウトを直接開く(${r.label.slice(0, 40)}) 販売開始から${r.elapsedMs}ms・確認${r.polls}回`, state: 'in_stock', durationMs: r.elapsedMs },
        );
        this.progress('チェックアウトへ', `見つけました(販売開始から${(r.elapsedMs / 1000).toFixed(1)}秒)。チェックアウトを直接開きます`);
        // 複数のアイテム(1つ目を1個だけ開いたとき): 順番待ちの画面で、残りを入れるための記録(このタブだけ)
        if (r.rows) this.saveQueueState(flow.runId, last, { rows: r.rows, addedQty: {}, doneQty: r.doneQty ?? {}, partial: r.partial ?? {}, dropped: [], ...(r.provisional ? { provisional: r.provisional } : {}) });
        if (r.provisional) logLine(`希望外の仮の商品(1個)でチェックアウトを開きます。希望の商品ではありません。希望品が買える状態になれば、順番待ちの間に仮の1個だけ外して希望品にします。順番待ちを経ずに決済の画面になった場合は、ここで止めます(購入の成功とは扱いません)`);
        void this.d.bridge.notify(`stock:${flow.runId}`, '商品が見つかりました', `${product.name}: チェックアウトを開きます。`, 'stock', false);
        this.stop();
        this.go(r.url, '高速: チェックアウトを直接開く');
        return;
      }
      case 'added': {
        const t = this.now();
        const stamps: Timestamps = { T1: r.detectedAt, T2: r.detectedAt, T3: t };
        await this.d.bridge.flow(
          { step: 'carted', detectedAt: r.detectedAt, timestamps: stamps },
          'in_stock',
          { product: product.name, event: `高速: カートに追加(${r.label.slice(0, 40)}) 販売開始から${r.elapsedMs}ms・確認${r.polls}回${r.verified ? '' : '・カートの確認は、次の画面で'}`, state: 'in_stock', durationMs: r.elapsedMs },
        );
        this.progress('カートに入れました', `カートに入れました(販売開始から${(r.elapsedMs / 1000).toFixed(1)}秒)。${r.verified ? 'チェックアウト' : 'カート'}へ移動します`);
        // 複数のアイテム(カートに入れて進んだとき): 順番待ちの画面で、残りのアイテムを足すための記録(このタブだけ)
        if (r.rows) this.saveQueueState(flow.runId, last, { rows: r.rows, addedQty: r.addedQty ?? {}, doneQty: r.doneQty ?? {}, partial: r.partial ?? {}, dropped: [] });
        void this.d.bridge.notify(`stock:${flow.runId}`, 'カートに入れました', `${product.name}: チェックアウトへ進みます。`, 'stock', false);
        const target = r.verified ? this.d.adapter.checkoutUrl(url) : this.d.adapter.cartUrl(url);
        this.stop();
        if (target) this.go(target, r.verified ? '高速: チェックアウトへ' : '高速: カートで確認');
        else await this.d.bridge.halt('automation_disabled', 'チェックアウトへの自動移動は無効です');
        return;
      }
      case 'stopped':
        this.progress('停止', `高速モードで止まりました: ${r.reason}`);
        this.stop();
        await this.d.bridge.halt(r.code, r.reason);
        return;
      case 'timeout':
        if (itemsOf(product) !== null) {
          // 複数のアイテム・カタログの商品は、再読み込みの時間(2分)まで確かめ終えている。ここで止める(1つ目のアイテムだけを買う動きにはしない)
          const sec = (this.d.adapter.reload?.windowMs ?? policy.windowMs) / 1000;
          logLine(`複数のアイテム: 販売開始から${sec}秒たっても、買えるアイテムがありませんでした(確認${r.polls}回)`);
          this.progress('停止', `販売開始から${sec}秒たっても、買えるアイテムがありませんでした`);
          this.stop();
          await this.d.bridge.halt('timeout', `販売開始から${sec}秒たっても、買えるアイテムがありませんでした`);
          return;
        }
        this.progress('再読み込みへ', `高速モードの${policy.windowMs / 1000}秒で買えなかったため、ページの再読み込みで探します`);
        logLine(`高速モード終了: ${policy.windowMs / 1000}秒たっても買えませんでした(確認${r.polls}回)。いつもの再読み込みに切り替えます`);
        break;
      case 'failed': {
        if (r.cartTouched) {
          // カートに入ったかどうか分からない。商品ページでは確かめられず止まったままになるので、カート画面で確かめる
          // (検知の時刻を入れて、制限時間(60秒)で止まるようにする)
          const target = this.d.adapter.cartUrl(url);
          logLine(`高速モード終了: ${r.reason}。カート画面で確かめます`);
          this.progress('カートを確認', `${r.reason}。カート画面で確かめます`);
          if (target) {
            const t = this.now();
            await this.d.bridge.flow({ detectedAt: t, timestamps: { T1: t, T2: t } });
            this.stop();
            this.go(target, '高速: 結果が分からないため、カートで確認');
            return;
          }
        }
        logLine(`高速モード終了: ${r.reason}。いつもの処理に切り替えます`);
        this.progress('高速モード終了', `高速モード終了: ${r.reason}。いつもの処理に切り替えます`);
        break;
      }
    }
    this.kick();
  }

  // ---------------------------------------------------------------- 順番待ちの間に、残りのアイテムを足す(v1.6.3)
  private qKey(runId: string, last: number): string {
    return `stock-assist:qadd:${runId}:${last}`;
  }

  /** 記録(このタブだけ。販売開始ごと)。読めなければ null */
  private queueState(runId: string, last: number): QueueState | null {
    const raw = this.ssGet(this.qKey(runId, last));
    if (!raw) return null;
    try {
      const o = JSON.parse(raw) as Partial<QueueState> | null;
      if (!o || !Array.isArray(o.rows)) return null;
      const ints = (a: unknown): number[] => (Array.isArray(a) ? a.filter((x): x is number => Number.isSafeInteger(x)) : []);
      const nums = (a: unknown): Record<string, number> => {
        const out: Record<string, number> = {};
        if (a && typeof a === 'object') for (const [k, v] of Object.entries(a)) if (/^\d{1,20}$/.test(k) && Number.isSafeInteger(v)) out[k] = v as number;
        return out;
      };
      return {
        rows: ints(o.rows),
        addedQty: nums(o.addedQty),
        doneQty: nums(o.doneQty),
        partial: nums(o.partial),
        dropped: ints(o.dropped),
        ...(typeof o.startedAt === 'number' ? { startedAt: o.startedAt } : {}),
        ...(o.halted === true ? { halted: true } : {}),
        ...(o.provisional && typeof o.provisional === 'object' && Number.isSafeInteger((o.provisional as { id?: unknown }).id) && (o.provisional as { id: number }).id > 0
          ? { provisional: { id: (o.provisional as { id: number }).id, label: String((o.provisional as { label?: unknown }).label ?? '').slice(0, 40) } }
          : {}),
      };
    } catch {
      return null;
    }
  }

  /** 「1つ目(残りの個数)・3つ目」のような説明 */
  private restText(rest: number[], s: QueueState | null): string {
    return rest.map((n) => (s?.partial && s.partial[String(n)] !== undefined ? `${n}つ目(残りの個数)` : `${n}つ目`)).join('・');
  }

  private saveQueueState(runId: string, last: number, s: QueueState): void {
    this.ssSet(this.qKey(runId, last), JSON.stringify(s));
  }

  /** 順番待ちの間に足す対象の行の数。複数のアイテム(2つ以上)、または初回商品の範囲「一覧の全商品」の1つ(希望の商品) */
  private rowCount(product: NonNullable<CtxResponse['product']>): number {
    const n = product.items?.length ?? 0;
    if (n >= 2) return n;
    return product.firstScope === 'all' && itemsOf(product) !== null ? 1 : 0;
  }

  /** まだカートに入れていないアイテムの番号(順番待ちの間に足す対象)。カートに入れて進んだ記録が無ければ空 */
  private queueRest(product: NonNullable<CtxResponse['product']>, runId: string, last: number): number[] {
    const n = this.rowCount(product);
    if (!this.d.adapter.queueAddItems || n < 1) return [];
    const s = this.queueState(runId, last);
    if (!s || s.halted) return [];
    return Array.from({ length: n }, (_, i) => i + 1).filter((no) => !s.rows.includes(no) && !s.dropped.includes(no));
  }

  /**
   * 順番待ちの画面(ツールがカートに入れて進んだあと)で、まだ入れていないアイテム(1個だけ入れたアイテムの残りの個数も)を確かめ、
   * 全部買える状態になったら、まとめてカートに入れて、チェックアウトを開き直す(所有者の指示 12-17)。
   * 探す間は、画面は切り替えない。探すのは、最初にこの画面になってから、再読み込みの時間(2分)まで(開き直したあとも、同じ時間の中で続ける)。
   * お店の制限(429など)に当たったら、足すのをやめる(順番待ちは、そのまま)。
   */
  private maybeStartQueueAdds(caps: Capabilities, product: NonNullable<CtxResponse['product']>, flow: FlowState): void {
    if (this.queueAdding || this.ended || !caps.autoMonitor || !caps.autoCart || !flow.cartAttempted) return;
    const fetcher = this.d.fetch;
    const reload = this.d.adapter.reload;
    const last = this.ctx?.run.lastSaleAt;
    if (!fetcher || !reload || last === null || last === undefined) return;
    const s = this.queueState(flow.runId, last);
    const rest = this.queueRest(product, flow.runId, last);
    if (!s || rest.length === 0) return;
    const t = this.now();
    const first = s.startedAt === undefined;
    const startedAt = s.startedAt ?? t;
    if (t - startedAt > reload.windowMs) return;
    if (first) this.saveQueueState(flow.runId, last, { ...s, startedAt });
    this.queueAdding = true;
    void this.runQueueAdds(product, flow, last, { ...s, startedAt }, rest, first, fetcher, reload);
  }

  private async runQueueAdds(
    product: NonNullable<CtxResponse['product']>,
    flow: FlowState,
    last: number,
    s: QueueState & { startedAt: number },
    rest: number[],
    first: boolean,
    fetcher: NonNullable<ControllerDeps['fetch']>,
    reload: NonNullable<SiteAdapter['reload']>,
  ): Promise<void> {
    const logLine = (event: string) => void this.d.bridge.flow({}, undefined, { product: product.name, event: event.slice(0, 400), state: 'diag' });
    const deps: FastDeps = {
      ...this.fastDeps(product, fetcher),
      // 足す前に、最新の状態で確かめる(止められた・完了した・順番待ちの画面ではなくなった、なら足さない)
      canProceed: async () => {
        if (!(await this.refreshCtx(true))) return false;
        const c = this.ctx as CtxResponse;
        if (!c.product?.enabled || !c.flow || c.flow.step !== 'queued' || !c.flow.cartAttempted) return false;
        return this.d.adapter.parse(this.d.doc, new URL(this.d.href())).kind === 'queue';
      },
      markAttempt: async () => undefined,
      progress: (p) => this.progress('順番待ち', `順番待ちの画面です。並んだまま、まだ入れていないアイテムを確認中(確認${p.polls}回) — ${p.text}`),
    };
    if (first)
      logLine(`順番待ちの画面: まだ入れていないアイテム(${this.restText(rest, s)})を約${reload.intervalMs / 1000}秒おきに確かめ、全部買える状態になったら、まとめてカートに入れて、チェックアウトを開き直します(${reload.windowMs / 1000}秒たってもそろわなければ、そのとき入れられる分だけ。順番は飛ばしません)`);
    let r: FastResult;
    try {
      r = await runFastItems(product, s.startedAt, { windowMs: reload.windowMs, intervalMs: reload.intervalMs, maxInFlight: 1 }, deps, '順番待ちの間', {
        mode: 'queue',
        ...(s.provisional ? { provisional: { id: s.provisional.id } } : {}),
        onProvisionalRemoved: () => {
          const cur = this.queueState(flow.runId, last) ?? s;
          const { provisional: _p, ...rest } = cur;
          void _p;
          this.saveQueueState(flow.runId, last, rest);
        },
        skipRows: [...s.rows, ...s.dropped],
        addedQty: s.addedQty,
        doneQty: s.doneQty,
        partial: s.partial,
        onAdded: (rows, addedQty, dropped, doneQty) => {
          const cur = this.queueState(flow.runId, last) ?? s;
          this.saveQueueState(flow.runId, last, { ...cur, rows: [...new Set([...cur.rows, ...rows])], addedQty, doneQty, dropped, startedAt: s.startedAt });
        },
      });
    } catch (e) {
      r = { status: 'failed', reason: e instanceof Error ? e.message : String(e), cartTouched: false };
    }
    this.queueAdding = false;
    if (this.ended) return;
    const halt = (): void => {
      const cur = this.queueState(flow.runId, last);
      if (cur) this.saveQueueState(flow.runId, last, { ...cur, halted: true });
    };
    switch (r.status) {
      case 'added': {
        // 足せたら、チェックアウトを開き直す(所有者が手作業で確かめた手順。開き直しても、順番待ちの時間は変わらなかった)
        const target = this.d.adapter.checkoutUrl(new URL(this.d.href()));
        const rest = this.queueRest(product, flow.runId, last);
        const gaveUp = this.queueState(flow.runId, last)?.dropped ?? [];
        logLine(
          `順番待ちの間に、${(r.rows ?? []).join('・')}つ目をカートに入れました。チェックアウトを開き直します${rest.length > 0 ? `(まだのアイテム: ${rest.join('・')}つ目。開き直した先が順番待ちなら、続けて確かめます)` : '(登録したアイテムは、すべてカートに入れました)'}${gaveUp.length > 0 ? `・${gaveUp.join('・')}つ目は入らなかったため、あきらめました` : ''}`,
        );
        void this.d.bridge.notify(`qadd:${flow.runId}:${(r.rows ?? []).join('-')}`, 'カートに足しました', '順番待ちの間に商品をカートに足し、チェックアウトを開き直します。順番が来たら、チェックアウトの中身(商品・個数)を確かめてください。', 'stock', false);
        if (!target || this.ended) break;
        this.stop();
        this.go(target, '順番待ちの間にカートに足したので、チェックアウトを開き直す');
        break;
      }
      case 'stopped':
        halt();
        logLine(`残りのアイテムを足すのをやめました: ${r.reason}(順番待ちは、そのまま続きます)`);
        break;
      case 'timeout':
        logLine(`順番待ちの間に${reload.windowMs / 1000}秒探しましたが、まだ入れていないアイテムは買える状態になりませんでした(順番待ちは、そのまま続きます)`);
        break;
      case 'failed':
        if (!r.reason.includes('順番待ちの画面ではなくなった')) halt();
        logLine(`残りのアイテムを足すのをやめました: ${r.reason}`);
        break;
      default:
        break;
    }
  }

  /**
   * 原因の特定のための記録: カート・チェックアウトの画面に着いた時刻を、「販売開始から何ミリ秒」で残す
   * (ツールがカートに入れたあと、または手動のとき)。この画面の読み込みにかかった時間も添える。
   */
  private logArrival(ctx: CtxResponse, snap: PageSnapshot, product: NonNullable<CtxResponse['product']>): void {
    const last = ctx.run.lastSaleAt;
    const flow = ctx.flow;
    if (last === null || last === undefined || !flow) return;
    const label = snap.kind === 'payment' || snap.kind === 'checkout' ? 'チェックアウト画面' : snap.kind === 'cart' ? 'カート画面' : snap.kind === 'queue' ? '順番待ちの画面(待機列。決済の画面ではありません)' : '';
    if (!label) return;
    const t = this.now();
    if (t < last || t - last > 10 * 60_000) return;
    const key = `stock-assist:arrive:${flow.runId}:${last}:${snap.kind}`;
    if (this.ssGet(key) === '1' || !this.ssSet(key, '1')) return;
    const loadMs = Math.round(this.d.doc.defaultView?.performance?.now?.() ?? -1);
    void this.d.bridge.flow({}, undefined, {
      product: product.name,
      event: `${label}に到達(販売開始から${t - last}ms${loadMs >= 0 ? `・この画面を開いてから${loadMs}ms` : ''}・${flow.cartAttempted ? 'ツールがカートに入れた' : '手動'})`,
      state: 'arrive',
      durationMs: t - last,
    });
    if (snap.kind === 'queue') {
      const rest = this.queueRest(product, flow.runId, last);
      void this.d.bridge.notify(
        `queue:${flow.runId}`,
        '順番待ちです',
        rest.length > 0
          ? `お店の順番待ちの画面です。まだ決済の画面ではありません。この画面のまま待ってください。まだ入れていないアイテム(${this.restText(rest, this.queueState(flow.runId, last))})が全部買える状態になったら、ツールがカートに入れて、チェックアウトを開き直します。`
          : 'お店の順番待ちの画面です。まだ決済の画面ではありません。この画面のまま待ってください(ツールは何もしません)。',
        'stock',
        false,
      );
    }
  }

  private kick(): void {
    if (this.ended) return;
    if (this.busy) {
      this.again = true;
      return;
    }
    void this.evaluate();
  }

  /** テスト用: 1回分の評価が終わるまで待つ */
  async evaluate(): Promise<void> {
    if (this.busy || this.ended) return;
    this.busy = true;
    try {
      do {
        this.again = false;
        await this.step();
      } while (this.again && !this.ended);
    } catch (e) {
      this.progress('停止', `予期しないエラーで止まりました: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`);
      this.stop();
      await this.d.bridge.halt('internal', e instanceof Error ? e.message : String(e));
    } finally {
      this.busy = false;
    }
  }

  /** カートのデータ(読めたときだけ。3秒に1回まで読み直す) */
  private cartApi: { at: number; qty: number; kinds: number; rows: number; sig: string } | null = null;
  private cartApiTried = 0;
  private async fillCartFromApi(ctx: CtxResponse, snap: PageSnapshot, url: URL): Promise<void> {
    const f = this.d.fetch;
    if (!f) return;
    if (this.now() - this.cartApiTried >= 3000) {
      this.cartApiTried = this.now();
      const a = this.now();
      try {
        const res = await f(`${url.origin}/cart.js`, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
        const ms = this.now() - a;
        const cart = res.ok ? ((await res.json().catch(() => null)) as { items?: { quantity?: unknown; handle?: unknown; product_id?: unknown }[] } | null) : null;
        if (cart && Array.isArray(cart.items)) {
          const items = cart.items;
          const qty = items.reduce((s, i) => s + (Number(i?.quantity) || 0), 0);
          const kinds = new Set(items.map((i) => String(i?.product_id ?? i?.handle ?? ''))).size;
          const sig = `${items.length}|${qty}|${kinds}`;
          if (this.cartApi?.sig !== sig) {
            void this.d.bridge.flow({}, undefined, {
              product: ctx.product?.name ?? '-',
              event: `カートのデータ: HTTP ${res.status}・${ms}ms・${items.length}行(${qty}個)・商品${kinds}種類`,
              state: 'diag',
            });
          }
          this.cartApi = { at: this.now(), qty, kinds, rows: items.length, sig };
        } else if (!this.cartApi) {
          void this.d.bridge.flow({}, undefined, { product: ctx.product?.name ?? '-', event: `カートのデータを読めません(HTTP ${res.status}・${ms}ms)。画面の表示で判断します`, state: 'diag' });
        }
      } catch (e) {
        if (!this.cartApi) void this.d.bridge.flow({}, undefined, { product: ctx.product?.name ?? '-', event: `カートのデータを読めません(${e instanceof Error ? e.message : String(e)})。画面の表示で判断します`, state: 'diag' });
      }
    }
    if (this.cartApi) {
      snap.cartQuantity = this.cartApi.qty;
      snap.cartHasOther = this.cartApi.kinds > 1;
    }
  }

  private cappedLogged = false;
  /**
   * お店の購入上限を超える希望数量を、上限まで減らす(アダプターが capQuantityToLimit のときだけ。
   * それ以外のお店は、これまでどおり decide() が「上限を超える数量」として止める)。
   * 上限は、登録した商品のページに出ているものだけを使う(別の商品のページの上限は使わない)。
   */
  private capToLimit(product: NonNullable<CtxResponse['product']>, snap: PageSnapshot): NonNullable<CtxResponse['product']> {
    const { adapter } = this.d;
    if (!adapter.capQuantityToLimit || snap.kind !== 'product' || snap.maxPerOrder === undefined || product.quantity <= snap.maxPerOrder) return product;
    let key: string | null = null;
    try {
      key = adapter.productKey(new URL(product.url));
    } catch {
      key = null;
    }
    if (key === null || snap.productKey !== key) return product;
    if (!this.cappedLogged) {
      this.cappedLogged = true;
      void this.d.bridge.flow({}, undefined, {
        product: product.name,
        event: `希望数量${product.quantity}個は、お店の購入上限(1会計${snap.maxPerOrder}個)を超えるため、${snap.maxPerOrder}個にします`,
        state: 'diag',
      });
    }
    return { ...product, quantity: snap.maxPerOrder };
  }

  private async refreshCtx(force: boolean): Promise<boolean> {
    if (force || this.now() - this.lastCtxAt > 500) {
      this.ctx = await this.d.bridge.ctx();
      this.lastCtxAt = this.now();
    }
    if (!this.ctx || !this.ctx.active || !this.ctx.flow || !this.ctx.product) {
      this.stop(); // 停止された/完了した
      this.isDormant = true;
      return false;
    }
    return true;
  }

  private async step(): Promise<void> {
    if (!(await this.refreshCtx(false))) return;
    const ctx = this.ctx as CtxResponse;
    let flow = ctx.flow as FlowState;
    const { adapter } = this.d;
    const url = new URL(this.d.href());
    const snap = adapter.parse(this.d.doc, url);
    const product = this.capToLimit(ctx.product as NonNullable<CtxResponse['product']>, snap);
    const t = this.now();
    const caps = effectiveCaps(adapter, ctx.autoPurchase);
    this.logDiag(ctx, snap, [caps.autoMonitor ? '自動購入=ON' : '自動購入=OFF']);
    // カートの画面は、画面の形ではなく、お店のカートのデータ(/cart.js)で判断する(v1.5.0)。
    // 12-11 の実機で、画面からは数量を読めず、関係のない商品リンクまで「別の商品」と数えて止まったおそれがあったため
    if (snap.kind === 'cart' && flow.cartAttempted) await this.fillCartFromApi(ctx, snap, url);

    // --- 高速モード: 販売開始の直前に、確認を細かくし、直後に、裏で商品を探してカートに入れる ---
    this.armSale(ctx, caps);
    if (this.maybeStartFast(ctx, snap, caps, product)) {
      await this.setStatus('waiting');
      return;
    }

    // --- 一覧ページ: 商品名のキーワードで商品を探して開く ---
    if (snap.kind === 'listing' && (await this.handleListing(ctx, snap, caps))) return;

    // --- 商品ページ: 選びたい種類を、キーワードの優先順に選ぶ(このページで1回だけ) ---
    if (snap.kind === 'product' && caps.autoMonitor && adapter.selectOption && (product.optionKeywords?.length ?? 0) > 0 && !flow.cartAttempted) {
      if (!this.optionDone) {
        const r = adapter.selectOption(this.d.doc, product.optionKeywords as string[]);
        if (r.status === 'selected') {
          this.optionDone = true;
          this.settleUntil = t + 700; // 種類を切り替えたあと、ボタンの表示が変わるのを待つ
          void this.d.bridge.flow({}, undefined, { product: product.name, event: `種類を選択: ${r.label ?? ''}`, state: 'waiting' });
          this.kickTimer = setTimeout(() => this.kick(), 800);
          return;
        }
        if (r.status === 'none') {
          // 選びたい種類が、いまは選べない(売り切れ・まだ出ていない)。在庫なしとして待ち、再読み込みする。
          await this.setStatus('out_of_stock');
          this.maybeScheduleReload(ctx, snap, caps, true);
          return;
        }
        this.optionDone = true; // すでに選ばれている / 選択肢がない
      }
      if (t < this.settleUntil) return;
    }

    this.logArrival(ctx, snap, product);

    // --- 観測による時刻の記録(T3: カート反映, T4: チェックアウト到達) ---
    const stamps: Timestamps = {};
    let step = flow.step;
    if (flow.cartAttempted && flow.timestamps.T3 === undefined) {
      const carted =
        (snap.kind === 'product' && (snap.cartQuantity ?? 0) >= 1) ||
        (snap.kind === 'cart' && (snap.cartQuantity ?? 0) >= 1);
      if (carted) {
        stamps.T3 = t;
        step = 'carted';
      }
    }
    let reachedCheckout = false;
    if (snap.kind === 'checkout' && flow.timestamps.T4 === undefined) {
      stamps.T4 = t;
      if (flow.timestamps.T3 === undefined && stamps.T3 === undefined) stamps.T3 = t;
      step = 'checkout';
      reachedCheckout = true;
    }
    if (snap.kind === 'queue' && flow.step !== 'queued' && flow.cartAttempted) step = 'queued';
    if (Object.keys(stamps).length > 0 || step !== flow.step) {
      const next = await this.d.bridge.flow({ step, timestamps: stamps });
      if (next) flow = next;
      this.ctx = { ...ctx, flow };
    }
    if (reachedCheckout) {
      void this.d.bridge.notify(`checkout:${flow.runId}`, 'チェックアウト画面に到達しました', 'ご自身で内容を確認して、手続きを進めてください。', 'checkout', true);
    }
    if (snap.kind === 'queue' && step === 'queued') this.maybeStartQueueAdds(caps, product, flow);

    // 本物のお店で、ご自身の操作でチェックアウト画面に着いたとき(ツールがカートに入れていない)は、エラーにせず、ここで終わる。
    // ツールは、チェックアウト画面では、何も入力せず、何も押さない。
    if (snap.kind === 'payment' && !flow.cartAttempted && adapter.id !== 'mock-store') {
      this.stop();
      await this.d.bridge.notify(`payment:${flow.runId}`, '支払い画面です。ご自身で決済してください', '内容を確認し、決済はご自身で行ってください。', 'payment', false);
      await this.d.bridge.flow({ step: 'done' }, 'in_stock', {
        product: product.name,
        event: '支払い画面へ(ご自身の操作で到達)',
        state: 'handoff',
      });
      return;
    }

    // 仮の商品(希望外の1個)のまま、チェックアウト・支払いの画面になった: 成功とは扱わず、手動の確認で止める(決済の操作はしない)
    if ((snap.kind === 'checkout' || snap.kind === 'payment') && flow.cartAttempted) {
      const pv = ctx.run.lastSaleAt == null ? null : this.queueState(flow.runId, ctx.run.lastSaleAt)?.provisional;
      if (pv) {
        this.stop();
        const msg = `希望の商品ではなく、仮の商品(希望外の1個: ${pv.label || `種類ID ${pv.id}`})のままチェックアウトの画面になりました。購入の成功ではありません。カートの中身をご自身で確認し、買う・やめるを決めてください`;
        this.progress('停止', msg);
        void this.d.bridge.flow({}, undefined, { product: product.name, event: msg.slice(0, 400), state: 'diag' });
        await this.d.bridge.halt('product_mismatch', msg);
        return;
      }
    }

    const action = decide({
      snapshot: snap,
      flow,
      product,
      caps,
      productKey: adapter.productKey(new URL(product.url)),
      now: t,
      flowTimeoutMs: this.d.flowTimeoutMs ?? DEFAULT_FLOW_TIMEOUT_MS,
      queueTimeoutMs: this.d.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS,
    });

    switch (action.type) {
      case 'wait': {
        const status = action.status ?? statusFor(snap, flow);
        await this.setStatus(status);
        if (action.reason === 'out_of_stock') this.maybeScheduleReload(this.ctx as CtxResponse, snap, caps);
        // 読み込み直後は、ボタンの表示が遅れて、一瞬だけ読み取れないことがある。4秒たっても読めないときだけ、お知らせする。
        if (status === 'needs_check' && this.now() - this.createdAt >= 4000) {
          void this.d.bridge.notify(
            `needs:${flow.runId}`,
            '確認が必要です',
            'ページの在庫表示を読み取れませんでした。商品ページを目で確認してください。',
            'error',
            false,
          );
        }
        if (snap.kind === 'queue' && flow.step === 'queued' && step === 'queued') {
          void this.d.bridge.notify(`queue:${flow.runId}`, '順番待ちの画面です', 'サイトの案内に従ってお待ちください。順番待ちは回避しません。', 'queue', false);
        }
        return;
      }

      case 'confirm': {
        // 在庫を検知 → 価格・数量・商品の一致を decide() が確認済み → 商品確認完了
        const t1 = this.now();
        const stamps2: Timestamps = { T1: t1, T2: t1 };
        if (snap.restockedAt !== undefined) stamps2.T0 = snap.restockedAt;
        if (!(await this.refreshCtx(true))) return;
        const saved = await this.d.bridge.flow(
          { step: 'confirmed', detectedAt: t1, timestamps: stamps2 },
          'in_stock',
          { product: product.name, event: '在庫を検知', state: 'in_stock' },
        );
        if (!saved) return;
        this.ctx = { ...(this.ctx as CtxResponse), flow: saved };
        void this.d.bridge.notify(`stock:${flow.runId}`, '在庫ありを検知しました', `${product.name} の在庫が確認できました。`, 'stock', false);
        this.again = true;
        return;
      }

      case 'addToCart': {
        if (!(await this.refreshCtx(true))) return;
        // 二重処理防止: クリックする「前に」記録する。記録に失敗したらクリックしない。
        const saved = await this.d.bridge.flow({ cartAttempted: true }, 'in_stock', {
          product: product.name,
          event: 'カート追加を実行',
          state: 'in_stock',
        });
        if (!saved || !saved.cartAttempted) return;
        this.ctx = { ...(this.ctx as CtxResponse), flow: saved };
        if (!(await adapter.addToCart(this.d.doc, product.quantity))) {
          this.stop();
          await this.d.bridge.halt('structure_changed', 'カート追加ボタンが見つかりません');
        }
        return;
      }

      case 'gotoCart': {
        const target = adapter.cartUrl(url);
        if (!target) {
          this.stop();
          await this.d.bridge.halt('automation_disabled', 'カートへの自動移動は無効です');
          return;
        }
        this.stop();
        this.go(target, 'カートへ');
        return;
      }

      case 'gotoCheckout': {
        const target = adapter.checkoutUrl(url);
        if (!target) {
          this.stop();
          await this.d.bridge.halt('automation_disabled', 'チェックアウトへの自動移動は無効です');
          return;
        }
        if (flow.step === 'checkout') return; // 二重遷移防止
        if (!(await this.refreshCtx(true))) return;
        await this.d.bridge.flow({ step: 'checkout' });
        this.stop();
        this.go(target, 'チェックアウトへ');
        return;
      }

      case 'notifyManual': {
        await this.setStatus('in_stock');
        void this.d.bridge.notify(
          `manual:${flow.runId}`,
          '在庫ありの表示を検知しました',
          `${product.name}: 開いているページで在庫ありの表示になりました。購入はご自身の操作で行ってください。`,
          'manual',
          false,
        );
        return;
      }

      case 'handoff': {
        this.stop();
        const lastSale = this.ctx?.run.lastSaleAt;
        const rest = lastSale === null || lastSale === undefined ? [] : this.queueRest(product, flow.runId, lastSale);
        if (rest.length > 0)
          void this.d.bridge.flow({}, undefined, { product: product.name, event: `カートに入れていないアイテム: ${this.restText(rest, lastSale === null || lastSale === undefined ? null : this.queueState(flow.runId, lastSale))}(順番待ちにならなかった、またはそろわなかった)`, state: 'diag' });
        await this.d.bridge.notify(`payment:${flow.runId}`, '支払い画面です。ご自身で決済してください', '内容を確認し、決済はご自身で行ってください。', 'payment', false);
        await this.d.bridge.flow({ step: 'done' }, 'in_stock', {
          product: product.name,
          event: '支払い画面へ引き渡し',
          state: 'handoff',
        });
        return;
      }

      case 'stop': {
        this.stop();
        await this.d.bridge.halt(action.code, action.reason);
        return;
      }
    }
  }

  private async setStatus(status: StockStatus): Promise<void> {
    if (this.lastStatus === status || this.ctx?.run.status === status) {
      this.lastStatus = status;
      return;
    }
    this.lastStatus = status;
    await this.d.bridge.flow({}, status);
    if (this.ctx) this.ctx = { ...this.ctx, run: { ...this.ctx.run, status } };
  }
}

/** 順番待ちの間に足すための記録(v1.6.3) */
interface QueueState {
  /** カートに入れたアイテムの番号(1から) */
  rows: number[];
  /** カートに入れた種類IDごとの個数(カートの中身で確かめた数) */
  addedQty: Record<string, number>;
  /** 入れ終わったアイテムの分の、種類IDごとの個数 */
  doneQty?: Record<string, number>;
  /** 1個だけ入れたアイテムの番号 → その種類ID(残りの個数は、順番待ちの間に入れる) */
  partial?: Record<string, number>;
  /** あきらめたアイテムの番号 */
  dropped: number[];
  /** 順番待ちの画面で、探し始めた時刻 */
  startedAt?: number;
  /** お店の制限などで、足すのをやめた */
  halted?: boolean;
  /** 初回商品の範囲「一覧の全商品」: 希望外の仮の商品(ツールが足した1個)。希望品を入れるときに、その1個だけ外す */
  provisional?: { id: number; label: string };
}

function safeSession(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

function statusFor(snap: PageSnapshot, flow: FlowState): StockStatus {
  if (snap.kind === 'product') {
    if (snap.stock === 'out') return 'out_of_stock';
    if (snap.stock === 'ended') return 'ended';
    if (snap.stock === 'in') return 'in_stock';
    return 'needs_check';
  }
  if (flow.cartAttempted) return 'in_stock';
  return 'waiting';
}

export { ERROR_GUIDE };

/**
 * いま開いているページが、設定の一覧ページと同じなら、その「商品の並び」の部分(Shopify の section)の名前を返す。
 * Shopify のテーマは、ページのおもな部分を id="shopify-section-template--<番号>__main" で囲む。
 */
function sectionOf(listing: URL, href: string): { listSection?: string } {
  try {
    const here = new URL(href);
    if (typeof document === 'undefined' || here.origin !== listing.origin || here.pathname !== listing.pathname) return {};
    const el = document.querySelector('[id^="shopify-section-template--"][id$="__main"]');
    const id = el?.id.replace(/^shopify-section-/, '') ?? '';
    return /^[\w-]{1,120}$/.test(id) && el?.querySelector('a[href*="/products/"]') ? { listSection: id } : {};
  } catch {
    return {};
  }
}

/**
 * 登録したURLが商品ページなら、その商品の `/products/<名前>` のURL(?variant= は残す)を返す。商品ページでなければ null。
 * 一覧の中の商品URL(`/collections/<一覧>/products/<名前>`)も、`/products/<名前>` にそろえる(高速モードが読む商品データの場所)。
 */
export function productUrlFor(adapter: SiteAdapter, raw: string): string | null {
  try {
    const u = new URL(raw);
    if (adapter.productKey(u) === null) return null;
    u.pathname = u.pathname.replace(/^\/collections\/[^/]+(?=\/products\/)/i, '');
    const variant = u.searchParams.get('variant');
    u.search = variant && /^\d{1,20}$/.test(variant) ? `?variant=${variant}` : '';
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}
