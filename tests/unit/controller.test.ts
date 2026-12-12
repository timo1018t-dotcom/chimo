// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MellojoyAdapter } from '../../src/adapters/mellojoy';
import { MockStoreAdapter } from '../../src/adapters/mock';
import type { SiteAdapter } from '../../src/adapters/types';
import { Controller, type Bridge } from '../../src/content/controller';
import type { CtxResponse } from '../../src/types/messages';
import { DEMO_PRODUCT, LIVE_PRODUCT, makeService } from './helpers';

const MOCK_URL = 'chrome-extension://abc/mock-store/product.html?id=limited-01';

function bridgeFor(service: ReturnType<typeof makeService>['service']): Bridge {
  const call = async <T,>(req: Parameters<typeof service.handle>[0]) => {
    const r = await service.handle(req);
    return r.ok ? (r.data as T) : null;
  };
  return {
    ctx: async () => (await call<CtxResponse>({ t: 'ctx' })) as CtxResponse,
    flow: (patch, status, log) => call({ t: 'flow', patch, ...(status ? { status } : {}), ...(log ? { log } : {}) }),
    notify: async (key, title, message, kind, markT5) =>
      (await call<boolean>({ t: 'notify', key, title, message, kind, ...(markT5 ? { markT5 } : {}) })) ?? false,
    halt: async (code, reason) => void (await call({ t: 'halt', code, reason })),
  };
}

function productPage(opts: { stock: 'in' | 'out' | 'ended'; price?: number; key?: string; maxPerOrder?: number; cart?: number; page?: string }) {
  document.body.innerHTML = `
    <span data-sa-cart-count="${opts.cart ?? 0}"></span>
    <div data-sa-product="${opts.key ?? 'limited-01'}" data-sa-stock="${opts.stock}" data-sa-price="${opts.price ?? 3300}" data-sa-max-per-order="${opts.maxPerOrder ?? 2}">
      <h1 data-sa-title>限定</h1><input data-sa-qty value="1" /><button data-sa-add-to-cart ${opts.stock === 'in' ? '' : 'disabled'}>add</button>
    </div>`;
  document.body.setAttribute('data-page', opts.page ?? 'product');
}

const clicks = { n: 0 };
function wireAddToCart() {
  const btn = document.querySelector<HTMLButtonElement>('[data-sa-add-to-cart]');
  btn?.addEventListener('click', () => {
    clicks.n++;
    const badge = document.querySelector('[data-sa-cart-count]');
    badge?.setAttribute('data-sa-cart-count', String(Number(badge.getAttribute('data-sa-cart-count')) + 1));
  });
}

async function setup(adapter: SiteAdapter, mode: 'demo' | 'live', href: string) {
  clicks.n = 0;
  const ctx = makeService();
  if (mode === 'demo') await ctx.service.handle({ t: 'start', mode: 'demo', demoProduct: DEMO_PRODUCT });
  else {
    await ctx.store.setProduct(LIVE_PRODUCT);
    await ctx.service.handle({ t: 'start', mode: 'live' });
  }
  const navigate = vi.fn();
  const controller = new Controller({ adapter, doc: document, href: () => href, bridge: bridgeFor(ctx.service), navigate, pollMs: 0 });
  return { ...ctx, controller, navigate };
}

const flush = () => new Promise((r) => setTimeout(r, 20));
afterEach(() => (document.body.innerHTML = ''));

describe('Controller on the mock store (all automation enabled)', () => {
  it('detects restock, adds to cart exactly once, then navigates to checkout', async () => {
    productPage({ stock: 'out' });
    wireAddToCart();
    const { controller, store, navigate } = await setup(MockStoreAdapter, 'demo', MOCK_URL);
    await controller.start();
    expect((await store.getRun()).status).toBe('out_of_stock');
    expect(clicks.n).toBe(0);

    // 在庫が復活する
    document.body.setAttribute('data-sa-restocked-at', String(Date.now() - 5));
    const root = document.querySelector('[data-sa-product]') as HTMLElement;
    root.setAttribute('data-sa-stock', 'in');
    document.querySelector<HTMLButtonElement>('[data-sa-add-to-cart]')!.disabled = false;
    await vi.waitFor(async () => expect(navigate).toHaveBeenCalledTimes(1), { timeout: 1000 });

    expect(clicks.n).toBe(1); // 二重カート追加なし
    // チェックアウトへ直行せず、まずカートページで中身を確認する
    expect(navigate.mock.calls[0]?.[0]).toBe('chrome-extension://abc/mock-store/cart.html');
    const flow = await store.getFlow();
    expect(flow?.cartAttempted).toBe(true);
    const t = flow!.timestamps;
    expect(t.T0).toBeDefined();
    expect(t.T1! >= t.T0!).toBe(true);
    expect(t.T3! >= t.T1!).toBe(true);
    expect(await store.getLogs()).toEqual(expect.arrayContaining([expect.objectContaining({ event: '在庫を検知' })]));
  });

  it('extra DOM mutations / repeated evaluations never click twice', async () => {
    productPage({ stock: 'in' });
    wireAddToCart();
    const { controller, navigate } = await setup(MockStoreAdapter, 'demo', MOCK_URL);
    await controller.start();
    for (let i = 0; i < 5; i++) {
      document.body.append(document.createElement('i'));
      await controller.evaluate();
    }
    await vi.waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(clicks.n).toBe(1);
  });

  it('stops without clicking when the price exceeds the cap', async () => {
    productPage({ stock: 'in', price: 9999 });
    wireAddToCart();
    const { controller, store } = await setup(MockStoreAdapter, 'demo', MOCK_URL);
    await controller.start();
    await flush();
    expect(clicks.n).toBe(0);
    expect(await store.getRun()).toMatchObject({ running: false, lastError: 'price_exceeded' });
  });

  it('stops on a quantity-limit mismatch', async () => {
    productPage({ stock: 'in', maxPerOrder: 1 });
    wireAddToCart();
    const ctx = await setup(MockStoreAdapter, 'demo', MOCK_URL);
    await ctx.store.setDemoProduct({ ...DEMO_PRODUCT, quantity: 2 });
    await ctx.controller.start();
    await flush();
    expect(clicks.n).toBe(0);
    expect((await ctx.store.getRun()).lastError).toBe('quantity_limit');
  });

  it.each([
    ['login', 'auth_required'],
    ['blocked', 'access_restricted'],
    ['error', 'server_error'],
  ])('halts on %s page without touching anything', async (page, code) => {
    document.body.innerHTML = '<input type="password" value="s3cret">';
    document.body.setAttribute('data-page', page);
    const { controller, store } = await setup(MockStoreAdapter, 'demo', 'chrome-extension://abc/mock-store/x.html');
    await controller.start();
    await flush();
    expect((await store.getRun()).lastError).toBe(code);
    // 入力欄の値を読み取ったり書き換えたりしていない
    expect((document.querySelector('input') as HTMLInputElement).value).toBe('s3cret');
    const logs = JSON.stringify(await store.getLogs());
    expect(logs).not.toContain('s3cret');
  });

  it('walks checkout → queue → payment: waits in the queue, hands off at payment (user pays)', async () => {
    productPage({ stock: 'in' });
    wireAddToCart();
    const first = await setup(MockStoreAdapter, 'demo', MOCK_URL);
    await first.controller.start();
    await vi.waitFor(() => expect(first.navigate).toHaveBeenCalled());
    const { service, store, env } = first;

    // ページ遷移ごとに新しい Controller が作られる(同じバックグラウンドの状態を共有)
    const visit = async (page: string, html: string) => {
      document.body.innerHTML = html;
      document.body.setAttribute('data-page', page);
      const c = new Controller({
        adapter: MockStoreAdapter,
        doc: document,
        href: () => `chrome-extension://abc/mock-store/${page}.html`,
        bridge: bridgeFor(service),
        navigate: vi.fn(),
        pollMs: 0,
      });
      await c.start();
      await flush();
      c.stop();
    };

    // カートページで中身を確認 → チェックアウトへ進む
    document.body.innerHTML = '<span data-sa-cart-qty="1"></span><span data-sa-total="3300"></span>';
    document.body.setAttribute('data-page', 'cart');
    const nav = vi.fn();
    const cc = new Controller({ adapter: MockStoreAdapter, doc: document, href: () => 'chrome-extension://abc/mock-store/cart.html', bridge: bridgeFor(service), navigate: nav, pollMs: 0 });
    await cc.start();
    await flush();
    cc.stop();
    expect(nav.mock.calls[0]?.[0]).toBe('chrome-extension://abc/mock-store/checkout.html');

    await visit('checkout', '<span data-sa-total="3300"></span>');
    expect((await store.getFlow())?.timestamps.T4).toBeDefined();
    expect(env.notifications.some((n) => n.title.includes('チェックアウト画面に到達'))).toBe(true);
    expect((await store.getFlow())?.timestamps.T5).toBeDefined();

    await visit('queue', '<p>順番待ち</p>');
    expect((await store.getFlow())?.step).toBe('queued');
    expect((await store.getRun()).running).toBe(true); // 順番待ちは回避せず待つ

    await visit('payment', '<span data-sa-total="3300"></span><a id="pay">pay</a>');
    expect((await store.getFlow())?.step).toBe('done');
    expect((await store.getRun()).running).toBe(false);
    expect(env.notifications.some((n) => n.title.includes('ご自身で決済'))).toBe(true);
    expect((await store.getMetrics()).length).toBe(1); // 計測記録が残る
  });
});
describe('Controller on a real-shop adapter (automation disabled)', () => {
  const href = 'https://www.mellojoyjapan.com/products/test';
  function shopifyPage(inStock: boolean) {
    document.body.innerHTML = `<h1>商品</h1><form action="/cart/add"><button type="submit" name="add" ${inStock ? '' : 'disabled'}>${inStock ? 'カートに追加' : '売り切れ'}</button></form>`;
  }

  it('only notifies; never clicks, navigates or adds to cart', async () => {
    shopifyPage(false);
    const click = vi.fn();
    document.querySelector('button')!.addEventListener('click', click);
    const { controller, env, navigate } = await setup(MellojoyAdapter, 'live', href);
    await controller.start();

    shopifyPage(true);
    document.querySelector('button')!.addEventListener('click', click);
    await controller.evaluate();
    await flush();

    expect(click).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(env.notifications.some((n) => n.title.includes('在庫ありの表示'))).toBe(true);
    expect(env.notifications.filter((n) => n.title.includes('在庫ありの表示')).length).toBe(1);
  });

  it('does nothing on other products or when not running', async () => {
    shopifyPage(true);
    const { controller, env } = await setup(MellojoyAdapter, 'live', 'https://www.mellojoyjapan.com/products/other');
    await controller.start();
    await flush();
    expect(env.notifications.length).toBe(0);
  });

  it('does not run at all on a different site', async () => {
    shopifyPage(true);
    const { controller, env } = await setup(MellojoyAdapter, 'live', 'https://evil.example/products/test');
    await controller.start();
    await flush();
    expect(env.notifications.length).toBe(0);
  });

  it('unreadable page → needs_check (never a false "in stock")', async () => {
    document.body.innerHTML = '<h1>商品</h1><p>構造が違うページ</p>';
    const { controller, store } = await setup(MellojoyAdapter, 'live', href);
    await controller.start();
    await flush();
    expect((await store.getRun()).status).toBe('needs_check');
  });
});

describe('Controller is inert when the run is stopped', () => {
  it('does not observe or click', async () => {
    productPage({ stock: 'in' });
    wireAddToCart();
    const ctx = makeService();
    const navigate = vi.fn();
    const c = new Controller({ adapter: MockStoreAdapter, doc: document, href: () => MOCK_URL, bridge: bridgeFor(ctx.service), navigate, pollMs: 0 });
    await c.start();
    await flush();
    expect(clicks.n).toBe(0);
    expect(navigate).not.toHaveBeenCalled();
  });
});

