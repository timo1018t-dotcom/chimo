// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MellojoyAdapter, resetMellojoyState } from '../../src/adapters/mellojoy';
import { Controller, type Bridge } from '../../src/content/controller';
import { CATALOG, cartLink, catalogById, catalogKeyword } from '../../src/core/catalog';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import type { Product } from '../../src/types';
import type { CtxResponse } from '../../src/types/messages';
import { makeService } from './helpers';

const ORIGIN = 'https://www.mellojoyjapan.com';
const SALE = new Date('2026-12-05T03:00:00Z').getTime();
const TOFU = 50772836188400; // モメンドウフ(ムースクリーム)

describe('商品カタログ', () => {
  it('63件・種類IDはすべて違う正の整数・名前とコードがある', () => {
    expect(CATALOG.length).toBe(63);
    expect(new Set(CATALOG.map((c) => c.variantId)).size).toBe(63);
    for (const c of CATALOG) {
      expect(Number.isSafeInteger(c.variantId) && c.variantId > 0).toBe(true);
      expect(c.name.length).toBeGreaterThan(0);
      expect(c.code).toMatch(/^[A-Z]\d{3}(-\d+)?$/);
    }
  });
  it('カートリンクと、一覧で探すときの言葉', () => {
    const tofu = catalogById(TOFU)!;
    expect(tofu.name).toBe('モメンドウフ(ムースクリーム)'.replace('(', '（').replace(')', '）'));
    expect(catalogKeyword(tofu)).toBe('モメンドウフ');
    expect(cartLink(ORIGIN, TOFU, 2)).toBe(`${ORIGIN}/cart/${TOFU}:2`);
    expect(cartLink(`${ORIGIN}/`, TOFU, 0)).toBe(`${ORIGIN}/cart/${TOFU}:1`);
  });
});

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

describe('カタログで選んだ商品: 販売開始と同時にカートリンクを1回だけ開く(v1.5.9)', () => {
  beforeEach(() => {
    resetMellojoyState();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(SALE + 100);
  });
  afterEach(() => vi.useRealTimers());

  const LISTING = `<ul><li class="card"><a href="/products/other">ほかの商品</a></li></ul>`;
  const PRODUCT: Product = { id: 'p1', name: 'モメンドウフ', url: `${ORIGIN}/`, quantity: 2, maxPrice: null, enabled: true, titleKeyword: 'モメンドウフ', variantId: TOFU };

  async function setup(o: { here: string; html: string; storage?: Map<string, string>; product?: Partial<Product> }) {
    const ctx = makeService();
    await ctx.store.setProduct({ ...PRODUCT, ...(o.product ?? {}) });
    await ctx.store.setSettings({ ...DEFAULT_SETTINGS, autoPurchase: true });
    await ctx.service.handle({ t: 'start', mode: 'live' });
    await ctx.store.patchRun({ lastSaleAt: SALE });
    document.documentElement.innerHTML = `<head></head><body>${o.html}</body>`;
    const m = o.storage ?? new Map<string, string>();
    const navigate = vi.fn();
    const f = vi.fn(async () => new Response('<ul></ul>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
    const controller = new Controller({
      adapter: MellojoyAdapter,
      doc: document,
      href: () => o.here,
      bridge: bridgeFor(ctx.service),
      navigate,
      pollMs: 0,
      storage: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) },
      fetch: f,
    });
    return { ...ctx, controller, navigate, f, m };
  }
  const logsOf = async (s: Awaited<ReturnType<typeof setup>>) => (await s.store.getLogs()).map((l) => l.event).join('\n');

  it('販売開始の直後: 一覧を読まずに、選んだ種類のカートリンク(個数つき)を開き、「カートに入れた」と記録する', async () => {
    const s = await setup({ here: `${ORIGIN}/`, html: LISTING });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(s.navigate).toHaveBeenCalledTimes(1);
    expect(s.navigate).toHaveBeenCalledWith(`${ORIGIN}/cart/${TOFU}:2`);
    expect(s.f).not.toHaveBeenCalled(); // 一覧も商品データも読まない
    expect((await s.store.getFlow())?.cartAttempted).toBe(true);
    expect(await logsOf(s)).toContain('カタログの商品: 販売開始と同時にカートリンクを開く');
  });

  it('チェックアウトに着いたら、商品名を確かめて記録し、いつもの「支払い画面へ引き渡し」', async () => {
    const storage = new Map<string, string>();
    const a = await setup({ here: `${ORIGIN}/`, html: LISTING, storage });
    await a.controller.start();
    await vi.advanceTimersByTimeAsync(50);
    a.controller.stop();
    // 同じタブで、チェックアウトの画面を開いた状態(注文の概要に商品名)
    const checkout = `<main><h2>注文概要</h2><p>Mellojoy - ムースクリーム- メロジョイモメンドウフ × 2</p><button>今すぐ支払う</button></main>`;
    document.documentElement.innerHTML = `<head></head><body>${checkout}</body>`;
    const c = new Controller({ adapter: MellojoyAdapter, doc: document, href: () => `${ORIGIN}/checkouts/cn/abc`, bridge: bridgeFor(a.service), navigate: a.navigate, pollMs: 0, storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => void storage.set(k, v) } });
    await c.start();
    await vi.advanceTimersByTimeAsync(50);
    const logs = await logsOf(a);
    expect(logs).toContain('カタログの商品: チェックアウトに到達・商品名の確認=一致');
    expect(a.navigate).toHaveBeenCalledTimes(1); // 戻らない
  });

  it('チェックアウトに着かなかった(カートの画面など)ときは、記録を戻して、一覧へ戻る(いつもの方法に切り替える)。開くのは1回だけ', async () => {
    const storage = new Map<string, string>();
    const a = await setup({ here: `${ORIGIN}/`, html: LISTING, storage });
    await a.controller.start();
    await vi.advanceTimersByTimeAsync(50);
    a.controller.stop();
    document.documentElement.innerHTML = `<head></head><body><h1>カート</h1><p>カートは空です</p></body>`;
    const c = new Controller({ adapter: MellojoyAdapter, doc: document, href: () => `${ORIGIN}/cart`, bridge: bridgeFor(a.service), navigate: a.navigate, pollMs: 0, storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => void storage.set(k, v) }, fetch: a.f });
    await c.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(a.navigate).toHaveBeenLastCalledWith(`${ORIGIN}/`);
    expect((await a.store.getFlow())?.cartAttempted).toBe(false);
    expect(await logsOf(a)).toContain('カートリンクでは買えませんでした');
    // 一覧へ戻ったあとは、カートリンクをもう開かない(いつもの高速モードで探す)
    c.stop();
    document.documentElement.innerHTML = `<head></head><body>${LISTING}</body>`;
    const d = new Controller({ adapter: MellojoyAdapter, doc: document, href: () => `${ORIGIN}/`, bridge: bridgeFor(a.service), navigate: a.navigate, pollMs: 0, storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => void storage.set(k, v) }, fetch: a.f });
    await d.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(a.navigate.mock.calls.filter((x) => String(x[0]).includes('/cart/')).length).toBe(1);
    expect(await logsOf(a)).toContain('高速モード開始');
    d.stop();
  });

  it('カタログで選んでいない商品は、これまでどおり(カートリンクを先に開かない)', async () => {
    const s = await setup({ here: `${ORIGIN}/`, html: LISTING, product: { variantId: undefined } as Partial<Product> });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(s.navigate.mock.calls.some((x) => String(x[0]).includes(`/cart/${TOFU}`))).toBe(false);
    expect(await logsOf(s)).toContain('高速モード開始');
    s.controller.stop();
  });
});
