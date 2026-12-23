import type { FastPathPolicy } from '../adapters/types';
import { normText, parseKeywordLines } from '../core/text';
import type { Product, ProductItem } from '../types';
import { listingCards, parseVariants, REQUEST_TIMEOUT_MS, type FastDeps, type FastResult } from './fastpath';

/**
 * 高速モード(複数のアイテム。2026-12-12)。アイテムが2つ以上のときだけ使う(1つなら fastpath.ts の runFast。動きは変えない)。
 *
 * 確認のたびに:
 *   1. 商品ページのURLがあるアイテムは、その商品データ(`/products/<名前>.js`)を読む
 *   2. URLが無いアイテムは、一覧ページ(登録したお店のURL)を読み、商品名に合う商品を探して、その商品データを読む
 *      (一覧ページを読まないお店(productOnly)では、URLが無いアイテムは探さない)
 *   3. アイテムごとに、いま買える種類を選ぶ(詳細は、種類の名前 → 商品名に含まれる言葉、の順で探す)
 *   4. 1つでも買えれば、その時点で買えるものを全部、1つのチェックアウトにまとめて開く(カートのリンク `/cart/<ID>:<数>,<ID>:<数>`)
 *      買えないアイテムは入れない(待たない)。
 *
 * お店への通信の量: 1回の確認で読むもの(一覧ページ+商品ページのURLがあるアイテムの数)に合わせて、確認の間隔を広げる
 * (所有者の指示「全体で1秒に約2回まで」。ちいかわマーケットで3アイテムなら、約1.5秒おき)。
 * 購入上限(商品データの「1個/1会計」など)を超える数量は、上限まで減らす。同じ商品の合計で数える。
 * 行わないこと: CAPTCHA・アクセス制限・順番待ちを避けること(出たら止まる)、支払いの確定、お客様情報の入力。
 *
 * 見つけたあとの進み方(v1.6.3。ItemsMode):
 *   - link: 上の 4 のとおり、カートのリンクでチェックアウトを直接開く(これまでどおり)
 *   - cart: 登録の順で最初に買えるアイテムを「1個だけ」、カートのリンク(`/cart/<ID>:1`)でチェックアウトを直接開く(Mellojoy の複数のアイテム。
 *     所有者の指示 12-17「1つ目の商品を1個で、すぐチェックアウト」「1つ目はカートのリンクで」)。そのアイテムの残りの個数と、ほかのアイテムは、順番待ちの間に入れる
 *   - queue: チェックアウトの順番待ち(待機列)の画面で、まだ入れていないアイテムを探し、出たらカートに足す(探す間は、画面は切り替えない)。
 *     足せたら結果を返し、呼び出し側がチェックアウトを開き直す(所有者が手作業で確認した手順 12-17:「1個をすぐチェックアウト →
 *     列に並んだら商品を選んでカートに追加 → カートからチェックアウト」。開き直しても、順番待ちの時間は変わらなかった)。順番は飛ばさない
 *   カートの個数は「足す」ではなく「この数にする」で送る(同じ内容を送り直しても、増えない)。
 */

/** 複数のアイテムで、見つけたあとの進み方(上の説明) */
export type ItemsMode = 'link' | 'cart' | 'queue';

export interface ItemsOpts {
  mode?: ItemsMode;
  /** もうカートに入れた(または、あきらめた)アイテムの番号(1から) */
  skipRows?: number[];
  /** もうカートに入れた種類IDごとの個数 */
  addedQty?: Record<string, number>;
  /** 入れ終わったアイテムの分として、カートに入れた種類IDごとの個数(足すときは、これに足した数にする) */
  doneQty?: Record<string, number>;
  /** 一部の個数(1個)だけ入れたアイテムの番号 → その種類ID(残りも、同じ種類で入れる) */
  partial?: Record<string, number>;
  /** queue: カートに足せた・あきらめたとき(記録を残すため) */
  onAdded?: (rows: number[], addedQty: Record<string, number>, dropped: number[], doneQty: Record<string, number>) => void | Promise<void>;
  /**
   * 初回商品の範囲「一覧の全商品」(mode が cart のときだけ有効)。希望品が1つも買えないときに限り、通常取得する一覧で購入可と確認できた
   * 最初の1種類を、1個だけ、通常のチェックアウトへ進める(仮の商品)。希望品が同時に買えるときは、希望品が先(従来の動き)
   */
  anyFirst?: boolean;
  /** queue: 仮の商品(ツールが足した希望外の1個)の種類ID。希望品を入れるとき、その1個だけをカートから外す */
  provisional?: { id: number };
  /** queue: 仮の商品を外せたとき(記録を直すため) */
  onProvisionalRemoved?: () => void | Promise<void>;
}

/** 初回商品の範囲「一覧の全商品」で、価格上限があるとき、価格を確かめるために商品データを読む回数の上限(1回の実行あたり。全品は読まない) */
const MAX_ANY_PRICE_READS = 3;

/** 順番待ちの間に足すとき、同じアイテムが続けて入らなかったら、あきらめる回数 */
const MAX_QUEUE_REJECTS = 3;

class Blocked extends Error {}
class TimedOut extends Error {}

interface Variant {
  id: number;
  available: boolean;
  price: number | null;
  text: string;
  name: string;
}

interface Row {
  no: number;
  kws: string[];
  details: string[];
  quantity: number;
  /** 商品ページのURLがあるとき、その商品のパス(`/products/<名前>`) */
  path: string | null;
  /** URLの ?variant=、またはカタログで選んだ種類のID(この種類だけを買う) */
  variantId: number | null;
  /** カタログで選んだ種類か(一覧の枠のボタンの種類IDと照らし合わせて探す) */
  catalog: boolean;
  /** 予備のとき、代わりになる本命の番号(本命は null)。本命が「明確に売り切れ」のときだけ使う */
  backupOf: number | null;
}

interface Cand {
  path: string;
  title: string;
  variants: Variant[];
  limit: number | null;
}

interface Pick {
  row: Row;
  cand: Cand;
  v: Variant;
  qty: number;
}

interface Line {
  id: number;
  qty: number;
  name: string;
}

/**
 * 「アイテムの一覧」で買う商品か。アイテムが2つ以上、またはカタログで種類を選んだ商品(1つでも)。
 * カタログの商品は、1つでも複数でも同じ処理(この runFastItems)で買う(1つ目を特別扱いしない。v1.6.0)。
 */
export function itemsOf(product: Product): ProductItem[] | null {
  if ((product.items?.length ?? 0) >= 2) return product.items as ProductItem[];
  if (product.variantId)
    return [{ keyword: product.titleKeyword ?? '', detail: product.optionKeywords ?? [], quantity: product.quantity, variantId: product.variantId }];
  // 「一覧の全商品」(希望品は、これまでどおり商品名で探す。希望品が無いときだけ、一覧の最初に買える1種類)
  if (product.firstScope === 'all' && (product.titleKeyword ?? '').trim())
    return [{ keyword: product.titleKeyword ?? '', detail: product.optionKeywords ?? [], quantity: product.quantity }];
  return null;
}

/** 1回の確認で読むもの(一覧ページ・商品データ)の数に合わせた、確認の間隔 */
export function itemsInterval(policy: FastPathPolicy, perPoll: number): number {
  return policy.intervalMs * Math.max(1, perPoll);
}

const MAX_PATHS = 6;

function handleOf(path: string): string | null {
  const m = /\/products\/([^/?#]+)/.exec(path);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!).normalize('NFC').toLowerCase();
  } catch {
    return m[1]!.toLowerCase();
  }
}

/** アイテムの詳細・指定の種類に合う、いま買える種類を選ぶ */
export function pickForRow(cand: Cand, row: Pick['row']): Variant | null {
  const avail = cand.variants.filter((v) => v.available);
  if (avail.length === 0) return null;
  const preferred = (): Variant | null => (row.variantId !== null ? (avail.find((v) => v.id === row.variantId) ?? null) : (avail[0] ?? null));
  if (row.details.length === 0) return preferred();
  const title = normText(cand.title);
  for (const d of row.details) {
    const v = avail.find((x) => normText(x.text).includes(d));
    if (v) return v;
    // 種類に無ければ、商品名に含まれるか(キャラクターごとに別の商品になっているお店)
    if (title.includes(d)) return preferred();
  }
  return null;
}

export async function runFastItems(product: Product, since: number, policy: FastPathPolicy, d: FastDeps, phase = '高速', opts: ItemsOpts = {}): Promise<FastResult> {
  const log = (m: string): void => d.log?.(`${phase}(複数) +${d.now() - since}ms: ${m}`);
  let base: URL;
  try {
    base = new URL(product.url);
  } catch {
    return { status: 'failed', reason: 'URLを読めません', cartTouched: false };
  }
  const origin = base.origin;
  const items: ProductItem[] = itemsOf(product) ?? [];
  const rows: Row[] = items.map((it, i) => {
    let path: string | null = null;
    let variantId: number | null = it.variantId && Number.isSafeInteger(it.variantId) && it.variantId > 0 ? it.variantId : null;
    const catalog = variantId !== null;
    if (it.url) {
      try {
        const u = new URL(it.url);
        if (u.origin === origin && d.adapter.productKey(u) !== null) {
          path = u.pathname.replace(/^\/collections\/[^/]+(?=\/products\/)/i, '').replace(/\/+$/, '');
          const vp = u.searchParams.get('variant');
          if (vp && /^\d{1,20}$/.test(vp) && !catalog) variantId = Number(vp);
        }
      } catch {
        path = null;
      }
    }
    return {
      no: i + 1,
      kws: parseKeywordLines(it.keyword ?? '').map(normText).filter(Boolean),
      details: (it.detail ?? []).map(normText).filter(Boolean),
      quantity: it.quantity,
      path,
      variantId,
      catalog,
      // 予備は、すぐ上が本命のときだけ紐付く。1つ目は本命
      backupOf: it.backup === true && i >= 1 && items[i - 1]?.backup !== true ? i : null,
    };
  });
  // 1個だけ入れたアイテムは、残りも同じ種類で入れる(詳細の言葉では選び直さない)
  for (const [no, id] of Object.entries(opts.partial ?? {})) {
    const r = rows.find((x) => String(x.no) === no);
    if (r && Number.isSafeInteger(id) && id > 0) {
      r.variantId = id;
      r.details = [];
    }
  }
  const mode: ItemsMode = opts.mode ?? 'link';
  const doneQty: Record<string, number> = { ...(opts.doneQty ?? {}) };
  /** カートに入れた(または、あきらめた)アイテム。これらは、もう探さない */
  const done = new Set<number>(opts.skipRows ?? []);
  const dropped = new Set<number>();
  const addedQty: Record<string, number> = { ...(opts.addedQty ?? {}) };
  const rejects = new Map<number, number>();
  const active = (): Row[] => rows.filter((r) => !done.has(r.no));
  /** 予備の相手(本命 ⇄ 予備)。本命・予備のどちらかが入れ終わった・あきらめたら、もう一方も探さない(同時には買わない) */
  const partnerOf = (no: number): number | null => {
    const me = rows.find((r) => r.no === no);
    if (me?.backupOf != null) return me.backupOf;
    return rows.find((r) => r.backupOf === no)?.no ?? null;
  };
  const withPartner = (nos: number[]): number[] => [...new Set(nos.flatMap((n) => [n, ...(partnerOf(n) !== null ? [partnerOf(n) as number] : [])]))];
  for (const n of [...done]) for (const m of withPartner([n])) done.add(m);
  /** 直近の確認で「明確に売り切れ」だった本命。予備は、ここに本命が入ったときだけ読む・使う(通信を増やさないため) */
  const soldOutPrimaries = new Set<number>();
  const standby = (r: Row): boolean => r.backupOf !== null && !soldOutPrimaries.has(r.backupOf);
  const listingOk = !policy.productOnly && d.adapter.productKey(base) === null;
  const searchAll = rows.filter((r) => r.path === null && (r.kws.length > 0 || r.catalog) && listingOk);
  const skipped = rows.filter((r) => r.path === null && !searchAll.includes(r) && !done.has(r.no));
  /** いま探すアイテム(一覧から探すもの / 商品ページのURLがあるもの) */
  const searchNow = (): Row[] => searchAll.filter((r) => !done.has(r.no) && !standby(r));
  const fixedNow = (): string[] => [...new Set(active().filter((r) => !standby(r)).map((r) => r.path).filter((p): p is string => p !== null))];
  const searchRows = searchNow();
  const fixedPaths = fixedNow();
  const perPoll = fixedPaths.length + (searchRows.length > 0 ? 1 : 0);
  if (perPoll === 0) return { status: 'failed', reason: '確かめられるアイテムがありません(商品ページのURLか、一覧から探す商品名が必要です)', cartTouched: false };
  const interval = itemsInterval(policy, perPoll);
  const maxInFlight = Math.max(1, policy.maxInFlight ?? 1);
  const cardOk = d.listingCard === true && product.maxPrice === null;
  const anyFirst = opts.anyFirst === true && (opts.mode ?? 'link') === 'cart' && d.listingCard === true && listingOk;
  /** 「一覧の全商品」で、価格の確認のために商品データを読んだ商品(もう読まない)と、読んだ回数 */
  const anyRejected = new Set<string>();
  let anyReads = 0;
  const section = d.listSection && /^[\w-]{1,120}$/.test(d.listSection) ? d.listSection : null;

  log(
    `設定: アイテム${rows.length}個(${rows.map((r) => `${r.no}:${r.path ? `商品ページ ${r.path.split('/').pop()}` : r.kws.join('|') || '-'}${r.catalog ? '(カタログ)' : ''}${r.details.length > 0 ? `/詳細=${r.details.join('|')}` : ''}×${r.quantity}`).join('、').slice(0, 300)})・1回の確認で読むもの${perPoll}つ・${interval}msおき${maxInFlight > 1 ? `・同時に${maxInFlight}本まで` : ''}${skipped.length > 0 ? `・探せないアイテム: ${skipped.map((r) => r.no).join(',')}(商品ページのURLが無い)` : ''}`,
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
  const get = (url: string, accept: string): Promise<Response> => send(url, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: accept } });
  const send = async (url: string, init: RequestInit): Promise<Response> => {
    if (!d.timer) return check(await d.fetch(url, init));
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (ac) init.signal = ac.signal;
    const t = d.timer(REQUEST_TIMEOUT_MS);
    try {
      return check(
        await Promise.race([
          d.fetch(url, init),
          t.promise.then(() => {
            ac?.abort();
            throw new TimedOut(`お店の返事が${REQUEST_TIMEOUT_MS / 1000}秒なかったため、打ち切り`);
          }),
        ]),
      );
    } finally {
      t.cancel();
    }
  };
  const mark = (u: string): string => (d.bustCache ? `${u}${u.includes('?') ? '&' : '?'}_sa=${d.now()}` : u);

  /** 商品データを読む。読めなければ null */
  const readProduct = async (path: string, fallbackTitle: string): Promise<Cand | null> => {
    const res = await get(mark(`${origin}${path}.js`), 'application/json');
    if (!res.ok) return null;
    const json: unknown = await res.json().catch(() => null);
    const variants = parseVariants(json);
    if (!variants) return null;
    let limit: number | null = null;
    try {
      limit = d.adapter.maxPerOrderFromData?.(json) ?? null;
    } catch {
      limit = null;
    }
    const t = (json as { title?: unknown } | null)?.title;
    const title = typeof t === 'string' ? t : fallbackTitle;
    try {
      d.observe?.({ title, variants: variants.map((v) => ({ id: v.id, name: v.name, price: v.price })) });
    } catch {
      /* 反映の失敗で、購入の流れは止めない */
    }
    return { path, title, variants, limit };
  };

  /** 一覧ページを読み、アイテムごとに、商品名に合う商品のパス(詳細を商品名に含むものを先に)と、一覧の枠のボタンを返す */
  const searchListing = async (): Promise<{ perRow: Map<number, { path: string; title: string }[]>; cards: Map<string, { id: number; enabled: boolean }>; anyCards: Map<string, { id: number; enabled: boolean }> }> => {
    const u = new URL(base.toString());
    if (section) u.searchParams.set('section_id', section);
    const res = await get(mark(u.toString()), 'text/html');
    if (!res.ok) throw new Error(`一覧 HTTP ${res.status}`);
    const doc = d.parseHtml(await res.text());
    const links = d.adapter.parse(doc, base).links ?? [];
    let cards = new Map<string, { id: number; enabled: boolean }>();
    let anyCards = new Map<string, { id: number; enabled: boolean }>();
    if (cardOk || anyFirst) {
      try {
        const all = listingCards(doc);
        if (cardOk) cards = all;
        if (anyFirst) anyCards = all;
      } catch {
        cards = new Map();
        anyCards = new Map();
      }
    }
    const perRow = new Map<number, { path: string; title: string }[]>();
    // カタログの種類IDと同じ種類IDの「カートに追加」がある枠(= その商品)。商品名の書き方が違っても見つかる
    const byId = new Map<number, string>();
    for (const [h, c] of cards) if (!byId.has(c.id)) byId.set(c.id, h);
    for (const r of searchNow()) {
      const hits: { path: string; title: string; rank: number }[] = [];
      const own = r.catalog && r.variantId !== null ? byId.get(r.variantId) : undefined;
      if (own) {
        const l = links.find((x) => handleOf(x.href) === own);
        let p = `/products/${encodeURIComponent(own)}`;
        try {
          if (l) p = new URL(l.href).pathname.replace(/^\/collections\/[^/]+(?=\/products\/)/i, '');
        } catch {
          /* 名前から作ったパスのまま */
        }
        hits.push({ path: p, title: l?.text ?? '', rank: -1 });
      }
      for (const [ki, k] of r.kws.entries()) {
        for (const l of links) {
          const text = normText(l.text);
          if (!text.includes(k)) continue;
          let p: string;
          try {
            p = new URL(l.href).pathname.replace(/^\/collections\/[^/]+(?=\/products\/)/i, '');
          } catch {
            continue;
          }
          if (hits.some((h) => h.path === p || (handleOf(h.path) !== null && handleOf(h.path) === handleOf(p)))) continue;
          // 詳細が商品名に含まれるものを先に(上の詳細ほど先)。そのあと、商品名のキーワードの順
          const di = r.details.findIndex((x) => text.includes(x));
          hits.push({ path: p, title: l.text, rank: (di >= 0 ? di : r.details.length) * 100 + ki });
        }
      }
      hits.sort((a, b) => a.rank - b.rank);
      perRow.set(r.no, hits.map(({ path, title }) => ({ path, title })));
    }
    return { perRow, cards, anyCards };
  };

  let polls = 0;
  let errors = 0;
  let seen = '';
  let final: FastResult | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  let wake: () => void = () => undefined;
  const woke = new Promise<void>((r) => {
    wake = r;
  });
  const progress = (text: string): void => {
    try {
      d.progress?.({ polls, elapsedMs: d.now() - since, text });
    } catch {
      /* 表示の失敗は、動作に影響させない */
    }
  };
  let lastSig = '';

  /** 選べたアイテムから、チェックアウトを開く。何も選べなければ null */
  const decide = async (
    cands: Map<string, Cand>,
    perRow: Map<number, { path: string; title: string }[]>,
    cards: Map<string, { id: number; enabled: boolean }>,
    anyCards: Map<string, { id: number; enabled: boolean }>,
    /** この確認で、読む対象に入れていた予備(本命が売り切れと分かる前は読まない) */
    backupsRead: ReadonlySet<number> = new Set(),
  ): Promise<FastResult | null> => {
    const picks: Pick[] = [];
    /** 本命が売り切れと分かったばかりで、予備をまだ読んでいない行(次の確認で読む。それまで進まない) */
    const pendingBackup: number[] = [];
    const notes: string[] = [];
    /** アイテムごとの状態(v1.6.1): 買える / 売り切れ / 未陳列(一覧に出ていない) / 在庫不明(出ているが、在庫を読めない) */
    const state = new Map<number, string>();
    for (const r of active()) {
      // 予備: 本命が「明確に売り切れ」のときだけ。未陳列・在庫不明・エラーのときは使わない
      if (r.backupOf !== null && state.get(r.backupOf) !== '売り切れ') {
        state.set(r.no, '予備(待機)');
        continue;
      }
      if (r.backupOf !== null && !backupsRead.has(r.no)) {
        state.set(r.no, '予備(確認待ち)');
        pendingBackup.push(r.no);
        continue;
      }
      const order: { path: string; title: string }[] = r.path ? [{ path: r.path, title: '' }] : (perRow.get(r.no) ?? []);
      let got: Pick | null = null;
      let soldOut = false;
      for (const o of order) {
        const c = cands.get(o.path);
        if (c) {
          const v = pickForRow(c, r);
          if (v) {
            got = { row: r, cand: c, v, qty: r.quantity };
            break;
          }
          // 商品データは読めたが、選びたい種類が買えない(売り切れ)。カタログの商品は、その種類を持つ商品のときだけ売り切れとみなす
          if (!r.catalog || c.variants.some((x) => x.id === r.variantId)) soldOut = true;
          continue;
        }
        // 商品データを読んでいない(読めない)が、一覧の枠のボタンが押せる: 詳細の指定が無いときだけ、そのボタンの種類で進む
        const card = cards.get(handleOf(o.path) ?? '');
        if (card?.enabled && r.details.length === 0 && (r.variantId === null || (r.catalog && card.id === r.variantId))) {
          got = { row: r, cand: { path: o.path, title: o.title, variants: [], limit: null }, v: { id: card.id, available: true, price: null, text: '', name: '一覧のボタンの種類' }, qty: r.quantity };
          break;
        }
        // 枠の「カートに追加」が押せない = その商品は全部の種類が売り切れ
        if (card && !card.enabled) soldOut = true;
      }
      state.set(r.no, got ? '買える' : order.length === 0 ? (r.path ? '在庫不明' : '未陳列') : soldOut ? '売り切れ' : '在庫不明');
      if (!got) continue;
      if (product.maxPrice !== null) {
        if (got.v.price === null && got.cand.variants.length > 0) {
          notes.push(`${r.no}つ目: 価格を読み取れないため入れません`);
          continue;
        }
        if (got.v.price !== null && got.v.price > product.maxPrice) {
          notes.push(`${r.no}つ目: 価格(${got.v.price}円)が上限(${product.maxPrice}円)を超えるため入れません`);
          continue;
        }
      }
      picks.push(got);
    }
    if (pendingBackup.length > 0) {
      soldOutPrimaries.clear();
      for (const r of rows) if (state.get(r.no) === '売り切れ' && rows.some((b) => b.backupOf === r.no)) soldOutPrimaries.add(r.no);
      log(`本命が売り切れのため、予備(${pendingBackup.join(',')}つ目)を次の確認から読みます。それまで進みません`);
      return null;
    }
    soldOutPrimaries.clear();
    for (const r of rows) if (state.get(r.no) === '売り切れ' && rows.some((b) => b.backupOf === r.no)) soldOutPrimaries.add(r.no);
    // 同じ種類はまとめる。同じ商品の合計が購入上限を超えないように減らす(上のアイテムを優先)
    const lines: Line[] = [];
    const usedPerPath = new Map<string, number>();
    for (const p of picks) {
      const used = usedPerPath.get(p.cand.path) ?? 0;
      const room = p.cand.limit !== null ? Math.max(0, p.cand.limit - used) : Infinity;
      const qty = Math.min(p.qty, room);
      if (qty < p.qty) notes.push(`${p.row.no}つ目: お店の購入上限(1会計${p.cand.limit}個)のため、${p.qty}個 → ${qty}個`);
      if (qty <= 0) continue;
      usedPerPath.set(p.cand.path, used + qty);
      const same = lines.find((l) => l.id === p.v.id);
      if (same) same.qty += qty;
      else lines.push({ id: p.v.id, qty, name: `${(p.cand.title || p.v.name).slice(0, 20)}${p.v.name && p.v.name !== 'Default Title' && p.v.name !== '一覧のボタンの種類' ? `(${p.v.name.slice(0, 12)})` : ''}` });
    }
    const stateText = rows.map((r) => `${r.no}:${dropped.has(r.no) ? 'あきらめた' : done.has(r.no) ? 'カートに入れた' : (state.get(r.no) ?? '-')}`).join(' ');
    const sig = `${picks.map((p) => `${p.row.no}:${p.v.id}`).join(',')}|${notes.length}|${stateText}`;
    if (sig !== lastSig) {
      lastSig = sig;
      log(`${mode === 'queue' ? 'まだ入れていないアイテムのうち、' : ''}買えるアイテム ${picks.length}/${mode === 'queue' ? active().length : rows.length}・状態 ${stateText}${notes.length > 0 ? `・${notes.join('・')}` : ''}`);
    }
    if (lines.length === 0 && anyFirst && picks.length === 0) {
      const r = await pickAny(anyCards, perRow, cands, notes);
      if (r) return r;
    }
    if (lines.length === 0) {
      if (picks.length === 0 && !anyFirst && notes.some((n) => n.includes('上限(') && n.includes('円'))) {
        const allPrice = active().every((r) => notes.some((n) => n.startsWith(`${r.no}つ目: 価格(`)));
        if (allPrice) return { status: 'stopped', code: 'price_exceeded', reason: '買えるアイテムが、すべて価格の上限を超えています' };
      }
      return null;
    }
    if (lines.some((l) => !Number.isSafeInteger(l.id) || l.id <= 0 || !Number.isSafeInteger(l.qty) || l.qty < 1)) {
      return { status: 'failed', reason: '種類IDか数量が正しくありません', cartTouched: false };
    }
    const missingRows = (): string[] => active().filter((r) => !picks.some((p) => p.row === r) && state.get(r.no) !== '予備(待機)').map((r) => `${r.no}(${state.get(r.no) === '買える' ? '上限・価格' : (state.get(r.no) ?? '-')})`);
    if (mode === 'cart') return toCart(lines, picks, missingRows());
    if (mode === 'queue') {
      // 全部そろってから、まとめて入れる(所有者の指示 12-17)。時間(2分)の最後の確認でもそろわなければ、そのとき入れられる分だけ
      // 予備は、本命の代わり(本命が売り切れで、予備が買えるときだけ。待機中の予備は数えない)
      const all = active().every((r) => state.get(r.no) === '予備(待機)' ? true : picks.some((p) => p.row === r) || (r.backupOf === null && rows.some((b) => b.backupOf === r.no && picks.some((p) => p.row === b))));
      if (!all && d.now() - since < policy.windowMs - interval) return null;
      if (!all) log(`${Math.round(policy.windowMs / 1000)}秒たってもそろわないため、いま入れられる分だけ入れます(まだのアイテム: ${missingRows().join(',')})`);
      return addInQueue(lines, picks);
    }
    if (!d.directCheckout || !d.adapter.directCheckoutUrl) {
      return { status: 'failed', reason: '複数のアイテムは、チェックアウトを直接開く方法でだけ進めます(このお店・設定では使えません)', cartTouched: false };
    }
    const detectedAt = d.now();
    if (d.canProceed && !(await d.canProceed())) return { status: 'failed', reason: '実行が止められた(または商品が無効)ため、進みませんでした', cartTouched: false };
    const label = labelOf(lines);
    progress(`見つけました。チェックアウトを直接開きます(${lines.length}点: ${label.slice(0, 40)})`);
    await d.markAttempt(true, `高速(複数): チェックアウトを直接開く(${label.slice(0, 120)})`);
    return linkResult(lines, picks, detectedAt, missingRows());
  };

  /**
   * 一覧の全商品: 希望品が1つも買えないとき、通常取得した一覧のうち、購入可(ボタンが押せる)と確認できた最初の1種類を、1個だけ、
   * カートのリンクでチェックアウトへ進める(仮の商品)。希望の商品(の候補)は選ばない。全品分の個別通信はしない
   * (価格上限があるときだけ、候補の価格を確かめる商品データを、1回の実行で最大 ${MAX_ANY_PRICE_READS} 件まで読む)。
   */
  const pickAny = async (
    anyCards: Map<string, { id: number; enabled: boolean }>,
    perRow: Map<number, { path: string; title: string }[]>,
    cands: Map<string, Cand>,
    notes: string[],
  ): Promise<FastResult | null> => {
    if (anyCards.size === 0) return null;
    // 希望品の商品・種類は、仮の商品にしない(価格上限などで入れなかった希望品を、希望外として買わない)
    const wantedHandles = new Set<string>();
    const wantedIds = new Set<number>();
    for (const r of rows) {
      if (r.variantId !== null) wantedIds.add(r.variantId);
      if (r.path) {
        const h = handleOf(r.path);
        if (h) wantedHandles.add(h);
      }
      for (const h of perRow.get(r.no) ?? []) {
        const hh = handleOf(h.path);
        if (hh) wantedHandles.add(hh);
      }
    }
    let chosen: { id: number; label: string; price: number | null } | null = null;
    for (const [h, c] of anyCards) {
      if (!c.enabled || wantedHandles.has(h) || wantedIds.has(c.id) || anyRejected.has(h)) continue;
      if (product.maxPrice === null) {
        chosen = { id: c.id, label: h, price: null };
        break;
      }
      // 価格上限: 価格は一覧に無い。この候補の商品データを読んで、買える種類の価格を確かめる(読めない・上限超えは、選ばない)
      if (anyReads >= MAX_ANY_PRICE_READS) {
        notes.push(`一覧の全商品: 価格の確認は${MAX_ANY_PRICE_READS}件までのため、これ以上は確かめません`);
        break;
      }
      anyReads++;
      anyRejected.add(h);
      const path = `/products/${encodeURIComponent(h)}`;
      const cand = cands.get(path) ?? (await readProduct(path, h));
      const v = cand?.variants.find((x) => x.id === c.id && x.available);
      if (!cand || !v || v.price === null || v.price > product.maxPrice || cand.limit === 0) {
        notes.push(`一覧の全商品: ${h} は、価格が上限以内と確かめられないため選びません`);
        continue;
      }
      anyRejected.delete(h);
      chosen = { id: c.id, label: (cand.title || h).slice(0, 20), price: v.price };
      break;
    }
    if (!chosen) return null;
    if (!Number.isSafeInteger(chosen.id) || chosen.id <= 0) return null;
    const detectedAt = d.now();
    if (d.canProceed && !(await d.canProceed())) return { status: 'failed', reason: '実行が止められた(または商品が無効)ため、進みませんでした', cartTouched: false };
    progress(`希望の商品は買えません。一覧で買える最初の1種類を、1個だけ、チェックアウトを直接開きます(仮の商品: ${chosen.label.slice(0, 30)})`);
    await d.markAttempt(true, `高速(一覧の全商品): 希望外の仮の商品を1個だけ、チェックアウトを直接開く(${chosen.label.slice(0, 80)})`);
    log(`一覧の全商品: 希望の商品が買えないため、一覧で買える最初の1種類(種類ID ${chosen.id})を1個だけ、カートのリンクで開きます。これは希望外の仮の商品です(希望品が買える状態になったら、順番待ちの間にその1個だけ外します)`);
    return {
      status: 'direct',
      url: `${origin}/cart/${chosen.id}:1`,
      label: `${chosen.label}(仮・希望外)`,
      price: chosen.price ?? 0,
      elapsedMs: d.now() - since,
      polls,
      detectedAt,
      rows: [],
      doneQty: { ...doneQty },
      partial: {},
      provisional: { id: chosen.id, label: chosen.label.slice(0, 40) },
    };
  };

  const labelOf = (lines: Line[]): string => lines.map((l) => `${l.name}×${l.qty}`).join('、');
  /** カートのリンクで、チェックアウトを直接開く結果 */
  const linkResult = (lines: Line[], picks: Pick[], detectedAt: number, missing: string[]): FastResult => {
    log(`チェックアウトを直接開く: ${lines.map((l) => `種類ID ${l.id}×${l.qty}`).join('、')}(カートのリンク)${missing.length > 0 ? `・入れなかったアイテム: ${missing.join(',')}` : ''}`);
    return {
      status: 'direct',
      url: `${origin}/cart/${lines.map((l) => `${l.id}:${l.qty}`).join(',')}`,
      label: labelOf(lines),
      price: picks.reduce((s, p) => s + (p.v.price ?? 0) * p.qty, 0),
      elapsedMs: d.now() - since,
      polls,
      detectedAt,
    };
  };

  /**
   * お店のカートの個数を、種類IDごとに、決めた数にする(`/cart/update.js`。同じ数を送り直しても増えない)。
   * 返事に入っているカートの中身(種類IDと個数)を返す。読めなければ items: null。アクセス制限は Blocked を投げる
   */
  const setCart = async (want: Record<string, number>): Promise<{ status: number; items: { id: number; q: number }[] | null; why: string; ms: number }> => {
    const a0 = d.now();
    const res = await send(`${origin}/cart/update.js`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ updates: want }),
    });
    const body = (await res.json().catch(() => null)) as { items?: unknown; description?: unknown; message?: unknown } | null;
    const ms = d.now() - a0;
    if (!res.ok || !body || !Array.isArray(body.items)) {
      const why = typeof body?.description === 'string' ? body.description : typeof body?.message === 'string' ? body.message : '';
      return { status: res.status, items: null, why: why.slice(0, 60), ms };
    }
    const items = (body.items as { variant_id?: unknown; quantity?: unknown }[]).map((i) => ({ id: Number(i?.variant_id), q: Number(i?.quantity) || 0 }));
    return { status: res.status, items, why: '', ms };
  };
  const qtyIn = (items: { id: number; q: number }[], id: number): number => items.filter((i) => i.id === id).reduce((s, i) => s + i.q, 0);
  /** 登録した(または、これまでにカートに入れた)種類か */
  const knownIds = (lines: Line[]): Set<number> =>
    new Set<number>([...lines.map((l) => l.id), ...Object.keys(addedQty).map(Number), ...rows.map((r) => r.variantId).filter((x): x is number => x !== null)]);

  /**
   * cart: 登録の順で最初に買えるアイテムを1個だけ、カートのリンク(`/cart/<ID>:1`)でチェックアウトを直接開く。
   * カートに入れる通信を待たない(v1.6.2 と同じ速さ)。所有者が v1.6.2 で「カートのリンクで開いて待ち列になったあと、
   * 手でカートに入れた商品も入った」ことを確かめている(12-17)。残りは、順番待ちの間に入れる。
   */
  const toCart = async (lines: Line[], picks: Pick[], missing: string[]): Promise<FastResult> => {
    const detectedAt = d.now();
    if (d.canProceed && !(await d.canProceed())) return { status: 'failed', reason: '実行が止められた(または商品が無効)ため、進みませんでした', cartTouched: false };
    const first = picks.find((p) => lines.some((l) => l.id === p.v.id)) as Pick;
    const firstLine = lines.find((l) => l.id === first.v.id) as Line;
    const one: Line = { ...firstLine, qty: 1 };
    const label = labelOf([one]);
    progress(`見つけました。${first.row.no}つ目を1個だけ、チェックアウトを直接開きます(${label.slice(0, 40)})`);
    await d.markAttempt(true, `高速(複数): ${first.row.no}つ目を1個だけ、チェックアウトを直接開く(${label.slice(0, 120)})`);
    const id = String(first.v.id);
    const partial: Record<string, number> = {};
    // 予備を選んだときは本命を、本命を選んだときは予備を、もう探さない(同時には買わない)
    const partner = partnerOf(first.row.no);
    if (partner !== null) done.add(partner);
    if (first.row.quantity <= 1) {
      done.add(first.row.no);
      doneQty[id] = (doneQty[id] ?? 0) + 1;
    } else partial[String(first.row.no)] = first.v.id;
    const rest = [...(first.row.quantity > 1 ? [`${first.row.no}(残り${first.row.quantity - 1}個)`] : []), ...active().filter((x) => x !== first.row).map((x) => String(x.no))];
    log(
      `${first.row.no}つ目を1個だけ、カートのリンクで開きます(種類ID ${first.v.id})${rest.length > 0 ? `・あとで入れるアイテム: ${rest.join(',')}(チェックアウトが順番待ちになったら、全部買える状態になったときに、まとめて入れます)` : ''}${missing.length > 0 ? `・いまの状態: ${missing.join(',')}` : ''}`,
    );
    return {
      status: 'direct',
      url: `${origin}/cart/${first.v.id}:1`,
      label,
      price: first.v.price ?? 0,
      elapsedMs: d.now() - since,
      polls,
      detectedAt,
      rows: [...(first.row.quantity <= 1 ? [first.row.no] : []), ...(partner !== null ? [partner] : [])],
      doneQty: { ...doneQty },
      partial,
    };
  };

  /** queue: 順番待ちの画面のまま、見つけたアイテムをカートに足す。1つでも足せたら結果を返す(呼び出し側が、チェックアウトを開き直す) */
  const addInQueue = async (lines: Line[], picks: Pick[]): Promise<FastResult | null> => {
    if (d.canProceed && !(await d.canProceed())) return { status: 'failed', reason: '順番待ちの画面ではなくなった(または実行が止められた)ため、足すのをやめました', cartTouched: false };
    const label = labelOf(lines);
    progress(`まだ入れていないアイテムが買える状態になりました。順番待ちのまま、カートに入れています(${label.slice(0, 40)})`);
    const want: Record<string, number> = {};
    for (const l of lines) want[String(l.id)] = (doneQty[String(l.id)] ?? 0) + l.qty;
    // 仮の商品(希望外)があるとき: カートを読み、ツールが足した1個だけを外す(カートに元からあった分・ほかの品は、触らない)。確かめられなければ、何も変えずに止まる
    const prov = opts.provisional?.id;
    let provQty = 0;
    if (prov !== undefined) {
      const uncertain = (why: string): FastResult => ({ status: 'stopped', code: 'product_mismatch', reason: `希望の商品が買える状態になりましたが、仮の商品(希望外の1個)をカートから外せるか確かめられないため、自動では変えません(${why})。カートの中身をご自身で確認してください` });
      if (lines.some((l) => l.id === prov)) return uncertain('仮の商品と希望の商品が同じ種類です');
      const cr = await get(`${origin}/cart.js`, 'application/json');
      const cj = (cr.ok ? await cr.json().catch(() => null) : null) as { items?: { variant_id?: unknown; quantity?: unknown }[] } | null;
      if (!cj || !Array.isArray(cj.items)) return uncertain('カートを読めません');
      provQty = qtyIn(cj.items.map((i) => ({ id: Number(i?.variant_id), q: Number(i?.quantity) || 0 })), prov);
      if (provQty < 1) return uncertain('仮の商品がカートに見つかりません');
      want[String(prov)] = provQty - 1;
    }
    // 通信の失敗・返事なしは、投げて、次の確認でもう一度送る(個数は「この数にする」なので、増えすぎない)。アクセス制限は止まる
    const r = await setCart(want);
    const newly: number[] = [];
    const tooMany = (ps: Pick[], why: string): void => {
      for (const p of ps) {
        const n = (rejects.get(p.row.no) ?? 0) + 1;
        rejects.set(p.row.no, n);
        if (n >= MAX_QUEUE_REJECTS) {
          // 本命(予備)をあきらめたら、その予備(本命)にも替えない(明確な売り切れではないため)
          for (const m of withPartner([p.row.no])) {
            done.add(m);
            dropped.add(m);
          }
          log(`${p.row.no}つ目: ${MAX_QUEUE_REJECTS}回続けてカートに入らなかったため、あきらめます(${why})`);
        }
      }
    };
    if (!r.items) {
      if (r.status !== 422) throw new Error(`カートに足す HTTP ${r.status}`);
      log(`カートに足せませんでした(HTTP ${r.status}${r.why ? `・お店の説明: ${r.why}` : ''}・${r.ms}ms)`);
      tooMany(picks, `HTTP ${r.status}`);
    } else {
      const items = r.items;
      const ok: Line[] = [];
      for (const l of lines) {
        const id = String(l.id);
        const q = qtyIn(items, l.id);
        if (q >= (want[id] ?? Infinity) || q > (addedQty[id] ?? 0)) {
          if (q < (want[id] ?? 0)) log(`種類ID ${l.id}: 希望は合計${want[id]}個ですが、カートには${q}個(お店で減らされた可能性)`);
          addedQty[id] = q;
          doneQty[id] = Math.min(q, want[id] ?? q);
          ok.push(l);
        }
      }
      for (const p of picks) {
        if (ok.some((l) => l.id === p.v.id)) {
          for (const m of withPartner([p.row.no])) done.add(m); // 本命と予備は、同時に入れない
          newly.push(p.row.no);
        }
      }
      tooMany(
        picks.filter((p) => !newly.includes(p.row.no)),
        'カートの個数が増えなかった',
      );
      log(
        `順番待ちのまま、カートに足しました(HTTP ${r.status}・${r.ms}ms): ${ok.length > 0 ? ok.map((l) => `種類ID ${l.id}×${addedQty[String(l.id)]}`).join('、') : '増えた商品なし'}・カート${items.length}行${active().length > 0 ? `・まだのアイテム: ${active().map((x) => x.no).join(',')}` : '・登録したアイテムは、すべて入れました'}`,
      );
      log(`カートの中身: ${items.map((i) => `種類ID ${i.id}×${i.q}`).join('、') || '空'}`);
      if (prov !== undefined) {
        if (qtyIn(items, prov) !== provQty - 1) return { status: 'stopped', code: 'product_mismatch', reason: '仮の商品(希望外の1個)の個数が想定と違います。カートの中身をご自身で確認してください' };
        log(`仮の商品(種類ID ${prov})の、ツールが足した1個だけを外しました(カートは${provQty}個 → ${provQty - 1}個)。ほかの品・元からカートにあった分は変えていません`);
        await opts.onProvisionalRemoved?.();
      }
      const known = knownIds(lines);
      if (prov !== undefined) known.add(prov);
      if (items.some((i) => !known.has(i.id))) {
        // 開き直すと、登録していない商品までチェックアウトに入ってしまう。開き直さずに止める
        await opts.onAdded?.(withPartner(newly), { ...addedQty }, [...dropped], { ...doneQty });
        return { status: 'failed', reason: 'カートに、登録していない商品があります。チェックアウトは開き直しません(カートの中身をご自身で確かめてください)', cartTouched: true };
      }
    }
    await opts.onAdded?.(withPartner(newly), { ...addedQty }, [...dropped], { ...doneQty });
    if (newly.length === 0) {
      if (active().length > 0) return null;
      return { status: 'failed', reason: 'まだ入れていないアイテムは、カートに入りませんでした(あきらめました)', cartTouched: false };
    }
    return {
      status: 'added',
      label,
      price: picks.reduce((s, p) => s + (p.v.price ?? 0) * p.qty, 0),
      verified: true,
      elapsedMs: d.now() - since,
      polls,
      detectedAt: d.now(),
      rows: newly,
      addedQty: { ...addedQty },
      doneQty: { ...doneQty },
      ...(prov !== undefined && r.items ? { provisionalRemoved: true } : {}),
    };
  };

  const pollOnce = async (): Promise<FastResult | null> => {
    try {
      if (active().length === 0) return null;
      // この確認で読む対象に入っている予備(本命が売り切れと分かったあと)
      const readBackups = new Set(rows.filter((r) => r.backupOf !== null && !done.has(r.no) && !standby(r)).map((r) => r.no));
      const listingP = searchNow().length > 0 ? searchListing() : Promise.resolve({ perRow: new Map<number, { path: string; title: string }[]>(), cards: new Map<string, { id: number; enabled: boolean }>(), anyCards: new Map<string, { id: number; enabled: boolean }>() });
      const fixedP = Promise.all(fixedNow().map((p) => readProduct(p, '')));
      listingP.catch(() => undefined);
      fixedP.catch(() => undefined);
      const [listing, fixed] = await Promise.all([listingP, fixedP]);
      if (final) return null;
      const cands = new Map<string, Cand>();
      for (const c of fixed) if (c) cands.set(c.path, c);
      // 一覧で見つけた商品のうち、枠のボタンで足りないものの商品データを読む(アイテムごとの上位から。合計6件まで)
      const want: { path: string; title: string }[] = [];
      for (const r of searchNow()) {
        for (const h of (listing.perRow.get(r.no) ?? []).slice(0, 3)) {
          if (cands.has(h.path) || want.some((w) => w.path === h.path)) continue;
          const card = listing.cards.get(handleOf(h.path) ?? '');
          if (card?.enabled && r.details.length === 0 && (r.variantId === null || (r.catalog && card.id === r.variantId))) continue;
          // 枠のボタンが「売り切れ」(押せない)なら、その商品は全部の種類が売り切れ。商品データは読まない(通信を増やさない)
          if (card && !card.enabled && r.catalog) continue;
          want.push(h);
        }
      }
      const extra = await Promise.all(want.slice(0, MAX_PATHS).map((w) => readProduct(w.path, w.title)));
      for (const c of extra) if (c) cands.set(c.path, c);
      const sr = searchNow();
      const found = sr.filter((r) => (listing.perRow.get(r.no) ?? []).length > 0).length;
      seen = `商品データ${cands.size}件を確認${sr.length > 0 ? `・一覧で見つかったアイテム${found}/${sr.length}` : ''}`;
      const run = chain.then(() => (final ? null : decide(cands, listing.perRow, listing.cards, listing.anyCards, readBackups)));
      chain = run.catch(() => undefined);
      const r = await run;
      if (r) return r;
      errors = 0;
      progress(`${seen}・まだ買えるアイテムがありません`);
    } catch (e) {
      if (final) return null;
      if (e instanceof Blocked) return { status: 'stopped', code: 'access_restricted', reason: e.message };
      errors++;
      log(`通信の失敗(${errors}回目): ${e instanceof Error ? e.message : String(e)}`);
      progress(e instanceof TimedOut ? `お店の返事が遅いため、読み直します(続けて${errors}回目)` : `通信に失敗しました(続けて${errors}回目)。もう一度確認します`);
      if (errors >= 5) return { status: 'failed', reason: '通信が続けて失敗しました', cartTouched: false };
    }
    return null;
  };

  // 販売開始から startDelayMs たつまでは、お店に何も読みに行かない(v1.6.0)
  const startAt = since + Math.max(0, policy.startDelayMs ?? 0);
  if (d.now() < startAt) {
    log(`確認は販売開始から${Math.round((startAt - since) / 1000)}秒後(${startAt - d.now()}ms後)に始めます`);
    progress(`販売開始から${Math.round((startAt - since) / 1000)}秒後に確認を始めます`);
    while (d.now() < startAt && d.shouldContinue()) await d.sleep(Math.min(startAt - d.now(), 500));
  }
  const inflight = new Set<Promise<void>>();
  const finish = async (r: FastResult): Promise<FastResult> => {
    if (!final) final = r;
    await chain;
    return final;
  };
  while (d.shouldContinue()) {
    if (final) return final;
    const t0 = d.now();
    if (t0 - since > policy.windowMs) {
      log(`まとめ: 確認${polls}回・${seen || '-'}`);
      return finish({ status: 'timeout', polls });
    }
    if (inflight.size >= maxInFlight) {
      await Promise.race([...inflight, woke]);
      continue;
    }
    polls++;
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
    if (final) {
      log(`まとめ(${(final as FastResult).status}): 確認${polls}回`);
      return final;
    }
    const wait = interval - (d.now() - t0);
    if (wait > 0) await Promise.race([d.sleep(wait), woke]);
  }
  return finish({ status: 'failed', reason: '中断されました', cartTouched: false });
}
