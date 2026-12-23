import type { SiteAdapter, FastPathPolicy } from '../adapters/types';
import { normText, parseKeywordLines } from '../core/text';
import type { ErrorCode, Product } from '../types';

/**
 * 高速モード(自動購入がオンのときだけ)。
 *
 * 販売開始の直後は、ページを何枚も読み込んでいると、チェックアウトまで着くのに10秒前後かかる。
 * そこで、画面を切り替えずに、裏で次のことだけを、少ない通信で行う:
 *   1. 一覧ページ(または商品ページ)の「データ」を、約0.2秒おきに読み、商品名のキーワードに合う商品を探す
 *   2. 見つかった商品の、種類ごとの在庫(`/products/<名前>.js`)を読み、選びたい種類(優先順)を決める
 *   3. 「カートに追加」(`/cart/add.js`)を1回送り、カートの中身(`/cart.js`)を確かめる
 *   4. チェックアウトへ移動する(以降は、いつもの画面の処理。お客様情報の入力と、支払いの確定は、利用者が行う)
 *
 * 行わないこと: CAPTCHA・アクセス制限・順番待ちを避けること(出たら止まる)、支払いの確定、お客様情報の入力。
 * 回数と時間を絞る(販売開始から windowMs だけ。その後は、いつもの再読み込みに切り替わる)。
 */

export interface FastDeps {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  parseHtml: (html: string) => Document;
  adapter: SiteAdapter;
  /** 続けてよいか(ページを離れた・停止されたら false) */
  shouldContinue: () => boolean;
  /**
   * カート追加を送る直前の、最後の確認(省略すると、常に true)。
   * 実行が止められていないか・商品が無効になっていないか・すでにカートに入れていないかを、最新の状態で確かめる。
   * (いつもの流れの decide() が、毎回確かめていることと、同じ内容)
   */
  canProceed?: () => Promise<boolean>;
  /** カート追加を送る「前」と、「失敗が確定したとき」の記録(二重処理の防止) */
  markAttempt: (attempted: boolean, detail: string) => Promise<void>;
  /** 原因の特定のための記録 */
  log?: (message: string) => void;
  /** 通常の取得で読めた商品データの通知(カタログの価格を、端末の中だけで検証して反映するため。新しい通信はしない) */
  observe?: (o: { title: string; variants: { id: number; name: string; price: number | null }[] }) => void;
  /** 画面に出す進み具合(確認のたびに呼ぶ。止まっているのではないと分かるように) */
  progress?: (p: FastProgress) => void;
  /**
   * true なら、見つけたら、カートに入れずに、チェックアウトを直接開くURLを返す(status: 'direct')。
   * お店の返答が遅いとき、カート追加とカート確認の2回分(12-09 は約5秒)を省ける。
   * サイトが directCheckoutUrl に対応していないときは、これまでどおりカートに入れる。
   */
  directCheckout?: boolean;
  /**
   * 待ち時間のタイマー(実時間)。渡すと、お店の返事が REQUEST_TIMEOUT_MS ないときに打ち切って、すぐ読み直す。
   * (12-10: 最初の確認のあと約9秒、記録が止まった。返事が返ってこない通信で、確認が止まっていた可能性がある)
   */
  timer?: (ms: number) => { promise: Promise<void>; cancel: () => void };
  /** true なら、一覧ページを読むURLに、毎回違う印(_sa=時刻)を付ける(お店の作り置きの古いページを避ける) */
  bustCache?: boolean;
  /**
   * true なら、一覧ページと同時に、一覧のデータ版(`/collections/<名前>/products.json`)も読む。
   * データ版には種類ごとの在庫も入っているので、見つけたら、商品データを読まずに進める。どちらが先に見つけたかを記録する。
   */
  jsonListing?: boolean;
  /**
   * true なら、一覧ページの商品の枠にある「カートに追加」のボタン(種類ID・押せるか)から、在庫を読む(v1.5.2)。
   * 12-12: 一覧ページに商品が出てから約4秒、商品データ(.js)は 404、データ版は古いままで、進めなかった。
   * 種類の指定・価格の上限・指定の種類IDがあるときは使わない(ボタンからは分からないため、これまでどおり商品データで確かめる)。
   */
  listingCard?: boolean;
  /**
   * 一覧ページの「商品の並び」の部分(Shopify の section)の名前。渡すと、一覧ページ全体ではなく、その部分だけを読む(v1.5.3)。
   * 実店舗で、転送量が約60KB → 約15KB(元の大きさは約430KB → 約190KB)。商品の枠とカートのボタンは同じ。
   * 読めない(HTTP エラー)・商品が1件も無いのに全体には有るときは、一覧ページ全体に戻す。
   */
  listSection?: string;
}

/** 商品のURLから、商品の名前(handle)を取り出す(比べるために、デコードして小文字に) */
export function handleOf(href: string | null): string | null {
  if (!href) return null;
  const m = /\/products\/([^/?#]+)/.exec(href);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!).normalize('NFC').toLowerCase();
  } catch {
    return m[1]!.toLowerCase();
  }
}

/**
 * 一覧ページの、商品ごとの「カートに追加」の枠を読む。商品の名前 → { 種類ID, ボタンを押せるか }。
 * 枠は、フォームから上にたどって、商品リンクがちょうど1種類だけ入っている所(別の商品の枠と取り違えない)。
 */
export function listingCards(doc: Document): Map<string, { id: number; enabled: boolean }> {
  const out = new Map<string, { id: number; enabled: boolean }>();
  for (const form of Array.from(doc.querySelectorAll('form[action*="/cart/add"]'))) {
    const id = Number(form.querySelector('input[name="id"]')?.getAttribute('value'));
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    let el: Element | null = form.parentElement;
    let handles: Set<string> | null = null;
    for (let depth = 0; el && depth < 8; depth++, el = el.parentElement) {
      const hs = new Set(
        Array.from(el.querySelectorAll('a[href*="/products/"]'))
          .map((a) => handleOf(a.getAttribute('href')))
          .filter((h): h is string => h !== null),
      );
      if (hs.size > 0) {
        handles = hs;
        break;
      }
    }
    if (!handles || handles.size !== 1) continue;
    const h = [...handles][0]!;
    if (out.has(h)) continue;
    const btn = form.querySelector('button[name="add"], button[type="submit"]');
    const enabled = !!btn && !btn.hasAttribute('disabled') && btn.getAttribute('aria-disabled') !== 'true';
    out.set(h, { id, enabled });
  }
  return out;
}

/** 一覧・商品データの読み込みを打ち切るまでの時間(12-09 の混雑時でも、一覧1.3秒・商品データ1.5秒だった) */
export const REQUEST_TIMEOUT_MS = 3000;
/** 確認が続いていることを、ログに残す間隔 */
const HEARTBEAT_MS = 2000;

class TimedOut extends Error {}

export interface FastProgress {
  /** 確認の回数 */
  polls: number;
  /** 販売開始からの経過(ms) */
  elapsedMs: number;
  /** いまの様子(短い文) */
  text: string;
}

export type FastResult =
  | {
      status: 'added';
      label: string;
      price: number;
      verified: boolean;
      elapsedMs: number;
      polls: number;
      detectedAt: number;
      /** 複数のアイテム: カートに入れたアイテムの番号(1から) */
      rows?: number[];
      /** 複数のアイテム: カートに入れた種類IDごとの個数(カートの中身で確かめた数) */
      addedQty?: Record<string, number>;
      /** 複数のアイテム: 入れ終わったアイテムの分として、カートに入れた種類IDごとの個数 */
      doneQty?: Record<string, number>;
      /** 複数のアイテム: 一部の個数(1個)だけ入れたアイテムの番号 → その種類ID */
      partial?: Record<string, number>;
      /** 仮の商品(希望外の1個)を、カートから外した(ツールが足した1個だけ) */
      provisionalRemoved?: boolean;
    }
  | {
      status: 'direct';
      url: string;
      label: string;
      price: number;
      elapsedMs: number;
      polls: number;
      detectedAt: number;
      /** 複数のアイテム(1つ目を1個だけ開いたとき): 入れ終わったアイテムの番号(1から) */
      rows?: number[];
      /** 複数のアイテム: 入れ終わったアイテムの分の、種類IDごとの個数 */
      doneQty?: Record<string, number>;
      /** 複数のアイテム: 1個だけ入れたアイテムの番号 → その種類ID */
      partial?: Record<string, number>;
      /** 初回商品の範囲「一覧の全商品」: 希望外の仮の商品(1個)でチェックアウトを開いた。希望品ではない */
      provisional?: { id: number; label: string };
    }
  | { status: 'timeout'; polls: number }
  | { status: 'stopped'; code: ErrorCode; reason: string }
  | { status: 'failed'; reason: string; cartTouched: boolean };

interface Variant {
  id: number;
  available: boolean;
  /** 円 */
  price: number | null;
  /** 種類の名前(選択肢をつないだもの。キーワードの一致に使う) */
  text: string;
  /** 記録・表示用の短い名前 */
  name: string;
}

/** 一覧で商品名が一致した商品のうち、商品データを読む上限(同時に読む) */
const MAX_PATHS = 6;
/** 同じ種類が、続けてカートに入らなかった(422)ら、その種類は飛ばす */
const MAX_REJECTS = 3;

class Blocked extends Error {}

/** Shopify の商品データ(`.js`)から、種類の一覧を取り出す */
export function parseVariants(json: unknown): Variant[] | null {
  if (!json || typeof json !== 'object') return null;
  const vs = (json as { variants?: unknown }).variants;
  if (!Array.isArray(vs) || vs.length === 0) return null;
  const out: Variant[] = [];
  for (const v of vs) {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    const id = Number(o['id']);
    if (!Number.isFinite(id)) return null;
    // 価格は、通常は「円 × 100」の整数。文字列(小数)のときは、円としてそのまま扱う
    let price: number | null = null;
    if (typeof o['price'] === 'number' && Number.isFinite(o['price'])) price = (o['price'] as number) / 100;
    else if (typeof o['price'] === 'string' && Number.isFinite(Number(o['price']))) price = Number(o['price']);
    const text = [o['title'], o['public_title'], o['option1'], o['option2'], o['option3']].filter((x) => typeof x === 'string').join(' ');
    const name = typeof o['title'] === 'string' && o['title'] ? (o['title'] as string) : text || String(id);
    out.push({ id, available: o['available'] === true, price, text, name });
  }
  return out;
}

/** いま買える種類を選ぶ。キーワードがあれば、上の行から。無ければ、(指定のものがあればそれ、無ければ)最初の買えるもの */
export function pickVariant(variants: Variant[], optionKeywords: string[], preferId: number | null): Variant | null {
  const kws = optionKeywords.map(normText).filter(Boolean);
  if (kws.length > 0) {
    for (const k of kws) {
      const v = variants.find((x) => x.available && normText(x.text).includes(k));
      if (v) return v;
    }
    return null;
  }
  if (preferId !== null) {
    const v = variants.find((x) => x.id === preferId);
    return v?.available ? v : null;
  }
  return variants.find((x) => x.available) ?? null;
}

/**
 * 原因の特定のための記録。「いつ・どの通信が・何ミリ秒で・どう返ったか」を、販売開始からの経過時間つきで残す。
 * 内容: 一覧に商品が最初に見えた時刻、各通信の HTTP 番号と時間、カート追加の結果、端末の時計のずれの推定。
 * 個人情報・お店の Cookie・カートの中身(商品の種類の名前以外)は、記録しない。
 */
class Trace {
  readonly lat: Record<'list' | 'json' | 'js' | 'add' | 'cart', number[]> = { list: [], json: [], js: [], add: [], cart: [] };
  polls = 0;
  last = 0;
  private sigs = new Map<string, string>();
  private lines = 0;
  private prev: { sec: number; mid: number } | null = null;
  private best: { est: number; win: number } | null = null;
  constructor(
    private d: FastDeps,
    private since: number,
  ) {}
  /** 80行まで。ログを埋め尽くさない */
  note(msg: string): void {
    if (this.lines >= 80) return;
    this.lines++;
    this.d.log?.(`高速 +${this.d.now() - this.since}ms: ${msg}`);
  }
  changed(key: string, sig: string, msg: string): void {
    if (this.sigs.get(key) === sig) return;
    this.sigs.set(key, sig);
    this.note(msg);
  }
  /** 通信の時間と、お店の時刻(Date ヘッダー。1秒単位)の切り替わりから、端末の時計のずれを推定する */
  observe(kind: keyof Trace['lat'], res: Response, a: number, b: number): void {
    this.last = b - a;
    this.lat[kind].push(b - a);
    const h = res.headers?.get?.('date');
    const ms = h ? Date.parse(h) : NaN;
    if (!Number.isFinite(ms)) return;
    const sec = Math.floor(ms / 1000);
    const mid = (a + b) / 2;
    if (this.prev && sec > this.prev.sec) {
      const win = (mid - this.prev.mid) / 2;
      const est = (mid + this.prev.mid) / 2 - sec * 1000;
      if (!this.best || win < this.best.win) this.best = { est, win };
    }
    this.prev = { sec, mid };
  }
  private stat(k: keyof Trace['lat']): string {
    const v = [...this.lat[k]].sort((x, y) => x - y);
    if (v.length === 0) return '-';
    return `${v[0]}/${v[Math.floor(v.length / 2)]}/${v[v.length - 1]}`;
  }
  finish(r: FastResult): void {
    const clock = this.best
      ? `端末の時計のずれ(推定。+は端末が進んでいる): ${Math.round(this.best.est)}ms(±${Math.round(this.best.win)}ms)`
      : '端末の時計のずれ: 推定できず';
    const why = r.status === 'stopped' ? `・${r.reason}` : r.status === 'failed' ? `・${r.reason}` : '';
    this.d.log?.(
      `高速 まとめ(${r.status}${why}): 確認${this.polls}回 / 通信の時間 最小/中央/最大(ms) 一覧${this.stat('list')} データ版${this.stat('json')} 商品データ${this.stat('js')} カート追加${this.stat('add')} カート確認${this.stat('cart')} / ${clock}`,
    );
  }
}

export async function runFast(product: Product, since: number, policy: FastPathPolicy, d: FastDeps): Promise<FastResult> {
  const tr = new Trace(d, since);
  let r: FastResult;
  try {
    r = await runFastCore(product, since, policy, d, tr);
  } catch (e) {
    tr.note(`例外: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
  tr.finish(r);
  return r;
}

async function runFastCore(product: Product, since: number, policy: FastPathPolicy, d: FastDeps, tr: Trace): Promise<FastResult> {
  const keywords = parseKeywordLines(product.titleKeyword ?? '').map(normText).filter(Boolean);
  let base: URL;
  try {
    base = new URL(product.url);
  } catch {
    return { status: 'failed', reason: 'URLを読めません', cartTouched: false };
  }
  const direct = d.adapter.productKey(base) !== null;
  if (!direct && keywords.length === 0) return { status: 'failed', reason: '商品名がありません', cartTouched: false };
  const variantParam = base.searchParams.get('variant');
  // ?variant= は、商品ページのURLのときだけ使う(一覧ページのURLに付いていても、見つけた別の商品には当てはまらない)
  const preferId = direct && variantParam && /^\d{1,20}$/.test(variantParam) ? Number(variantParam) : null;
  const shortName = (p: string): string => {
    const last = p.split('/').pop() ?? '';
    try {
      return decodeURIComponent(last).slice(0, 24);
    } catch {
      return last.slice(0, 24);
    }
  };
  const origin = base.origin;
  const optionKws = (product.optionKeywords ?? []).map(normText).filter(Boolean);
  let polls = 0;
  let errors = 0;
  /** 種類ごとの、カートに入らなかった(422)回数 */
  const rejected = new Map<number, number>();
  /** 画面に出す、いまの様子 */
  let seen = '';
  /** 生存確認の記録用: 直近の一覧の結果と、最後に記録した時刻 */
  let lastList = '';
  let lastJson = '';
  let lastBeat = d.now();
  const progress = (text: string): void => {
    try {
      d.progress?.({ polls, elapsedMs: d.now() - since, text });
    } catch {
      /* 表示の失敗は、動作に影響させない */
    }
  };

  tr.note(
    `設定: ${direct ? '商品ページのデータを確認' : '一覧ページから探す'}・商品名=${keywords.join('|') || '-'}・種類=${optionKws.join('|') || '指定なし'}・数量=${product.quantity}・価格上限=${product.maxPrice ?? 'なし'}${preferId !== null ? `・指定の種類ID=${preferId}` : ''}${variantParam && preferId === null ? '・URLの?variant=は使わない(一覧ページのため)' : ''}`,
  );

  const check = (res: Response): Response => {
    if (res.redirected) {
      try {
        if (/(^|\/)(throttle|checkpoint|challenge)(\/|$)/.test(new URL(res.url).pathname)) throw new Blocked('順番待ち・確認の画面になりました');
      } catch (e) {
        if (e instanceof Blocked) throw e;
      }
    }
    if (res.status === 429 || res.status === 403 || res.status === 430) throw new Blocked(`お店から、アクセスを制限されました(HTTP ${res.status})`);
    return res;
  };
  const get = async (kind: keyof Trace['lat'], url: string, accept: string): Promise<{ res: Response; ms: number }> => {
    const a = d.now();
    const init: RequestInit = { credentials: 'same-origin', cache: 'no-store', headers: { Accept: accept } };
    let raw: Response;
    if (d.timer) {
      // 返事が来ない通信で、確認が止まらないようにする(打ち切って、次の確認で読み直す)
      const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (ac) init.signal = ac.signal;
      const t = d.timer(REQUEST_TIMEOUT_MS);
      try {
        raw = await Promise.race([
          d.fetch(url, init),
          t.promise.then(() => {
            ac?.abort();
            throw new TimedOut(`お店の返事が${REQUEST_TIMEOUT_MS / 1000}秒なかったため、打ち切り(${kind === 'list' ? '一覧' : kind === 'js' ? '商品データ' : kind})`);
          }),
        ]);
      } finally {
        t.cancel();
      }
    } else {
      raw = await d.fetch(url, init);
    }
    const res = check(raw);
    const b = d.now();
    tr.observe(kind, res, a, b);
    return { res, ms: b - a };
  };
  /** お店の返答が、キャッシュ(作り置き)かどうかの手がかり。あるものだけ */
  const cacheInfo = (res: Response): string => {
    const h = (k: string): string | null => res.headers?.get?.(k) ?? null;
    const parts = (
      [
        ['age', h('age')],
        ['cf', h('cf-cache-status')],
        ['x-cache', h('x-cache')],
      ] as const
    )
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}=${String(v).slice(0, 20)}`);
    return parts.length > 0 ? `・キャッシュ(${parts.join(' ')})` : '';
  };
  /** カートに入らなかったときの、お店の説明(売り切れ・数量の上限など) */
  const shopMessage = async (res: Response): Promise<string> => {
    try {
      const t = await res.text();
      try {
        const o = JSON.parse(t) as { description?: unknown; message?: unknown };
        const m = typeof o.description === 'string' && o.description ? o.description : o.message;
        return typeof m === 'string' ? m.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
      } catch {
        return t.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
      }
    } catch {
      return '';
    }
  };

  interface CartView {
    rows: number;
    /** この種類の個数 */
    mine: number;
    others: { id: number; q: number }[];
  }
  /** カートの中身(`/cart.js`)を読む。読めなければ null。アクセス制限は Blocked を投げる */
  const readCart = async (variantId: number): Promise<{ view: CartView | null; status: number; ms: number }> => {
    const { res, ms } = await get('cart', `${origin}/cart.js`, 'application/json');
    if (!res.ok) return { view: null, status: res.status, ms };
    const cart = (await res.json().catch(() => null)) as { items?: unknown } | null;
    if (!cart || !Array.isArray(cart.items)) return { view: null, status: res.status, ms };
    const items = (cart.items as { variant_id?: unknown; quantity?: unknown }[]).map((i) => ({ id: Number(i?.variant_id), q: Number(i?.quantity) || 0 }));
    const mine = items.filter((i) => i.id === variantId).reduce((s, i) => s + i.q, 0);
    return { view: { rows: items.length, mine, others: items.filter((i) => i.id !== variantId) }, status: res.status, ms };
  };
  const describeCart = (c: CartView): string =>
    `${c.rows}行(この商品${c.mine}個${c.others.length > 0 ? `・ほかの商品${c.others.length}行[${c.others.slice(0, 3).map((o) => `${o.id}×${o.q}`).join(',')}]` : ''})`;

  /** 一覧のデータから、キーワードに合う商品のパス(上の行の優先順)を集める */
  /** 一覧ページを読むURL(bustCache のときは、毎回違う印を付ける) */
  /** 並びの部分だけを読むか(読めなかったら、一覧ページ全体に戻す) */
  let section = !direct && d.listSection && /^[\w-]{1,120}$/.test(d.listSection) ? d.listSection : null;
  /** 並びの部分で商品が0件だったとき、全体と比べたか */
  let sectionChecked = false;
  const listUrl = (useSection = section !== null): string => {
    const u = new URL(base.toString());
    if (useSection && section) u.searchParams.set('section_id', section);
    if (d.bustCache) u.searchParams.set('_sa', String(d.now()));
    return u.toString();
  };
  /** 一覧のデータ版のURL。一覧ページ(コレクション)なら、その products.json。トップなどは、お店全体の products.json */
  const jsonUrl = ((): string | null => {
    if (direct) return null;
    const m = /^(\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?collections\/[^/]+)\/?$/i.exec(base.pathname);
    return `${origin}${m ? m[1] : ''}/products.json?limit=250`;
  })();
  /** データ版を使わない(使えなかった)か */
  let jsonOff = !d.jsonListing || jsonUrl === null;
  /** 入口ごとに、商品名に初めて一致した時刻(販売開始から ms) */
  const firstSeen: { page: number | null; json: number | null } = { page: null, json: null };

  /** 一覧のデータ版から、商品名に合う商品と、その種類(在庫つき。無ければ null)を集める */
  const findFromJson = async (): Promise<{ path: string; variants: Variant[] | null; ms: number }[]> => {
    const url = d.bustCache ? `${jsonUrl}&_sa=${d.now()}` : (jsonUrl as string);
    const { res, ms } = await get('json', url, 'application/json');
    if (!res.ok) {
      if (res.status === 404) {
        jsonOff = true;
        tr.note(`一覧(データ版)は使えません(HTTP 404)。一覧ページだけで探します`);
      } else tr.changed('json', `ng${res.status}`, `一覧(データ版) HTTP ${res.status}・${ms}ms`);
      return [];
    }
    const body = (await res.json().catch(() => null)) as { products?: unknown } | null;
    if (!body || !Array.isArray(body.products)) {
      jsonOff = true;
      tr.note('一覧(データ版)の形式が想定と違うため、使いません。一覧ページだけで探します');
      return [];
    }
    const products = body.products as Record<string, unknown>[];
    lastJson = `データ版 商品${products.length}件・${ms}ms`;
    const out: { path: string; variants: Variant[] | null; ms: number }[] = [];
    for (const k of keywords) {
      for (const p of products) {
        const title = typeof p?.['title'] === 'string' ? (p['title'] as string) : '';
        const handle = typeof p?.['handle'] === 'string' ? (p['handle'] as string) : '';
        if (!handle || !normText(title).includes(k)) continue;
        let path: string;
        try {
          path = new URL(`/products/${handle}`, origin).pathname;
        } catch {
          continue;
        }
        if (out.some((o) => o.path === path)) continue;
        // 在庫(available)が種類ごとに入っているときだけ、そのまま使う。無ければ、商品データ(.js)を読む
        const vs = (p as { variants?: unknown }).variants;
        const hasAvail = Array.isArray(vs) && vs.length > 0 && vs.every((v) => typeof (v as { available?: unknown })?.available === 'boolean');
        out.push({ path, variants: hasAvail ? parseVariants(p) : null, ms });
      }
    }
    tr.changed('json', `ok|${products.length}|${out.length}`, `一覧(データ版) HTTP ${res.status}・${ms}ms・商品${products.length}件・商品名に一致${out.length}件${out.length > 0 ? `(${out.map((o) => shortName(o.path)).join(', ').slice(0, 80)})` : ''}`);
    return out;
  };

  /** 一覧ページの枠のボタンから在庫を読んでよいか(種類・価格・種類IDの指定があるときは、ボタンからは分からないので使わない) */
  const cardOk = d.listingCard === true && !direct && (product.optionKeywords ?? []).length === 0 && product.maxPrice === null && preferId === null;
  /** 一覧ページを読み、商品名に合う商品のパスと、商品ごとのカートのボタン(商品の名前 → 種類ID・押せるか)を返す */
  const findPaths = async (): Promise<{ paths: string[]; cards: Map<string, { id: number; enabled: boolean }> }> => {
    let cards = new Map<string, { id: number; enabled: boolean }>();
    const usedSection = section !== null;
    const { res, ms } = await get('list', listUrl(usedSection), 'text/html');
    if (!res.ok && usedSection && section !== null && !(res.status === 429 || res.status === 403)) {
      section = null;
      tr.note(`一覧の並びの部分を読めません(HTTP ${res.status})。一覧ページ全体を読みます`);
      return findPaths();
    }
    if (!res.ok) {
      seen = `一覧を読めません(HTTP ${res.status})`;
      tr.changed('list', `ng${res.status}`, `一覧 HTTP ${res.status}・${ms}ms`);
      throw new Error(`一覧 HTTP ${res.status}`);
    }
    const doc = d.parseHtml(await res.text());
    const snap = d.adapter.parse(doc, base);
    if (cardOk) {
      try {
        cards = listingCards(doc);
      } catch {
        cards = new Map();
      }
    }
    lastList = `一覧 商品リンク${(snap.links ?? []).length}件・${ms}ms`;
    const links = snap.links ?? [];
    if (usedSection && links.length === 0 && !sectionChecked) {
      // 並びの部分に商品が1件も無い: 部分の名前が違う(お店のデザインの変更など)おそれ。全体を1回読んで比べる
      sectionChecked = true;
      const full = await get('list', listUrl(false), 'text/html');
      if (full.res.ok) {
        const fdoc = d.parseHtml(await full.res.text());
        const fsnap = d.adapter.parse(fdoc, base);
        if ((fsnap.links ?? []).length > 0) {
          section = null;
          tr.note(`一覧の並びの部分に商品が無く、全体には${(fsnap.links ?? []).length}件あるため、一覧ページ全体を読みます`);
          return findPaths();
        }
      }
    }
    const paths: string[] = [];
    for (const k of keywords) {
      for (const l of links) {
        if (!normText(l.text).includes(k)) continue;
        let p: string;
        try {
          p = new URL(l.href).pathname;
        } catch {
          continue;
        }
        if (!paths.includes(p)) paths.push(p);
      }
    }
    seen = paths.length === 0 ? `商品はまだ一覧に出ていません(一覧の商品${links.length}件)` : `商品名に一致${paths.length}件。在庫を確認中`;
    tr.changed(
      'list',
      `ok|${links.length}|${paths.length}`,
      `一覧${usedSection ? '(並びの部分)' : ''} HTTP ${res.status}・${ms}ms・商品リンク${links.length}件・商品名に一致${paths.length}件${paths.length > 0 ? `(${paths.map(shortName).join(', ').slice(0, 80)})` : ''}${paths.length > MAX_PATHS ? `・上から${MAX_PATHS}件だけ確認` : ''}${cacheInfo(res)}`,
    );
    return { paths, cards };
  };

  /**
   * カートに追加して、カートの中身で結果を確かめる。
   * 戻り値 'retry' は「入らなかったと確かめられたので、記録を戻して、続ける」。
   */
  const tryAdd = async (v: Variant, detectedAt: number, qty: number): Promise<FastResult | 'retry'> => {
    // 送る前に、最新の状態を確かめて、記録する(二重処理の防止)
    if (d.canProceed && !(await d.canProceed())) return { status: 'failed', reason: '実行が止められた(または商品が無効)ため、カートに入れませんでした', cartTouched: false };
    progress(`見つけました。カートに入れています(${v.name.slice(0, 20)}・${qty}個)`);
    await d.markAttempt(true, `高速: カート追加を送る(${v.name.slice(0, 40)}・${qty}個)`);
    let add: Response | null = null;
    let netError = '';
    try {
      const a0 = d.now();
      add = check(
        await d.fetch(`${origin}/cart/add.js`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ id: v.id, quantity: qty }),
        }),
      );
      tr.observe('add', add, a0, d.now());
    } catch (e) {
      if (e instanceof Blocked) {
        tr.note(`カート追加: ${e.message}`);
        return { status: 'stopped', code: 'access_restricted', reason: e.message };
      }
      netError = e instanceof Error ? e.message : String(e);
    }
    const why = add && !add.ok ? await shopMessage(add) : '';
    tr.note(add ? `カート追加 HTTP ${add.status}・${tr.last}ms${why ? `・お店の説明: ${why}` : ''}` : `カート追加の通信が失敗: ${netError}`);
    const addedAt = d.now();
    const what = add ? `HTTP ${add.status}${why ? `・${why}` : ''}` : `通信の失敗: ${netError}`;

    // --- カートの中身を確認(成功のときも、失敗のときも。失敗と返っても、入っていることがある) ---
    let cart: CartView | null = null;
    try {
      const c = await readCart(v.id);
      cart = c.view;
      if (!cart) tr.note(`カート確認 HTTP ${c.status}・${c.ms}ms・中身を読めません`);
      else {
        const verdict = cart.mine === 0 ? 'この商品は入っていない' : cart.others.length > 0 || cart.mine > qty ? '想定外' : '想定どおり';
        tr.note(`カート確認 HTTP ${c.status}・${c.ms}ms・${describeCart(cart)}・${verdict}`);
      }
    } catch (e) {
      if (e instanceof Blocked) return { status: 'stopped', code: 'access_restricted', reason: e.message };
      tr.note(`カート確認の通信が失敗: ${e instanceof Error ? e.message : String(e)}`);
    }

    if (cart && cart.mine > 0) {
      if (cart.others.length > 0 || cart.mine > qty) {
        return { status: 'stopped', code: 'product_mismatch', reason: `カートに、想定外の商品や数量が入っています(${describeCart(cart)})。カートを見て、ご自身で確認してください` };
      }
      if (cart.mine < qty) tr.note(`カートの数量は${cart.mine}個(希望は${qty}個)。このままチェックアウトへ進みます`);
      return { status: 'added', label: v.name, price: v.price ?? 0, verified: true, elapsedMs: addedAt - since, polls, detectedAt };
    }
    if (cart) {
      // カートに入っていないと、確かめられた
      if (add?.ok) {
        // 成功と返ったのに、見当たらない(裏の通信のカートと、ページのカートが別になっている可能性)。
        // 記録を戻して、いつもの処理(ページのボタンを押す)に任せる
        await d.markAttempt(false, '高速: カート追加は成功と返りましたが、カートに見当たりません。いつもの処理に切り替えます');
        return { status: 'failed', reason: 'カート追加は成功と返りましたが、カートに見当たりません', cartTouched: false };
      }
      if (add?.status === 422) rejected.set(v.id, (rejected.get(v.id) ?? 0) + 1);
      await d.markAttempt(false, `高速: カートに入りませんでした(${what})。続けます`);
      if ((rejected.get(v.id) ?? 0) >= MAX_REJECTS) tr.note(`この種類(${v.name.slice(0, 20)})は、${MAX_REJECTS}回続けてカートに入らなかったため、以後は飛ばします`);
      return 'retry';
    }
    // カートの中身を読めなかった
    if (add?.ok) return { status: 'added', label: v.name, price: v.price ?? 0, verified: false, elapsedMs: addedAt - since, polls, detectedAt };
    if (add?.status === 422) {
      // 422 は「入らなかった」という返事。記録を戻して、続ける
      rejected.set(v.id, (rejected.get(v.id) ?? 0) + 1);
      await d.markAttempt(false, `高速: カートに入りませんでした(${what})。続けます`);
      return 'retry';
    }
    // 送れたかどうか分からない。カートに入っているかもしれないので、いつものカート画面で確認する
    return { status: 'failed', reason: `カート追加の結果が分かりません(${what})`, cartTouched: true };
  };

  interface Candidate {
    path: string;
    variants: Variant[];
    ms: number;
    status: number;
    src: string;
    /** 商品データに出ている、1会計あたりの購入上限(アダプターが読めたときだけ) */
    limit?: number;
  }
  /** 種類が選べるか(422 で飛ばした種類は除く) */
  const pickFrom = (variants: Variant[]): Variant | null => pickVariant(variants.filter((a) => (rejected.get(a.id) ?? 0) < MAX_REJECTS), product.optionKeywords ?? [], preferId);

  /**
   * 候補を上から順に確かめて、買えるものがあれば進む。進んだ(または止まった)ら結果を、何もしなかったら null を返す。
   * 記録の順番(v1.5.0): 見つけた瞬間は、最新状態の確認と「進めた」記録を先に保存し、説明のログはそのあとに残す
   * (ログと状態は同じ順番待ちに並ぶため、ログを先に出すと、そのぶん移動が遅れる)。
   */
  const decideFrom = async (datas: Candidate[], later: string[]): Promise<FastResult | null> => {
    const flush = (): void => {
      for (const m of later.splice(0)) tr.note(m);
    };
    for (const x of datas) {
      const v = pickFrom(x.variants);
      const usableCount = x.variants.filter((a) => (rejected.get(a.id) ?? 0) < MAX_REJECTS).length;
      const avail = x.variants.filter((a) => a.available).length;
      // 選べなかったときは、種類の名前と在庫(○買える ×買えない)を残す(なぜ選べなかったかが分かるように)
      const list = v ? '' : `・種類: ${x.variants.slice(0, 6).map((a) => `${a.available ? '○' : '×'}${a.name.slice(0, 12)}`).join(' ')}`;
      const line = (): void =>
        tr.changed(
          `js:${x.path}`,
          `${x.variants.length}|${avail}|${v?.id ?? ''}|${usableCount}`,
          `${x.src === 'データ版' ? '在庫(データ版)' : x.src === '一覧のボタン' ? '在庫(一覧の枠のボタン)' : '商品データ'} HTTP ${x.status}・${x.ms}ms・種類${x.variants.length}件(買える${avail}件)・${v ? `選ぶ種類: ${v.name.slice(0, 30)}` : '選びたい種類は、いま買えません'}${list}(${shortName(x.path)})`,
        );
      if (!v) {
        line();
        seen = `商品は見つかりましたが、選びたい種類が、いまは買えません(買える種類${avail}件)`;
        continue;
      }
      const detectedAt = d.now();
      // お店の購入上限を超える数量では注文しない(上限まで減らす。アダプターが上限を読めるときだけ)
      const qty = x.limit !== undefined && product.quantity > x.limit ? x.limit : product.quantity;
      if (qty !== product.quantity) later.push(`希望数量${product.quantity}個は、お店の購入上限(1会計${x.limit}個)を超えるため、${qty}個にします`);
      if (product.maxPrice !== null) {
        if (v.price === null) {
          flush();
          line();
          return { status: 'failed', reason: '価格を読み取れません', cartTouched: false };
        }
        if (v.price > product.maxPrice) {
          flush();
          line();
          return { status: 'stopped', code: 'price_exceeded', reason: `価格(${v.price}円)が、上限(${product.maxPrice}円)を超えています` };
        }
      }
      const directUrl = d.directCheckout ? (d.adapter.directCheckoutUrl?.(base, v.id, qty) ?? null) : null;
      if (directUrl) {
        // カートに入れずに、チェックアウトを直接開く(移動は呼び出し側)。送る前に、最新の状態を確かめて、記録する(二重処理の防止)
        if (d.canProceed && !(await d.canProceed())) {
          flush();
          line();
          return { status: 'failed', reason: '実行が止められた(または商品が無効)ため、進みませんでした', cartTouched: false };
        }
        progress(`見つけました。チェックアウトを直接開きます(${v.name.slice(0, 20)}・${qty}個)`);
        await d.markAttempt(true, `高速: チェックアウトを直接開く(${v.name.slice(0, 40)}・${qty}個)`);
        flush();
        line();
        tr.note(`チェックアウトを直接開く: 種類ID ${v.id}・${qty}個(カートのリンク)`);
        return { status: 'direct', url: directUrl, label: v.name, price: v.price ?? 0, elapsedMs: d.now() - since, polls, detectedAt };
      }
      flush();
      line();
      const r = await tryAdd(v, detectedAt, qty);
      if (r === 'retry') {
        seen = 'カートに入りませんでした(売り切れ・数量の上限など)。続けて確認しています';
        continue;
      }
      return r;
    }
    flush();
    return null;
  };

  /** 結果(進んだ・止まった・時間切れ)。決まったら、重なっている確認は、何もせずに終わる */
  let final: FastResult | null = null;
  let decideChain: Promise<unknown> = Promise.resolve();
  /** 結果が決まったら、待っている所を起こす */
  let wake: () => void = () => undefined;
  const woke = new Promise<void>((r) => {
    wake = r;
  });
  /** 決める処理(記録・移動の準備)は、同時に1つだけ。重なった確認が、二重に進まないように */
  const decideSerial = (datas: Candidate[], later: string[]): Promise<FastResult | null> => {
    const run = decideChain.then(async () => {
      if (final) return null;
      const r = await decideFrom(datas, later);
      // 決まったら、その場で結果にする(次に順番が来た確認が、同じ商品で二重に進まないように)
      if (r && !final) {
        final = r;
        wake();
      }
      return r;
    });
    decideChain = run.catch(() => undefined);
    return run;
  };
  /** 確認を1回。結果が決まれば返す。決まらなければ null */
  const pollOnce = async (): Promise<FastResult | null> => {
    let myCards = new Map<string, { id: number; enabled: boolean }>();
    try {
      // 一覧ページと、一覧のデータ版を、同時に読む(どちらかが読めれば続ける)
      const useJson = !jsonOff;
      const pageP: Promise<string[]> = direct ? Promise.resolve([base.pathname]) : findPaths().then((x) => {
        myCards = x.cards;
        return x.paths;
      });
      const jsonP = useJson ? findFromJson() : Promise.resolve([] as { path: string; variants: Variant[] | null; ms: number }[]);
      // 片方を待たずに進む場合に、もう片方の失敗が「処理されない例外」にならないように
      pageP.catch(() => undefined);
      jsonP.catch(() => undefined);
      const later: string[] = [];
      const triedEarly = new Set<string>();

      // データ版が先に返り、在庫つきで選べる商品があれば、一覧ページの返事を待たずに進む(v1.5.0。通信の数は変わらない)
      if (useJson && !direct) {
        const first = await Promise.race([jsonP.then(() => 'json' as const, () => 'json' as const), pageP.then(() => 'page' as const, () => 'page' as const)]);
        if (first === 'json') {
          const hits = await jsonP.catch(() => null); // 失敗(アクセス制限を含む)は、下の待ち合わせで扱う
          const early = (hits ?? []).filter((h) => h.variants !== null && pickFrom(h.variants) !== null);
          if (early.length > 0) {
            const elapsed = d.now() - since;
            if (firstSeen.json === null) {
              firstSeen.json = elapsed;
              later.push(`見つけた入口: 一覧(データ版)で商品名に一致(販売開始から${elapsed}ms)・一覧ページの返事を待たずに進む`);
            }
            for (const h of early) triedEarly.add(h.path);
            const r = await decideSerial(
              early.map((h) => ({ path: h.path, variants: h.variants as Variant[], ms: h.ms, status: 200, src: 'データ版' })),
              later,
            );
            if (r) return r;
          }
        }
      }

      const [pageR, jsonR] = await Promise.allSettled([pageP, jsonP]);
      if (final) return null;
      for (const r of [pageR, jsonR]) if (r.status === 'rejected' && r.reason instanceof Blocked) throw r.reason;
      if (pageR.status === 'rejected' && (!useJson || jsonR.status === 'rejected')) throw pageR.reason;
      if (pageR.status === 'rejected') d.log?.(`高速: 一覧ページの読み込みに失敗(データ版で続けます): ${pageR.reason instanceof Error ? pageR.reason.message : String(pageR.reason)}`);
      if (jsonR.status === 'rejected') d.log?.(`高速: 一覧(データ版)の読み込みに失敗: ${jsonR.reason instanceof Error ? jsonR.reason.message : String(jsonR.reason)}`);
      const pagePaths = pageR.status === 'fulfilled' ? pageR.value : [];
      const jsonHits = jsonR.status === 'fulfilled' ? jsonR.value : [];
      // どちらの入口が、何秒で見つけたかを残す(どちらが早いかを比べるため)。見つけた瞬間の移動を遅らせないよう、あとで残す
      const elapsed = d.now() - since;
      if (!direct && pagePaths.length > 0 && firstSeen.page === null) {
        firstSeen.page = elapsed;
        later.push(`見つけた入口: 一覧ページで商品名に一致(販売開始から${elapsed}ms)・データ版は${jsonHits.length > 0 ? '同時に一致' : useJson ? 'まだ' : '使っていない'}`);
      }
      if (jsonHits.length > 0 && firstSeen.json === null) {
        firstSeen.json = elapsed;
        later.push(`見つけた入口: 一覧(データ版)で商品名に一致(販売開始から${elapsed}ms)・一覧ページは${pagePaths.length > 0 ? '同時に一致' : 'まだ'}`);
      }
      if (jsonHits.length > 0 && pagePaths.length === 0) seen = `データ版で商品名に一致${jsonHits.length}件。在庫を確認中`;
      // データ版で在庫まで分かったものは、そのまま使う。それ以外は、商品データ(.js)を読む。先に試した候補は、同じ確認で二重に試さない
      const ready: Candidate[] = jsonHits
        .filter((h) => h.variants !== null && !triedEarly.has(h.path))
        .map((h) => ({ path: h.path, variants: h.variants as Variant[], ms: h.ms, status: 200, src: 'データ版' }));
      // 一覧ページの枠の「カートに追加」が押せる商品は、商品データを読まずに、そのボタンの種類で進む(v1.5.2)
      if (cardOk) {
        for (const p of pagePaths) {
          if (ready.some((r) => r.path === p) || triedEarly.has(p)) continue;
          const c = myCards.get(handleOf(p) ?? '');
          if (!c) continue;
          tr.changed(`card:${p}`, `${c.id}|${c.enabled}`, `一覧の枠のボタン: ${c.enabled ? '押せる' : '押せない(売り切れ)'}・種類ID [number](${shortName(p)})`);
          if (c.enabled) ready.push({ path: p, variants: [{ id: c.id, available: true, price: null, text: '', name: '一覧のボタンの種類' }], ms: 0, status: 200, src: '一覧のボタン' });
        }
      }
      const paths = [...jsonHits.filter((h) => h.variants === null).map((h) => h.path), ...pagePaths].filter(
        (p, i, a) => a.indexOf(p) === i && !ready.some((r) => r.path === p) && !triedEarly.has(p),
      );
      // 一致した商品が複数あるときは、商品データを同時に読む(1件ずつ読むと、そのぶん遅れる)
      const fetched = await Promise.all(
        paths.slice(0, MAX_PATHS).map(async (path): Promise<Candidate | null> => {
          // 作り置きの古い返事(出る前の 404 など)を避けるため、一覧と同じく毎回違う印を付ける(v1.5.2。通信の数は同じ)
          const { res, ms } = await get('js', `${origin}${path}.js${d.bustCache ? `?_sa=${d.now()}` : ''}`, 'application/json');
          if (!res.ok) {
            if (direct) seen = res.status === 404 ? '商品ページはまだ公開されていません' : `商品データを読めません(HTTP ${res.status})`;
            tr.changed(`js:${path}`, `ng${res.status}`, `商品データ HTTP ${res.status}・${ms}ms(${shortName(path)})${cacheInfo(res)}`);
            return null;
          }
          const json: unknown = await res.json().catch(() => null);
          const variants = parseVariants(json);
          if (!variants) {
            tr.changed(`js:${path}`, 'bad', `商品データ HTTP ${res.status}・形式が想定と違います(${shortName(path)})`);
            return null;
          }
          let limit: number | null = null;
          try {
            limit = d.adapter.maxPerOrderFromData?.(json) ?? null;
          } catch {
            limit = null;
          }
          return { path, variants, ms, status: res.status, src: '商品データ', ...(limit !== null ? { limit } : {}) };
        }),
      );
      const r = await decideSerial([...ready, ...fetched.filter((x): x is Candidate => x !== null)], later);
      if (r) return r;
      if (final) return null;
      errors = 0;
      if (direct && fetched[0] && !seen.startsWith('商品は見つかり')) seen = '商品データを確認中';
      progress(seen || '確認しています');
    } catch (e) {
      if (final) return null;
      if (e instanceof Blocked) return { status: 'stopped', code: 'access_restricted', reason: e.message };
      errors++;
      d.log?.(`高速: 通信の失敗(${errors}回目): ${e instanceof Error ? e.message : String(e)}`);
      progress(e instanceof TimedOut ? `お店の返事が遅いため、読み直します(続けて${errors}回目)` : `通信に失敗しました(続けて${errors}回目)。もう一度確認します`);
      if (errors >= 5) return { status: 'failed', reason: '通信が続けて失敗しました', cartTouched: false };
    }
    return null;
  };

  // 販売開始から startDelayMs たつまでは、お店に何も読みに行かない(v1.6.0)
  const startAt = since + Math.max(0, policy.startDelayMs ?? 0);
  if (d.now() < startAt) {
    tr.note(`確認は販売開始から${Math.round((startAt - since) / 1000)}秒後(${startAt - d.now()}ms後)に始めます`);
    progress(`販売開始から${Math.round((startAt - since) / 1000)}秒後に確認を始めます`);
    while (d.now() < startAt && d.shouldContinue()) await d.sleep(Math.min(startAt - d.now(), 500));
  }
  const maxInFlight = Math.max(1, policy.maxInFlight ?? 1);
  const inflight = new Set<Promise<void>>();
  /** 終わるとき: 進めている途中の決定があれば、それを待ってから返す(時間切れと、進めた記録が食い違わないように) */
  const finish = async (r: FastResult): Promise<FastResult> => {
    if (!final) final = r;
    await decideChain;
    return final;
  };
  while (d.shouldContinue()) {
    if (final) return final;
    const t0 = d.now();
    if (t0 - since > policy.windowMs) return finish({ status: 'timeout', polls });
    if (inflight.size >= maxInFlight) {
      await Promise.race([...inflight, woke]);
      continue;
    }
    polls++;
    tr.polls = polls;
    if (polls === 1) tr.note(`確認の1回目を開始${maxInFlight > 1 ? `(${policy.intervalMs}msごと・前の返事を待たない・同時に${maxInFlight}本まで)` : ''}`);
    const job: Promise<void> = pollOnce()
      .then((r) => {
        if (r && !final) {
          final = r;
          wake();
        }
      })
      .finally(() => inflight.delete(job));
    inflight.add(job);
    if (maxInFlight === 1) await job;
    if (final) return final;
    // 生存確認: 結果が変わらなくても、約2秒ごとに「確認が続いている」ことを残す(止まっていたのか、同じ結果だったのかを見分ける)
    if (d.now() - lastBeat >= HEARTBEAT_MS) {
      lastBeat = d.now();
      tr.note(`確認${polls}回目まで続いています・直近: ${lastList || '-'}${lastJson ? `・${lastJson}` : ''}・${seen || '-'}`);
    }
    const wait = policy.intervalMs - (d.now() - t0);
    if (wait > 0) await Promise.race([d.sleep(wait), woke]);
  }
  return finish({ status: 'failed', reason: '中断されました', cartTouched: false });
}
