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
 */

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

/**
 * 「アイテムの一覧」で買う商品か。アイテムが2つ以上、またはカタログで種類を選んだ商品(1つでも)。
 * カタログの商品は、1つでも複数でも同じ処理(この runFastItems)で買う(1つ目を特別扱いしない。v1.6.0)。
 */
export function itemsOf(product: Product): ProductItem[] | null {
  if ((product.items?.length ?? 0) >= 2) return product.items as ProductItem[];
  if (product.variantId)
    return [{ keyword: product.titleKeyword ?? '', detail: product.optionKeywords ?? [], quantity: product.quantity, variantId: product.variantId }];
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

export async function runFastItems(product: Product, since: number, policy: FastPathPolicy, d: FastDeps, phase = '高速'): Promise<FastResult> {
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
    };
  });
  const listingOk = !policy.productOnly && d.adapter.productKey(base) === null;
  const searchRows = rows.filter((r) => r.path === null && (r.kws.length > 0 || r.catalog) && listingOk);
  const skipped = rows.filter((r) => r.path === null && !searchRows.includes(r));
  const fixedPaths = [...new Set(rows.map((r) => r.path).filter((p): p is string => p !== null))];
  const perPoll = fixedPaths.length + (searchRows.length > 0 ? 1 : 0);
  if (perPoll === 0) return { status: 'failed', reason: '確かめられるアイテムがありません(商品ページのURLか、一覧から探す商品名が必要です)', cartTouched: false };
  const interval = itemsInterval(policy, perPoll);
  const maxInFlight = Math.max(1, policy.maxInFlight ?? 1);
  const cardOk = d.listingCard === true && product.maxPrice === null;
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
  const get = async (url: string, accept: string): Promise<Response> => {
    const init: RequestInit = { credentials: 'same-origin', cache: 'no-store', headers: { Accept: accept } };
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
    return { path, title: typeof t === 'string' ? t : fallbackTitle, variants, limit };
  };

  /** 一覧ページを読み、アイテムごとに、商品名に合う商品のパス(詳細を商品名に含むものを先に)と、一覧の枠のボタンを返す */
  const searchListing = async (): Promise<{ perRow: Map<number, { path: string; title: string }[]>; cards: Map<string, { id: number; enabled: boolean }> }> => {
    const u = new URL(base.toString());
    if (section) u.searchParams.set('section_id', section);
    const res = await get(mark(u.toString()), 'text/html');
    if (!res.ok) throw new Error(`一覧 HTTP ${res.status}`);
    const doc = d.parseHtml(await res.text());
    const links = d.adapter.parse(doc, base).links ?? [];
    let cards = new Map<string, { id: number; enabled: boolean }>();
    if (cardOk) {
      try {
        cards = listingCards(doc);
      } catch {
        cards = new Map();
      }
    }
    const perRow = new Map<number, { path: string; title: string }[]>();
    // カタログの種類IDと同じ種類IDの「カートに追加」がある枠(= その商品)。商品名の書き方が違っても見つかる
    const byId = new Map<number, string>();
    for (const [h, c] of cards) if (!byId.has(c.id)) byId.set(c.id, h);
    for (const r of searchRows) {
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
    return { perRow, cards };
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
  const decide = async (cands: Map<string, Cand>, perRow: Map<number, { path: string; title: string }[]>, cards: Map<string, { id: number; enabled: boolean }>): Promise<FastResult | null> => {
    const picks: Pick[] = [];
    const notes: string[] = [];
    /** アイテムごとの状態(v1.6.1): 買える / 売り切れ / 未陳列(一覧に出ていない) / 在庫不明(出ているが、在庫を読めない) */
    const state = new Map<number, string>();
    for (const r of rows) {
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
    // 同じ種類はまとめる。同じ商品の合計が購入上限を超えないように減らす(上のアイテムを優先)
    const lines: { id: number; qty: number; name: string }[] = [];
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
    const stateText = rows.map((r) => `${r.no}:${state.get(r.no) ?? '-'}`).join(' ');
    const sig = `${picks.map((p) => `${p.row.no}:${p.v.id}`).join(',')}|${notes.length}|${stateText}`;
    if (sig !== lastSig) {
      lastSig = sig;
      log(`買えるアイテム ${picks.length}/${rows.length}・状態 ${stateText}${notes.length > 0 ? `・${notes.join('・')}` : ''}`);
    }
    if (lines.length === 0) {
      if (picks.length === 0 && notes.some((n) => n.includes('上限(') && n.includes('円'))) {
        const allPrice = rows.every((r) => notes.some((n) => n.startsWith(`${r.no}つ目: 価格(`)));
        if (allPrice) return { status: 'stopped', code: 'price_exceeded', reason: '買えるアイテムが、すべて価格の上限を超えています' };
      }
      return null;
    }
    if (!d.directCheckout || !d.adapter.directCheckoutUrl) {
      return { status: 'failed', reason: '複数のアイテムは、チェックアウトを直接開く方法でだけ進めます(このお店・設定では使えません)', cartTouched: false };
    }
    if (lines.some((l) => !Number.isSafeInteger(l.id) || l.id <= 0 || !Number.isSafeInteger(l.qty) || l.qty < 1)) {
      return { status: 'failed', reason: '種類IDか数量が正しくありません', cartTouched: false };
    }
    const detectedAt = d.now();
    if (d.canProceed && !(await d.canProceed())) return { status: 'failed', reason: '実行が止められた(または商品が無効)ため、進みませんでした', cartTouched: false };
    const label = lines.map((l) => `${l.name}×${l.qty}`).join('、');
    progress(`見つけました。チェックアウトを直接開きます(${lines.length}点: ${label.slice(0, 40)})`);
    await d.markAttempt(true, `高速(複数): チェックアウトを直接開く(${label.slice(0, 120)})`);
    const missing = rows.filter((r) => !picks.some((p) => p.row === r)).map((r) => `${r.no}(${state.get(r.no) === '買える' ? '上限・価格' : (state.get(r.no) ?? '-')})`);
    log(`チェックアウトを直接開く: ${lines.map((l) => `種類ID ${l.id}×${l.qty}`).join('、')}(カートのリンク)${missing.length > 0 ? `・入れなかったアイテム: ${missing.join(',')}` : ''}`);
    return {
      status: 'direct',
      url: `${origin}/cart/${lines.map((l) => `${l.id}:${l.qty}`).join(',')}`,
      label,
      price: picks.reduce((s, p) => s + (p.v.price ?? 0) * p.qty, 0),
      elapsedMs: d.now() - since,
      polls,
      detectedAt,
    };
  };

  const pollOnce = async (): Promise<FastResult | null> => {
    try {
      const listingP = searchRows.length > 0 ? searchListing() : Promise.resolve({ perRow: new Map<number, { path: string; title: string }[]>(), cards: new Map<string, { id: number; enabled: boolean }>() });
      const fixedP = Promise.all(fixedPaths.map((p) => readProduct(p, '')));
      listingP.catch(() => undefined);
      fixedP.catch(() => undefined);
      const [listing, fixed] = await Promise.all([listingP, fixedP]);
      if (final) return null;
      const cands = new Map<string, Cand>();
      for (const c of fixed) if (c) cands.set(c.path, c);
      // 一覧で見つけた商品のうち、枠のボタンで足りないものの商品データを読む(アイテムごとの上位から。合計6件まで)
      const want: { path: string; title: string }[] = [];
      for (const r of searchRows) {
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
      const found = searchRows.filter((r) => (listing.perRow.get(r.no) ?? []).length > 0).length;
      seen = `商品データ${cands.size}件を確認${searchRows.length > 0 ? `・一覧で見つかったアイテム${found}/${searchRows.length}` : ''}`;
      const run = chain.then(() => (final ? null : decide(cands, listing.perRow, listing.cards)));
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
