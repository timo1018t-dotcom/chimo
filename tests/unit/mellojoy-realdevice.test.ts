// @vitest-environment jsdom
// 2026-12-07 の実機ログ(診断ログ)で分かった不具合の再現と、修正の確認。
//  - 商品ページで「追加ボタン」が見つからず、在庫が unknown のまま止まった(今すぐ購入は押せる状態だった)
//  - ご自身の操作でチェックアウトに着くと、「想定外の支払い画面です」というエラーで止まった
//  - 販売開始の直後に、一覧を読み直すのが遅かった
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MellojoyAdapter, RELOAD_POLICY, findAddButton, findBuyNowButton, resetMellojoyState } from '../../src/adapters/mellojoy';
import { Controller, type Bridge } from '../../src/content/controller';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import type { CtxResponse } from '../../src/types/messages';
import { LIVE_PRODUCT, makeService } from './helpers';

const ORIGIN = 'https://www.mellojoyjapan.com';
const URL_P = `${ORIGIN}/products/z002`;
const SALE = new Date('2026-12-07T03:00:00Z').getTime();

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

async function setup(product = { ...LIVE_PRODUCT, url: URL_P, maxPrice: null }, saleStarted = false) {
  const ctx = makeService();
  await ctx.store.setProduct(product);
  await ctx.store.setSettings({ ...DEFAULT_SETTINGS, autoPurchase: true });
  await ctx.service.handle({ t: 'start', mode: 'live' });
  if (saleStarted) await ctx.store.patchRun({ lastSaleAt: SALE });
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const make = (href: string) => {
    const navigate = vi.fn();
    const controller = new Controller({ adapter: MellojoyAdapter, doc: document, href: () => href, bridge: bridgeFor(ctx.service), navigate, pollMs: 0, random: () => 0.5, storage });
    return { controller, navigate };
  };
  return { ...ctx, make };
}

beforeEach(() => {
  resetMellojoyState();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(SALE + 1000);
});
afterEach(() => {
  vi.useRealTimers();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('追加ボタンの探し方(テーマによって、置き場所が違う)', () => {
  it('フォーム内の type=button のボタンも、文言で見つける', () => {
    document.body.innerHTML = '<form action="/cart/add"><button type="button" class="add">カートに追加</button></form>';
    expect(findAddButton(document, document.querySelector('form'))?.className).toBe('add');
  });
  it('フォームの外に置かれ、form 属性で結び付いたボタンを見つける', () => {
    document.body.innerHTML = '<form action="/cart/add" id="pf"></form><button type="button" form="pf" class="ext">カートに追加</button>';
    expect(findAddButton(document, document.querySelector('form'))?.className).toBe('ext');
  });
  it('フォームの近くにある、文言が一致するボタンを見つける(「今すぐ購入」は返さない)', () => {
    document.body.innerHTML = '<div class="p"><form action="/cart/add"><div class="shopify-payment-button"><button class="shopify-payment-button__button">今すぐ購入</button></div></form><button type="button" class="near">カートに追加</button></div>';
    expect(findAddButton(document, document.querySelector('form'))?.className).toBe('near');
    expect(findBuyNowButton(document)?.className).toBe('shopify-payment-button__button');
  });
});

describe('実機ログの再現: 追加ボタンが見つからなくても、「今すぐ購入」で在庫を判断して進む', () => {
  const page = (buyDisabled = false) => {
    document.head.innerHTML = '<meta property="og:price:amount" content="1599">';
    document.body.innerHTML = `<h1>もちもちもち-バター</h1><form action="/cart/add" method="post"><input type="radio" name="o" id="o1" value="1" checked><label for="o1">1 * ボックス</label><input name="quantity" value="1"><div class="shopify-payment-button"><button type="button" class="shopify-payment-button__button" ${buyDisabled ? 'disabled' : ''}>今すぐ購入</button></div></form>`;
  };

  it('在庫は unknown ではなく in と読め、「今すぐ購入」を自動で押す', async () => {
    page();
    const buy = vi.fn();
    document.querySelector('.shopify-payment-button__button')!.addEventListener('click', buy);
    expect(MellojoyAdapter.parse(document, new URL(URL_P)).stock).toBe('in');
    const s = await setup();
    await s.make(URL_P).controller.start();
    expect(buy).toHaveBeenCalledTimes(1);
  });

  it('「今すぐ購入」が押せない(売り切れ)ときは out と読み、押さない', async () => {
    page(true);
    const buy = vi.fn();
    document.querySelector('.shopify-payment-button__button')!.addEventListener('click', buy);
    expect(MellojoyAdapter.parse(document, new URL(URL_P)).stock).toBe('out');
    const s = await setup();
    await s.make(URL_P).controller.start();
    expect(buy).not.toHaveBeenCalled();
  });

  it('診断ログに「追加ボタン=見つからない」と残る', async () => {
    page();
    const s = await setup();
    await s.make(URL_P).controller.start();
    const diag = (await s.store.getLogs()).filter((l) => l.state === 'diag');
    expect(diag[0]!.event).toContain('追加ボタン=見つからない');
    expect(diag[0]!.event).toContain('今すぐ購入=押せる');
    expect(diag[0]!.event).toContain('在庫の読み取り=in');
  });
});

describe('ご自身の操作でチェックアウト画面に着いたとき', () => {
  it('エラーにせず、「支払い画面です」とお知らせして終わる', async () => {
    document.body.innerHTML = '<h1>Checkout</h1>';
    const s = await setup();
    await s.make(`${ORIGIN}/checkouts/cn/abc`).controller.start();
    await vi.advanceTimersByTimeAsync(10);
    const run = await s.store.getRun();
    expect(run.lastError).toBeNull();
    expect(s.env.notifications.some((n) => n.title.includes('ご自身で決済'))).toBe(true);
    expect((await s.store.getFlow())?.step).toBe('done');
  });
});

describe('読み取れないときの「確認が必要です」は、読み込み直後には出さない', () => {
  it('4秒たっても読めないときだけ、お知らせする', async () => {
    document.body.innerHTML = '<h1>x</h1><p>構造が違うページ</p>';
    const s = await setup();
    const { controller } = s.make(URL_P);
    await controller.start();
    expect(s.env.notifications.some((n) => n.title.includes('確認が必要'))).toBe(false);
    vi.setSystemTime(SALE + 6000);
    await controller.evaluate();
    await vi.advanceTimersByTimeAsync(10);
    expect(s.env.notifications.some((n) => n.title.includes('確認が必要'))).toBe(true);
    controller.stop();
  });
});

describe('販売開始の直後は、すぐに一覧を読み直す', () => {
  it('最初の1回は、約0.25秒後。以降は、約2秒おき', async () => {
    document.body.innerHTML = '<ul><li><a href="/products/a">もちもちもち</a></li></ul>';
    const s = await setup({ ...LIVE_PRODUCT, url: `${ORIGIN}/`, maxPrice: null, titleKeyword: '大福' }, true);
    const { controller, navigate } = s.make(`${ORIGIN}/`);
    await controller.start();
    expect(navigate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(navigate).toHaveBeenCalledTimes(1);
    controller.stop();
    expect(RELOAD_POLICY.intervalMs).toBe(2000);
    expect(RELOAD_POLICY.maxAttempts).toBe(60);
  });
});
