// @vitest-environment jsdom
// 初回商品の範囲「一覧の全商品」(firstScope: 'all')。
// 模擬の通信だけで確かめる(本物のお店には接続しない)。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChiikawaAdapter } from '../../src/adapters/chiikawa';
import { FAST_POLICY as MJ_FAST, MellojoyAdapter, RELOAD_POLICY, resetMellojoyState } from '../../src/adapters/mellojoy';
import { Controller, type Bridge } from '../../src/content/controller';
import { runFastItems, type ItemsOpts } from '../../src/content/fastitems';
import type { FastDeps } from '../../src/content/fastpath';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import type { Product } from '../../src/types';
import type { CtxResponse } from '../../src/types/messages';
import { makeService } from './helpers';
import { validateProduct } from '../../src/core/validation';
import { preflight } from '../../src/core/diagnose';
import { freeProduct } from '../../src/core/tier';
import { itemsOf } from '../../src/content/fastitems';


const ORIGIN = 'https://www.mellojoyjapan.com';
// ちょうどの分から30秒ずらす(Controller は確認を遅らせない)
const SALE = new Date('2026-12-18T03:00:30Z').getTime();
const A = 1001; // 1つ目のアイテム(タロ芋スフレ)
const B = 1002; // 2つ目(極み・鮨)
const C = 1003; // 3つ目(バター。遅れて一覧に出る)
const FOREIGN = 9999; // 登録していない商品
const QUEUE_URL = `${ORIGIN}/checkouts/cn/abc/ja-jp/throttle`;

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const html = (b: string) => new Response(b, { status: 200, headers: { 'Content-Type': 'text/html' } });
const card = (h: string, title: string, id: number, enabled = true) =>
  `<li class="card"><a href="/products/${h}">${title}</a><form action="/cart/add" method="post"><input type="hidden" name="id" value="${id}"><button type="submit" name="add"${enabled ? '' : ' disabled'}>カートに追加</button></form></li>`;
const OLD = card('stocking', 'クリスマス ストッキング【Z095】', 111);
const listing = (...cards: string[]) => `<ul>${[OLD, ...cards].join('')}</ul>`;
const CARD_A = card('taro', 'ムースクリーム——タロ芋スフレ【Z072-12】', A);
const CARD_B = card('sushi', 'ムースクリーム - メロジョイ極み・鮨【A039】', B);
const CARD_C = card('butter', 'もちもちもち -バター【Z002】', C);
const cartOf = (...rows: [number, number][]) => json({ items: rows.map(([id, q]) => ({ variant_id: id, quantity: q })) });

const ITEMS: Product['items'] = [
  { keyword: 'タロ芋スフレ', detail: [], quantity: 2, variantId: A },
  { keyword: '極み・鮨', detail: [], quantity: 1, variantId: B },
  { keyword: 'バター', detail: [], quantity: 1, variantId: C },
];
const product = (items: Product['items'] = ITEMS): Product => ({
  id: 'p1',
  name: 'タロ芋スフレ ほか2件',
  url: `${ORIGIN}/`,
  quantity: items![0]!.quantity,
  maxPrice: null,
  enabled: true,
  titleKeyword: items![0]!.keyword,
  variantId: items![0]!.variantId!,
  items,
});

type Route = (url: string, init: RequestInit | undefined, n: number) => Response | Promise<Response>;
function rig(route: Route, canProceed?: () => Promise<boolean>) {
  let clock = SALE;
  const calls: { path: string; at: number; body?: unknown }[] = [];
  const logs: string[] = [];
  const attempts: boolean[] = [];
  let lists = 0;
  const deps: FastDeps = {
    fetch: async (url, init) => {
      const u = url.replace(/[?&]_sa=\d+/, '');
      calls.push({ path: u.replace(ORIGIN, ''), at: clock, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      clock += 70;
      if (u === `${ORIGIN}/`) lists++;
      return route(u, init, lists);
    },
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    parseHtml: (h) => new DOMParser().parseFromString(h, 'text/html'),
    adapter: MellojoyAdapter,
    shouldContinue: () => true,
    markAttempt: async (a) => void attempts.push(a),
    log: (m) => void logs.push(m),
    directCheckout: true,
    bustCache: true,
    listingCard: true,
    ...(canProceed ? { canProceed } : {}),
  };
  return { deps, calls, logs, attempts, posts: () => calls.filter((c) => c.path === '/cart/update.js') };
}

const POLICY = { ...MJ_FAST, maxInFlight: 1, startDelayMs: 0 };
const QPOLICY = { windowMs: RELOAD_POLICY.windowMs, intervalMs: RELOAD_POLICY.intervalMs, maxInFlight: 1 };
const OLD_ID = 111;
const OLD_SOLD = card('stocking', 'クリスマス ストッキング【Z095】', OLD_ID, false);
const OTHER = card('mug', 'マグカップ【M001】', 222);
const jsonP = (title: string, v: { id: number; price: number; available?: boolean }[]) => json({ title, variants: v.map((x) => ({ id: x.id, price: x.price * 100, available: x.available ?? true, title: 'Default Title' })) });
const single = (extra: Partial<Product> = {}): Product => ({ id: 'p1', name: 'タロ芋スフレ', url: `${ORIGIN}/`, quantity: 1, maxPrice: null, enabled: true, titleKeyword: 'タロ芋スフレ', firstScope: 'all', ...extra });

describe('初回商品の範囲: 一覧の全商品(最初の購入)', () => {
  it('希望品が一覧に無く、以前からの掲載品が買える: その1種類を1個だけ、カートのリンクで開く。商品データは読まない(一覧の1回だけ)', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing()) : new Response('', { status: 404 })));
    const res = await runFastItems(single(), SALE, POLICY, r.deps, '高速', { mode: 'cart', anyFirst: true });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${OLD_ID}:1`, rows: [], provisional: { id: OLD_ID } });
    expect(r.calls.map((c) => c.path)).toEqual(['/']);
    expect(r.logs.join('\n')).toContain('希望外の仮の商品');
  });

  it('既定(希望商品のみ)では、同じ一覧でも買わない', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing()) : new Response('', { status: 404 })));
    const res = await runFastItems(single(), SALE, POLICY, r.deps, '高速', { mode: 'cart' });
    expect(res.status).toBe('timeout');
    expect(r.attempts).toEqual([]);
  });

  it('旧設定・anyFirst なしの複数アイテムは、従来どおり(売り切れ・未陳列のものは買わない)', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing(OTHER)) : new Response('', { status: 404 })));
    expect((await runFastItems(product(), SALE, POLICY, r.deps, '高速', { mode: 'cart' })).status).toBe('timeout');
  });

  it('link モードでは、anyFirst を指定しても使わない(従来の動きだけ)', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing()) : new Response('', { status: 404 })));
    expect((await runFastItems(single(), SALE, POLICY, r.deps, '高速', { mode: 'link', anyFirst: true })).status).toBe('timeout');
  });

  it('希望品と希望外が同時に買えるなら、希望品が先(希望外は買わない)', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing(CARD_A)) : new Response('', { status: 404 })));
    const res = await runFastItems(single({ quantity: 2 }), SALE, POLICY, r.deps, '高速', { mode: 'cart', anyFirst: true });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${A}:1`, partial: { 1: A } });
    expect((res as { provisional?: unknown }).provisional).toBeUndefined();
  });

  it('売り切れ(押せない枠)は飛ばし、一覧の順で最初に買える1種類だけ選ぶ(1個)', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(`<ul>${OLD_SOLD}${OTHER}${CARD_B}</ul>`) : new Response('', { status: 404 })));
    const res = await runFastItems(single({ quantity: 3 }), SALE, POLICY, r.deps, '高速', { mode: 'cart', anyFirst: true });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/222:1` });
  });

  it('買えるものが一覧に1つも無ければ、買わずに時間切れ', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(`<ul>${OLD_SOLD}</ul>`) : new Response('', { status: 404 })));
    expect((await runFastItems(single(), SALE, POLICY, r.deps, '高速', { mode: 'cart', anyFirst: true })).status).toBe('timeout');
    expect(r.attempts).toEqual([]);
  });

  it('価格上限: 上限以内と確かめられた種類だけ。超える・読めない商品は選ばない。確かめる読み込みは最大3件で、同じ商品は読み直さない', async () => {
    const reads: string[] = [];
    const r = rig((u) => {
      if (u === `${ORIGIN}/`) return html(`<ul>${OLD}${OTHER}${card('c3', '商品3', 333)}${card('c4', '商品4', 444)}${card('c5', '商品5', 555)}</ul>`);
      reads.push(u);
      if (u.endsWith('/products/stocking.js')) return jsonP('ストッキング', [{ id: OLD_ID, price: 5000 }]); // 上限超え
      if (u.endsWith('/products/mug.js')) return new Response('', { status: 500 }); // 読めない
      if (u.endsWith('/products/c3.js')) return jsonP('商品3', [{ id: 333, price: 800 }]);
      return new Response('', { status: 404 });
    });
    const res = await runFastItems(single({ maxPrice: 1000 }), SALE, POLICY, r.deps, '高速', { mode: 'cart', anyFirst: true });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/333:1`, provisional: { id: 333 } });
    expect(reads.length).toBe(3);
  });

  it('価格上限があり、確かめられる商品が無ければ買わない(読み込みは3件まで・繰り返さない)', async () => {
    const reads: string[] = [];
    const r = rig((u) => {
      if (u === `${ORIGIN}/`) return html(`<ul>${OLD}${OTHER}${card('c3', '商品3', 333)}${card('c4', '商品4', 444)}</ul>`);
      reads.push(u);
      return jsonP('高い', [{ id: OLD_ID, price: 9000 }, { id: 222, price: 9000 }, { id: 333, price: 9000 }]);
    });
    expect((await runFastItems(single({ maxPrice: 1000 }), SALE, POLICY, r.deps, '高速', { mode: 'cart', anyFirst: true })).status).toBe('timeout');
    expect(reads.length).toBe(3);
    expect(r.attempts).toEqual([]);
  });

  it('希望品が価格上限で入れられないとき、その希望品を希望外として買わない', async () => {
    const r = rig((u) => {
      if (u === `${ORIGIN}/`) return html(listing(CARD_A));
      if (u.endsWith('/products/taro.js')) return jsonP('タロ芋スフレ', [{ id: A, price: 9000 }]);
      if (u.endsWith('/products/stocking.js')) return jsonP('ストッキング', [{ id: OLD_ID, price: 500 }]);
      return new Response('', { status: 404 });
    });
    const res = await runFastItems(single({ maxPrice: 1000 }), SALE, POLICY, r.deps, '高速', { mode: 'cart', anyFirst: true });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${OLD_ID}:1` });
  });

  it('アクセス制限(429)は避けずに止まる', async () => {
    const r = rig(() => new Response('', { status: 429 }));
    expect(await runFastItems(single(), SALE, POLICY, r.deps, '高速', { mode: 'cart', anyFirst: true })).toMatchObject({ status: 'stopped', code: 'access_restricted' });
  });

  it('実行が止められていたら進まない(canProceed が false)', async () => {
    const r = rig((u) => html(listing()), async () => false);
    expect(await runFastItems(single(), SALE, POLICY, r.deps, '高速', { mode: 'cart', anyFirst: true })).toMatchObject({ status: 'failed' });
    expect(r.attempts).toEqual([]);
  });

  it('複数アイテムでも、希望の全部が買えないとき、一覧の1種類を1個だけ(本命・予備は従来どおり。予備は本命が明確に売り切れのときだけ)', async () => {
    const items: Product['items'] = [
      { keyword: 'タロ芋スフレ', detail: [], quantity: 1, variantId: A },
      { keyword: '極み・鮨', detail: [], quantity: 1, variantId: B, backup: true },
    ];
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing(OTHER)) : new Response('', { status: 404 })));
    const res = await runFastItems({ ...product(items), firstScope: 'all' }, SALE, POLICY, r.deps, '高速', { mode: 'cart', anyFirst: true });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/111:1`, rows: [] });
  });
});

describe('初回商品の範囲: 仮の商品を、順番待ちの間に希望品へ入れ替える', () => {
  const opts = (extra: Partial<ItemsOpts> = {}): ItemsOpts => ({ mode: 'queue', skipRows: [], addedQty: {}, doneQty: {}, provisional: { id: OLD_ID }, ...extra });
  const cartRoute = (items: [number, number][], after: [number, number][]) => (u: string, init?: RequestInit) => {
    if (u === `${ORIGIN}/`) return html(listing(CARD_A));
    if (u.endsWith('/cart.js')) return cartOf(...items);
    if (u.endsWith('/cart/update.js')) return cartOf(...after);
    void init;
    throw new Error(`想定外の通信: ${u}`);
  };

  it('希望品が買える: 仮の商品のツールが足した1個だけを0にして、希望品を入れる。希望品の1個を差し引くのではなく、仮の1個を外す', async () => {
    const removed = vi.fn();
    const r = rig(cartRoute([[OLD_ID, 1]], [[A, 1]]));
    const res = await runFastItems(single(), SALE, QPOLICY, r.deps, '順番待ちの間', opts({ onProvisionalRemoved: removed }));
    expect(res).toMatchObject({ status: 'added', rows: [1], provisionalRemoved: true });
    expect(r.posts().map((p) => p.body)).toEqual([{ updates: { [A]: 1, [OLD_ID]: 0 } }]);
    expect(removed).toHaveBeenCalledTimes(1);
  });

  it('カートに元から仮の商品と同じものが1個あった(合計2個)ときは、ツールが足した1個だけ外す(1個は残す)', async () => {
    const r = rig(cartRoute([[OLD_ID, 2], [FOREIGN, 1]], [[OLD_ID, 1], [FOREIGN, 1], [A, 1]]));
    const res = await runFastItems(single(), SALE, QPOLICY, r.deps, '順番待ちの間', opts());
    expect(r.posts().map((p) => p.body)).toEqual([{ updates: { [A]: 1, [OLD_ID]: 1 } }]); // 他の品(FOREIGN)は送らない
    expect(res.status).toBe('failed'); // 登録していない商品(FOREIGN)があるので、開き直さずに止まる
  });

  it('カートを読めない・仮の商品が見つからない: 何も変えずに止まる', async () => {
    const a = rig((u) => (u === `${ORIGIN}/` ? html(listing(CARD_A)) : new Response('', { status: 500 })));
    expect(await runFastItems(single(), SALE, QPOLICY, a.deps, '順番待ちの間', opts())).toMatchObject({ status: 'stopped', code: 'product_mismatch' });
    expect(a.posts()).toHaveLength(0);
    const b = rig(cartRoute([[FOREIGN, 1]], []));
    expect(await runFastItems(single(), SALE, QPOLICY, b.deps, '順番待ちの間', opts())).toMatchObject({ status: 'stopped', code: 'product_mismatch' });
    expect(b.posts()).toHaveLength(0);
  });

  it('仮の商品と希望品が同じ種類: 自動では変えない', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing(CARD_A)) : cartOf([A, 1])));
    expect(await runFastItems(single(), SALE, QPOLICY, r.deps, '順番待ちの間', opts({ provisional: { id: A } }))).toMatchObject({ status: 'stopped' });
    expect(r.posts()).toHaveLength(0);
  });

  it('外したあとの個数が想定と違えば、止まる(成功扱いにしない)', async () => {
    const r = rig(cartRoute([[OLD_ID, 1]], [[OLD_ID, 1], [A, 1]]));
    expect(await runFastItems(single(), SALE, QPOLICY, r.deps, '順番待ちの間', opts())).toMatchObject({ status: 'stopped', code: 'product_mismatch' });
  });

  it('希望品が買えない間は、カートを読みも変えもしない(時間切れ)', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing(OTHER)) : cartOf([OLD_ID, 1])));
    expect((await runFastItems(single(), SALE, QPOLICY, r.deps, '順番待ちの間', opts())).status).toBe('timeout');
    expect(r.calls.some((c) => c.path === '/cart.js' || c.path === '/cart/update.js')).toBe(false);
  });

  it('希望品が1種類も入らない(422)なら、仮の商品は触らない', async () => {
    const r = rig((u) => {
      if (u === `${ORIGIN}/`) return html(listing(CARD_A));
      if (u.endsWith('/cart.js')) return cartOf([OLD_ID, 1]);
      return json({ description: '在庫切れ' }, 422);
    });
    const res = await runFastItems(single(), SALE, QPOLICY, r.deps, '順番待ちの間', opts());
    expect(res.status).toBe('failed');
  });
});

describe('初回商品の範囲: 設定・診断・保存', () => {
  it('itemsOf: 一覧の全商品の単品は1行として扱う。既定(希望商品のみ)は従来どおり単品扱いにしない', () => {
    expect(itemsOf(single())).toHaveLength(1);
    expect(itemsOf(single({ firstScope: 'wanted' }))).toBeNull();
    const { firstScope: _f, ...old } = single();
    void _f;
    expect(itemsOf(old as Product)).toBeNull();
  });

  it('検証: 商品ページのURL・未対応のお店・商品名なしでは「一覧の全商品」にできない。旧設定は問題なし', () => {
    expect(validateProduct(single(), [], 'x').ok).toBe(true);
    expect(validateProduct(single({ url: `${ORIGIN}/products/taro` }), [], 'x').errors['firstScope']).toContain('トップページ');
    expect(validateProduct(single({ titleKeyword: '' }), [], 'x').ok).toBe(false);
    expect(validateProduct(single({ url: 'https://example.com/', firstScope: 'all' }), [], 'x').errors['firstScope']).toContain('使えません');
    const { firstScope: _f, ...old } = single();
    void _f;
    expect(validateProduct(old as Product, [], 'x').ok).toBe(true);
  });

  it('販売前の診断: 一覧の全商品のとき、希望外の可能性を注意として明示する。既定は OK', () => {
    const base = { now: SALE, settings: { ...DEFAULT_SETTINGS, autoPurchase: true }, run: null, flow: null };
    const a = preflight({ ...base, product: single() }).find((c) => c.id === 'firstScope')!;
    expect(a.level).toBe('warn');
    expect(a.detail).toContain('希望外');
    expect(a.detail).toContain('保証されません');
    expect(preflight({ ...base, product: single({ firstScope: 'wanted' }) }).find((c) => c.id === 'firstScope')!.level).toBe('ok');
  });

  it('無料版の実行設定には、一覧の全商品は引き継がれない', () => {
    expect(freeProduct(single()).firstScope).toBeUndefined();
  });
});

// ------------------------------------------------------------------ Controller
function bridgeFor(service: ReturnType<typeof makeService>['service']): Bridge {
  const call = async <T,>(req: Parameters<typeof service.handle>[0]) => {
    const r = await service.handle(req);
    return r.ok ? (r.data as T) : null;
  };
  return {
    ctx: async () => (await call<CtxResponse>({ t: 'ctx' })) as CtxResponse,
    flow: (patch, status, log) => call({ t: 'flow', patch, ...(status ? { status } : {}), ...(log ? { log } : {}) }),
    notify: async (key, title, message, kind, markT5) => (await call<boolean>({ t: 'notify', key, title, message, kind, ...(markT5 ? { markT5 } : {}) })) ?? false,
    halt: async (code, reason) => void (await call({ t: 'halt', code, reason })),
  };
}

describe('初回商品の範囲: Controller(模擬のお店)', () => {
  beforeEach(() => {
    resetMellojoyState();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(SALE + 100);
  });
  afterEach(() => {
    vi.useRealTimers();
    document.documentElement.innerHTML = '<head></head><body></body>';
  });

  async function setup(prod: Product, opt: { shown: () => string[]; startCart?: [number, number][] }) {
    const ctx = makeService();
    await ctx.store.setProduct(prod);
    await ctx.store.setSettings({ ...DEFAULT_SETTINGS, autoPurchase: true });
    await ctx.service.handle({ t: 'start', mode: 'live' });
    await ctx.store.patchRun({ lastSaleAt: SALE });
    document.documentElement.innerHTML = `<head></head><body>${listing()}</body>`;
    const m = new Map<string, string>();
    const storage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    const navigate = vi.fn();
    const cart = new Map<number, number>(opt.startCart ?? []);
    const posts: unknown[] = [];
    const f = vi.fn(async (u: string, init?: RequestInit) => {
      const x = u.replace(/[?&]_sa=\d+/, '').replace(/\?section_id=[^&]*/, '');
      if (x === `${ORIGIN}/`) return html(listing(...opt.shown()));
      if (x.endsWith('/cart/update.js')) {
        const body = JSON.parse(String(init?.body)) as { updates: Record<string, number> };
        posts.push(body);
        for (const [k, v] of Object.entries(body.updates)) cart.set(Number(k), v);
        return cartOf(...[...cart.entries()].filter(([, q]) => q > 0));
      }
      if (x.endsWith('/cart.js')) return cartOf(...cart.entries());
      return new Response('', { status: 404 });
    });
    const at = (href: string) => new Controller({ adapter: MellojoyAdapter, doc: document, href: () => href, bridge: bridgeFor(ctx.service), navigate, pollMs: 0, storage, fetch: f });
    return { ...ctx, at, navigate, f, posts, cart };
  }
  const events = async (s: Awaited<ReturnType<typeof setup>>) => (await s.store.getLogs()).map((l) => l.event).join('\n');
  const queuePage = () => void (document.documentElement.innerHTML = '<head></head><body><p>ただいま混み合っています</p></body>');

  it('希望品が無く、掲載品を仮に1個で開く → 順番待ちで希望品が出たら、仮の1個だけ外して希望品に入れ替え、チェックアウトを開き直す', async () => {
    let shown: string[] = [];
    const s = await setup(single(), { shown: () => shown, startCart: [[OLD_ID, 1]] });
    const c1 = s.at(`${ORIGIN}/`);
    await c1.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.navigate).toHaveBeenCalledWith(`${ORIGIN}/cart/${OLD_ID}:1`);
    expect(await events(s)).toContain('希望外の仮の商品');
    c1.stop();

    queuePage();
    const c2 = s.at(QUEUE_URL);
    await c2.start();
    await vi.advanceTimersByTimeAsync(4500);
    expect(s.posts).toHaveLength(0); // 希望品がまだ
    shown = [CARD_A];
    await vi.advanceTimersByTimeAsync(4500);
    expect(s.posts).toEqual([{ updates: { [A]: 1, [OLD_ID]: 0 } }]);
    expect([...s.cart.entries()].filter(([, q]) => q > 0)).toEqual([[A, 1]]);
    expect(s.navigate).toHaveBeenLastCalledWith(`${ORIGIN}/checkout`);
    expect(await events(s)).toContain('ツールが足した1個だけを外しました');
    c2.stop();

    // 外したあとは、決済の画面になっても止めない(仮の記録が消えている)
    document.documentElement.innerHTML = '<head></head><body><h1>お支払い</h1></body>';
    const c3 = s.at(`${ORIGIN}/checkouts/cn/abc/ja-jp`);
    await c3.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect((await s.store.getFlow())!.stopCode).toBeNull();
    expect(await events(s)).toContain('支払い画面へ引き渡し');
    c3.stop();
  });

  it('待機なしで、希望外のまま決済の画面になったら、手動確認で止まる(成功扱いにしない・何も操作しない)', async () => {
    const s = await setup(single(), { shown: () => [], startCart: [[OLD_ID, 1]] });
    const c1 = s.at(`${ORIGIN}/`);
    await c1.start();
    await vi.advanceTimersByTimeAsync(1000);
    c1.stop();
    document.documentElement.innerHTML = '<head></head><body><h1>お支払い</h1></body>';
    const c2 = s.at(`${ORIGIN}/checkouts/cn/abc/ja-jp`);
    await c2.start();
    await vi.advanceTimersByTimeAsync(3000);
    const flow = (await s.store.getFlow())!;
    expect(flow.stopCode).toBe('product_mismatch');
    expect(flow.step).not.toBe('done');
    const logs = await events(s);
    expect(logs).toContain('購入の成功ではありません');
    expect(logs).not.toContain('支払い画面へ引き渡し');
    expect(s.posts).toHaveLength(0);
    c2.stop();
  });

  it('既定(希望商品のみ)の旧設定は、同じ一覧でも何も買わない', async () => {
    const { firstScope: _f, ...old } = single();
    void _f;
    const s = await setup(old as Product, { shown: () => [] });
    const c1 = s.at(`${ORIGIN}/`);
    await c1.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.navigate).not.toHaveBeenCalled();
    expect(s.posts).toHaveLength(0);
    c1.stop();
  });
});
