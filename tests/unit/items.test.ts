// @vitest-environment jsdom
// 複数のアイテム(2026-12-12)。模擬通信だけで確かめる(本物のお店には接続しない)。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChiikawaAdapter, FAST_POLICY as CK_FAST } from '../../src/adapters/chiikawa';
import { FAST_POLICY as MJ_FAST, MellojoyAdapter } from '../../src/adapters/mellojoy';
import { Controller, type Bridge } from '../../src/content/controller';
import { itemsInterval, runFastItems } from '../../src/content/fastitems';
import type { FastDeps } from '../../src/content/fastpath';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import { validateItems, validateProduct } from '../../src/core/validation';
import type { Product } from '../../src/types';
import type { CtxResponse } from '../../src/types/messages';
import { makeService } from './helpers';

const CK = 'https://chiikawamarket.jp';
const MJ = 'https://www.mellojoyjapan.com';
const SALE = new Date('2026-12-18T02:00:00Z').getTime();
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const html = (s: string) => new Response(s, { status: 200, headers: { 'Content-Type': 'text/html' } });
const v = (id: number, title: string, available: boolean, price = 77000) => ({ id, title, public_title: title, option1: title, available, price });
const pj = (title: string, variants: unknown[], tags: string[] = []) => ({ title, tags, variants });

type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;
function rig(route: Route, adapter = ChiikawaAdapter) {
  let clock = SALE;
  const calls: { url: string; at: number }[] = [];
  const logs: string[] = [];
  const attempts: boolean[] = [];
  const deps: FastDeps = {
    fetch: async (url, init) => {
      calls.push({ url: url.replace(/[?&]_sa=\d+/, ''), at: clock });
      clock += 70;
      return route(url.replace(/[?&]_sa=\d+/, ''), init);
    },
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    parseHtml: (h) => new DOMParser().parseFromString(h, 'text/html'),
    adapter,
    shouldContinue: () => true,
    markAttempt: async (a) => void attempts.push(a),
    log: (m) => void logs.push(m),
    directCheckout: true,
    bustCache: true,
    listingCard: true,
  };
  return { deps, calls, logs, attempts };
}

const ckProduct = (items: Product['items'], extra: Partial<Product> = {}): Product => ({
  id: 'p1',
  name: 'ハロウィン',
  url: items?.[0]?.url ?? `${CK}/`,
  quantity: items?.[0]?.quantity ?? 1,
  maxPrice: null,
  enabled: true,
  items,
  ...extra,
});

describe('複数のアイテム: 設定の確認', () => {
  it('2つ以上・10個まで。個数は1〜99。商品名か商品ページのURLが必要', () => {
    const ok = [
      { keyword: 'ハロウィン', detail: ['うさぎ'], quantity: 1 },
      { keyword: 'ハロウィン', detail: ['ハチワレ'], quantity: 2 },
    ];
    expect(validateItems(ok, `${MJ}/`)).toBeNull();
    expect(validateItems([ok[0]!], `${MJ}/`)).toContain('2つ以上');
    expect(validateItems(Array.from({ length: 11 }, () => ok[0]!), `${MJ}/`)).toContain('10個まで');
    expect(validateItems([ok[0]!, { ...ok[1]!, quantity: 0 }], `${MJ}/`)).toContain('2つ目のアイテム: 個数');
    expect(validateItems([ok[0]!, { keyword: '', detail: [], quantity: 1 }], `${MJ}/`)).toContain('商品名か、商品ページのURL');
  });

  it('商品ページのURLは、同じお店の商品ページだけ', () => {
    const a = { keyword: '', detail: [], quantity: 1, url: `${MJ}/products/a` };
    expect(validateItems([a, { ...a, url: `${CK}/products/x` }], `${MJ}/`)).toContain('上で登録したお店');
    expect(validateItems([a, { ...a, url: `${MJ}/collections/all` }], `${MJ}/`)).toContain('商品ページのURLを入れてください');
  });

  it('ちいかわマーケット(一覧を読まないお店)は、どのアイテムにも商品ページのURLが必要', () => {
    const a = { keyword: '', detail: [], quantity: 1, url: `${CK}/products/111` };
    expect(validateItems([a, { ...a, url: `${CK}/collections/20261218/products/222` }], a.url)).toBeNull();
    expect(validateItems([a, { keyword: 'マスコット', detail: [], quantity: 1 }], a.url)).toContain('どのアイテムにも商品ページのURL');
  });

  it('validateProduct からも確かめる(エラーは items に出る)', () => {
    const r = validateProduct({ id: 'p1', name: 'x', url: `${CK}/products/111`, quantity: 1, maxPrice: null, items: [{ keyword: '', detail: [], quantity: 1, url: `${CK}/products/111` }, { keyword: 'a', detail: [], quantity: 1 }] }, []);
    expect(r.ok).toBe(false);
    expect(r.errors['items']).toContain('2つ目のアイテム');
  });
});

describe('複数のアイテム: ちいかわマーケット(商品データだけ)', () => {
  const items = [
    { keyword: '', detail: [], quantity: 2, url: `${CK}/products/111` },
    { keyword: '', detail: [], quantity: 1, url: `${CK}/collections/20261218/products/222` },
    { keyword: '', detail: [], quantity: 1, url: `${CK}/products/333` },
  ];

  it('全体の通信の量はアイテム1つのときと同じ(3アイテムなら、約1.5秒おき)。買えるものだけをまとめて、1つのチェックアウトで開く。上限まで減らす', async () => {
    let round = 0;
    const r = rig((url) => {
      if (url.endsWith('/products/111.js')) round++;
      const on = round >= 2;
      if (url.endsWith('/products/111.js')) return json(pj('マスコット(うさぎ)', [v(11, 'Default Title', on)], ['1個/1会計']));
      if (url.endsWith('/products/222.js')) return json(pj('マスコット(ハチワレ)', [v(22, 'Default Title', false)]));
      if (url.endsWith('/products/333.js')) return json(pj('キーホルダー', [v(33, 'Default Title', on)]));
      throw new Error(`想定外の通信: ${url}`);
    });
    const res = await runFastItems(ckProduct(items), SALE, CK_FAST, r.deps);
    expect(res).toMatchObject({ status: 'direct', url: `${CK}/cart/11:1,33:1`, polls: 2 });
    expect(r.calls.map((c) => c.url.replace(CK, ''))).toEqual(['/products/111.js', '/products/222.js', '/products/333.js', '/products/111.js', '/products/222.js', '/products/333.js']);
    expect(r.calls[3]!.at - r.calls[0]!.at).toBeGreaterThanOrEqual(1500);
    expect(itemsInterval(CK_FAST, 3)).toBe(1500);
    const logs = r.logs.join('\n');
    expect(logs).toContain('1つ目: お店の購入上限(1会計1個)のため、2個 → 1個');
    expect(logs).toContain('入れなかったアイテム: 2');
    expect(r.attempts).toEqual([true]);
  });

  it('20秒で、確認は約14回(1秒に約2回の読み込み)', async () => {
    const r = rig(() => json(pj('x', [v(1, 'Default Title', false)])));
    const res = await runFastItems(ckProduct(items), SALE, CK_FAST, r.deps);
    expect(res.status).toBe('timeout');
    expect(r.calls.length / 20).toBeLessThanOrEqual(2.2);
  });

  it('アクセス制限(429)になったら、避けずに止まる', async () => {
    const r = rig(() => new Response('', { status: 429 }));
    expect(await runFastItems(ckProduct(items), SALE, CK_FAST, r.deps)).toMatchObject({ status: 'stopped', code: 'access_restricted' });
  });
});

describe('複数のアイテム: Mellojoy(一覧ページから探す)', () => {
  const list = (cards: { path: string; title: string }[]) => `<ul>${cards.map((c) => `<li class="card"><a href="${c.path}">${c.title}</a></li>`).join('')}</ul>`;
  const product = (items: Product['items'], extra: Partial<Product> = {}): Product => ({ id: 'p1', name: 'x', url: `${MJ}/`, quantity: 1, maxPrice: null, enabled: true, titleKeyword: items![0]!.keyword, items, ...extra });

  it('詳細が「商品名に含まれる言葉」のとき(キャラクターごとに別の商品): 一覧1回+商品データで、それぞれの商品を選ぶ', async () => {
    const r = rig((url) => {
      if (url === `${MJ}/`) return html(list([{ path: '/products/h-hachi', title: 'ハロウィン マスコット(ハチワレ)' }, { path: '/products/h-usagi', title: 'ハロウィン マスコット(うさぎ)' }, { path: '/products/other', title: 'クリスマス(うさぎ)' }]));
      if (url.endsWith('/products/h-usagi.js')) return json(pj('ハロウィン マスコット(うさぎ)', [v(1, 'Default Title', true)]));
      if (url.endsWith('/products/h-hachi.js')) return json(pj('ハロウィン マスコット(ハチワレ)', [v(2, 'Default Title', true)]));
      throw new Error(`想定外の通信: ${url}`);
    }, MellojoyAdapter);
    const res = await runFastItems(
      product([
        { keyword: 'ハロウィン', detail: ['うさぎ'], quantity: 1 },
        { keyword: 'ハロウィン', detail: ['ハチワレ'], quantity: 2 },
      ]),
      SALE,
      MJ_FAST,
      { ...r.deps, listingCard: false },
    );
    expect(res).toMatchObject({ status: 'direct', url: `${MJ}/cart/1:1,2:2` });
    // 一覧ページは Mellojoy 版と同じ読み方(0.2秒ごと・同時3本まで)。重なった確認のぶんだけ読む
    expect(r.calls.filter((c) => c.url === `${MJ}/`).length).toBeLessThanOrEqual(3);
    expect(r.calls.some((c) => c.url.includes('/products/other'))).toBe(false);
  });

  it('詳細が「種類の名前」のとき(1つの商品の中の選択肢): 種類ごとに選び、同じ商品の合計は上限まで', async () => {
    const r = rig((url) => {
      if (url === `${MJ}/`) return html(list([{ path: '/products/h', title: 'ハロウィン マスコット' }]));
      return json(pj('ハロウィン マスコット', [v(1, 'うさぎ', true), v(2, 'ハチワレ', true), v(3, 'ちいかわ', false)], ['2個/1会計']));
    }, MellojoyAdapter);
    // Mellojoy のアダプターは上限を読まない。ここでは、ちいかわの読み方を借りて、上限のまとめ方を確かめる
    const deps = { ...r.deps, adapter: { ...MellojoyAdapter, maxPerOrderFromData: ChiikawaAdapter.maxPerOrderFromData } };
    const res = await runFastItems(
      product([
        { keyword: 'ハロウィン', detail: ['うさぎ'], quantity: 1 },
        { keyword: 'ハロウィン', detail: ['ちいかわ', 'ハチワレ'], quantity: 2 },
      ]),
      SALE,
      MJ_FAST,
      deps,
    );
    // ちいかわは売り切れ → ハチワレ。同じ商品の合計は上限2個まで(うさぎ1 + ハチワレ1)
    expect(res).toMatchObject({ status: 'direct', url: `${MJ}/cart/1:1,2:1` });
  });

  it('同じ種類を選んだアイテムは、1行にまとめる', async () => {
    const r = rig((url) => (url === `${MJ}/` ? html(list([{ path: '/products/h', title: 'ハロウィン' }])) : json(pj('ハロウィン', [v(5, 'A', true)]))), MellojoyAdapter);
    const res = await runFastItems(product([{ keyword: 'ハロウィン', detail: [], quantity: 1 }, { keyword: 'ハロウィン', detail: [], quantity: 2 }]), SALE, MJ_FAST, { ...r.deps, listingCard: false });
    expect(res).toMatchObject({ status: 'direct', url: `${MJ}/cart/5:3` });
  });

  it('価格の上限を超えるアイテムは入れない。全部が超えるなら止まる', async () => {
    const r = rig((url) => (url === `${MJ}/` ? html(list([{ path: '/products/a', title: '大福' }, { path: '/products/b', title: 'プリン' }])) : url.includes('/a.js') ? json(pj('大福', [v(1, 'A', true, 50000)])) : json(pj('プリン', [v(2, 'B', true, 900000)]))), MellojoyAdapter);
    const res = await runFastItems(product([{ keyword: '大福', detail: [], quantity: 1 }, { keyword: 'プリン', detail: [], quantity: 1 }], { maxPrice: 1000 }), SALE, MJ_FAST, { ...r.deps, listingCard: false });
    expect(res).toMatchObject({ status: 'direct', url: `${MJ}/cart/1:1` });
    const r2 = rig((url) => (url === `${MJ}/` ? html(list([{ path: '/products/b', title: 'プリン' }, { path: '/products/c', title: 'ゼリー' }])) : json(pj('x', [v(2, 'B', true, 900000)]))), MellojoyAdapter);
    const res2 = await runFastItems(product([{ keyword: 'プリン', detail: [], quantity: 1 }, { keyword: 'ゼリー', detail: [], quantity: 1 }], { maxPrice: 1000 }), SALE, MJ_FAST, { ...r2.deps, listingCard: false });
    expect(res2).toMatchObject({ status: 'stopped', code: 'price_exceeded' });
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

describe('複数のアイテム: Controller', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(SALE + 100);
    document.body.innerHTML = '<main><h1>x</h1><div class="btn-preopen">販売開始予定</div></main>';
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });
  const items = [
    { keyword: '', detail: [], quantity: 1, url: `${CK}/products/111` },
    { keyword: '', detail: [], quantity: 1, url: `${CK}/products/222` },
  ];
  async function setup(route: Route) {
    const ctx = makeService();
    await ctx.store.setProduct(ckProduct(items));
    await ctx.store.setSettings({ ...DEFAULT_SETTINGS, autoPurchase: true });
    await ctx.service.handle({ t: 'start', mode: 'live' });
    await ctx.store.patchRun({ lastSaleAt: SALE });
    const m = new Map<string, string>();
    const navigate = vi.fn();
    const f = vi.fn(async (u: string, i?: RequestInit) => route(u.replace(/[?&]_sa=\d+/, ''), i));
    const controller = new Controller({ adapter: ChiikawaAdapter, doc: document, href: () => `${CK}/products/111`, bridge: bridgeFor(ctx.service), navigate, pollMs: 0, storage: { getItem: (k) => m.get(k) ?? null, setItem: (k, v2) => void m.set(k, v2) }, fetch: f });
    return { ...ctx, controller, navigate, f };
  }

  it('買えたら、まとめて1つのチェックアウトを開く', async () => {
    const s = await setup((u) => (u.endsWith('/cart.js') ? json({ items: [] }) : json(pj('x', [v(u.includes('111') ? 11 : 22, 'Default Title', true)]))));
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(s.navigate).toHaveBeenCalledWith(`${CK}/cart/11:1,22:1`);
  });

  it('20秒のあとは約2秒おき(2アイテムなら約4秒おき)に2分まで確かめ、それでも買えなければ止まる(1つ目だけを買う動きにはしない)', async () => {
    const s = await setup((u) => (u.endsWith('/cart.js') ? json({ items: [] }) : json(pj('x', [v(1, 'Default Title', false)]))));
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(125_000);
    expect(s.navigate).not.toHaveBeenCalled();
    const js = s.f.mock.calls.filter((c) => String(c[0]).includes('.js') && !String(c[0]).endsWith('/cart.js'));
    // 20秒: 1秒おきに2本で約40回。残り100秒: 4秒おきに2本で約50回(1秒あたり約0.75回)
    expect(js.length).toBeGreaterThan(50);
    expect(js.length).toBeLessThanOrEqual(92);
    const flow = (await s.store.getFlow())!;
    expect(flow.stopCode).toBe('timeout');
    const logs = (await s.store.getLogs()).map((l) => l.event).join('\n');
    expect(logs).toContain('買えるアイテムがありませんでした');
  });
});
