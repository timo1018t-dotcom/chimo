// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MellojoyAdapter, RELOAD_POLICY, resetMellojoyState } from '../../src/adapters/mellojoy';
import { Controller, effectiveCaps, type Bridge } from '../../src/content/controller';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import type { CtxResponse } from '../../src/types/messages';
import { LIVE_PRODUCT, makeService } from './helpers';

const ORIGIN = 'https://www.mellojoyjapan.com';
const PRODUCT_URL = `${ORIGIN}/products/test`;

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

function productPage(inStock: boolean, withPrice = true) {
  document.head.innerHTML = withPrice ? '<meta property="og:price:amount" content="3300">' : '';
  document.body.innerHTML = `<h1>テスト商品</h1><form action="/cart/add" method="post"><input name="quantity" value="1"><button type="submit" name="add" ${inStock ? '' : 'disabled'}>${inStock ? 'カートに追加' : '売り切れ'}</button></form>`;
}

function cartPage(items: string[], qty = 1) {
  document.head.innerHTML = '';
  document.body.innerHTML = `<form action="/cart" method="post">${items
    .map((h, i) => `<a href="/products/${h}">${h}</a><input name="updates[]" value="${i === 0 ? qty : 1}">`)
    .join('')}</form>`;
}

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

async function setup(href: string, opts: { autoPurchase: boolean; storage?: ReturnType<typeof memoryStorage> }) {
  const ctx = makeService();
  await ctx.store.setProduct(LIVE_PRODUCT);
  await ctx.store.setSettings({ ...DEFAULT_SETTINGS, autoPurchase: opts.autoPurchase });
  await ctx.service.handle({ t: 'start', mode: 'live' });
  return { ...ctx, make: (h: string) => makeController(ctx.service, h, opts.storage) };
}

function makeController(service: ReturnType<typeof makeService>['service'], href: string, storage?: ReturnType<typeof memoryStorage>) {
  const navigate = vi.fn();
  const controller = new Controller({
    adapter: MellojoyAdapter,
    doc: document,
    href: () => href,
    bridge: bridgeFor(service),
    navigate,
    pollMs: 0,
    random: () => 0.5,
    ...(storage ? { storage } : {}),
  });
  return { controller, navigate };
}

beforeEach(() => {
  resetMellojoyState();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-12-04T03:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('opt-in switch', () => {
  it('uses the shop-level permission (all off) unless the user opted in', () => {
    expect(effectiveCaps(MellojoyAdapter, false)).toEqual({ autoMonitor: false, autoCart: false, autoCheckout: false });
    expect(effectiveCaps(MellojoyAdapter, undefined)).toEqual({ autoMonitor: false, autoCart: false, autoCheckout: false });
    expect(effectiveCaps(MellojoyAdapter, true)).toEqual({ autoMonitor: true, autoCart: true, autoCheckout: true });
  });

  it('opted out: in-stock page → notify only, no click, no navigation', async () => {
    productPage(true);
    const click = vi.fn();
    document.querySelector('button')!.addEventListener('click', click);
    const { make, env } = await setup(PRODUCT_URL, { autoPurchase: false });
    const { controller, navigate } = make(PRODUCT_URL);
    await controller.start();
    await vi.advanceTimersByTimeAsync(3000);
    await controller.evaluate();
    expect(click).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(env.notifications.some((n) => n.title.includes('在庫ありの表示'))).toBe(true);
  });
});

describe('opted in: product → cart → checkout (hand-off before payment)', () => {
  it('adds to cart once, goes to the cart, checks it, goes to checkout, then hands off', async () => {
    productPage(true);
    const click = vi.fn();
    document.querySelector('button')!.addEventListener('click', click);
    const { make, env, store } = await setup(PRODUCT_URL, { autoPurchase: true });

    const p = make(PRODUCT_URL);
    await p.controller.start();
    expect(click).toHaveBeenCalledTimes(1);
    expect((document.querySelector('input[name="quantity"]') as HTMLInputElement).value).toBe('1');
    expect(p.navigate).not.toHaveBeenCalled(); // 反映を少し待つ

    await p.controller.evaluate();
    expect(click).toHaveBeenCalledTimes(1); // 二重にカートへ入れない

    vi.setSystemTime(new Date('2026-12-04T03:00:03Z'));
    await p.controller.evaluate();
    expect(p.navigate).toHaveBeenCalledWith(`${ORIGIN}/cart`);

    cartPage(['test']);
    const c = make(`${ORIGIN}/cart`);
    await c.controller.start();
    expect(c.navigate).toHaveBeenCalledWith(`${ORIGIN}/checkout`);

    document.body.innerHTML = '<h1>Checkout</h1>';
    const k = make(`${ORIGIN}/checkouts/cn/abc123`);
    await k.controller.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(env.notifications.some((n) => n.title.includes('ご自身で決済'))).toBe(true);
    expect((await store.getFlow())?.step).toBe('done');
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('presses 「今すぐ購入」 (not 「カートに追加」) when the page has it, and goes straight to checkout', async () => {
    document.head.innerHTML = '<meta property="og:price:amount" content="3300">';
    document.body.innerHTML = `<h1>シリーズ</h1><form action="/cart/add" method="post"><input name="id" value="111"><input name="quantity" value="1"><button type="submit" name="add">カートに追加</button><div class="shopify-payment-button"><button class="shopify-payment-button__button">今すぐ購入</button></div></form>`;
    const addClick = vi.fn();
    const buyClick = vi.fn();
    document.querySelector('button[name="add"]')!.addEventListener('click', addClick);
    document.querySelector('.shopify-payment-button__button')!.addEventListener('click', buyClick);
    const { make, store, env } = await setup(`${PRODUCT_URL}?variant=111`, { autoPurchase: true });
    await make(`${PRODUCT_URL}?variant=111`).controller.start();
    expect(buyClick).toHaveBeenCalledTimes(1);
    expect(addClick).not.toHaveBeenCalled();
    // 押したあと、チェックアウトの画面に切り替わった想定。ここで引き渡す。
    document.body.innerHTML = '<h1>Checkout</h1>';
    const k = make(`${ORIGIN}/checkouts/cn/zzz`);
    await k.controller.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(env.notifications.some((n) => n.title.includes('ご自身で決済'))).toBe(true);
    expect((await store.getFlow())?.step).toBe('done');
  });

  it('falls back to 「カートに追加」 when 「今すぐ購入」 is missing or disabled', async () => {
    document.head.innerHTML = '<meta property="og:price:amount" content="3300">';
    document.body.innerHTML = `<h1>x</h1><form action="/cart/add"><input name="quantity" value="1"><button type="submit" name="add">カートに追加</button><button class="shopify-payment-button__button" disabled>今すぐ購入</button></form>`;
    const addClick = vi.fn();
    const buyClick = vi.fn();
    document.querySelector('button[name="add"]')!.addEventListener('click', addClick);
    document.querySelector('.shopify-payment-button__button')!.addEventListener('click', buyClick);
    const { make } = await setup(PRODUCT_URL, { autoPurchase: true });
    await make(PRODUCT_URL).controller.start();
    expect(addClick).toHaveBeenCalledTimes(1);
    expect(buyClick).not.toHaveBeenCalled();
  });

  it('stops without going on when the cart holds another product', async () => {
    productPage(true);
    const { make, store } = await setup(PRODUCT_URL, { autoPurchase: true });
    const p = make(PRODUCT_URL);
    await p.controller.start();
    cartPage(['test', 'other-item']);
    const c = make(`${ORIGIN}/cart`);
    await c.controller.start();
    expect(c.navigate).not.toHaveBeenCalled();
    expect((await store.getRun()).running).toBe(false);
    expect((await store.getRun()).lastError).toBe('product_mismatch');
  });

  it('stops when the cart contents cannot be read (never proceeds blind)', async () => {
    productPage(true);
    const { make, store } = await setup(PRODUCT_URL, { autoPurchase: true });
    await make(PRODUCT_URL).controller.start();
    document.body.innerHTML = '<p>構造が違うカート</p>';
    const c = make(`${ORIGIN}/cart`);
    await c.controller.start();
    expect(c.navigate).not.toHaveBeenCalled();
    vi.setSystemTime(new Date('2026-12-04T03:02:00Z'));
    await c.controller.evaluate();
    expect((await store.getRun()).running).toBe(false);
  });

  it('stops on CAPTCHA and does not touch it', async () => {
    productPage(true);
    document.body.insertAdjacentHTML('beforeend', '<iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe>');
    const click = vi.fn();
    document.querySelector('button')!.addEventListener('click', click);
    const { make, store } = await setup(PRODUCT_URL, { autoPurchase: true });
    const p = make(PRODUCT_URL);
    await p.controller.start();
    expect(click).not.toHaveBeenCalled();
    expect((await store.getRun()).lastError).toBe('access_restricted');
  });

  it('stops when the price is above the limit', async () => {
    productPage(true);
    document.head.innerHTML = '<meta property="og:price:amount" content="9900">';
    const click = vi.fn();
    document.querySelector('button')!.addEventListener('click', click);
    const { make, store } = await setup(PRODUCT_URL, { autoPurchase: true });
    await make(PRODUCT_URL).controller.start();
    expect(click).not.toHaveBeenCalled();
    expect((await store.getRun()).lastError).toBe('price_exceeded');
  });

  it('does not add to cart when the price cannot be read and a price limit is set', async () => {
    productPage(true, false);
    const click = vi.fn();
    document.querySelector('button')!.addEventListener('click', click);
    const { make, store } = await setup(PRODUCT_URL, { autoPurchase: true });
    await make(PRODUCT_URL).controller.start();
    expect(click).not.toHaveBeenCalled();
    expect((await store.getRun()).status).toBe('needs_check');
  });
});

describe('reload right after the sale time (opted in only)', () => {
  const sale = new Date('2026-12-04T03:00:00Z').getTime();

  async function ready(autoPurchase: boolean, storage = memoryStorage()) {
    productPage(false);
    const s = await setup(PRODUCT_URL, { autoPurchase, storage });
    await s.store.patchRun({ lastSaleAt: sale });
    return { ...s, storage };
  }

  it('reloads the product page a few seconds after, and counts the attempts', async () => {
    const s = await ready(true);
    vi.setSystemTime(sale + 1000);
    const { controller, navigate } = s.make(PRODUCT_URL);
    await controller.start();
    expect(navigate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RELOAD_POLICY.intervalMs + 500);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(PRODUCT_URL);
    const counter = [...s.storage.m.entries()].find(([k]) => k.startsWith('stock-assist:reload:'));
    expect(counter?.[1]).toBe('1');
    controller.stop();
  });

  it('stops reloading at the maximum number of attempts', async () => {
    const storage = memoryStorage();
    const s = await ready(true, storage);
    vi.setSystemTime(sale + 1000);
    const runId = (await s.store.getFlow())!.runId;
    storage.setItem(`stock-assist:reload:${runId}:${sale}`, String(RELOAD_POLICY.maxAttempts));
    const { controller, navigate } = s.make(PRODUCT_URL);
    await controller.start();
    await vi.advanceTimersByTimeAsync(RELOAD_POLICY.intervalMs * 3);
    expect(navigate).not.toHaveBeenCalled();
    controller.stop();
  });

  it('does not reload after the time window, before the sale, or when opted out', async () => {
    const late = await ready(true);
    vi.setSystemTime(sale + RELOAD_POLICY.windowMs + 5000);
    const a = late.make(PRODUCT_URL);
    await a.controller.start();
    await vi.advanceTimersByTimeAsync(RELOAD_POLICY.intervalMs * 3);
    expect(a.navigate).not.toHaveBeenCalled();
    a.controller.stop();

    const early = await ready(true);
    vi.setSystemTime(sale - 60_000);
    const b = early.make(PRODUCT_URL);
    await b.controller.start();
    await vi.advanceTimersByTimeAsync(RELOAD_POLICY.intervalMs * 3);
    expect(b.navigate).not.toHaveBeenCalled();
    b.controller.stop();

    const off = await ready(false);
    vi.setSystemTime(sale + 1000);
    const c = off.make(PRODUCT_URL);
    await c.controller.start();
    await vi.advanceTimersByTimeAsync(RELOAD_POLICY.intervalMs * 3);
    expect(c.navigate).not.toHaveBeenCalled();
    c.controller.stop();
  });

  it('does not reload when the attempts cannot be recorded', async () => {
    productPage(false);
    const s = await setup(PRODUCT_URL, { autoPurchase: true });
    await s.store.patchRun({ lastSaleAt: sale });
    vi.setSystemTime(sale + 1000);
    const navigate = vi.fn();
    const c = new Controller({
      adapter: MellojoyAdapter,
      doc: document,
      href: () => PRODUCT_URL,
      bridge: bridgeFor(s.service),
      navigate,
      pollMs: 0,
      storage: { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } },
    });
    await c.start();
    await vi.advanceTimersByTimeAsync(RELOAD_POLICY.intervalMs * 3);
    expect(navigate).not.toHaveBeenCalled();
    c.stop();
  });
});
