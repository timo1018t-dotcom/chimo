// @vitest-environment jsdom
// ちいかわマーケット版(2026-12-12)。模擬ページ・模擬通信だけで確かめる(本物のお店には接続しない)。
// 模擬ページは、2026-12-12 に手動で読み込んだ実店舗のページの形(Dawn 系のテーマ)をもとに作った。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChiikawaAdapter, FAST_POLICY, findProductForm, pageLimit, resetChiikawaState } from '../../src/adapters/chiikawa';
import { findAdapter } from '../../src/adapters';
import { Controller, productUrlFor, type Bridge } from '../../src/content/controller';
import { runFast, type FastDeps } from '../../src/content/fastpath';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import { PROFILE } from '../../src/core/profile';
import type { Product } from '../../src/types';
import type { CtxResponse } from '../../src/types/messages';
import { makeService } from './helpers';

const ORIGIN = 'https://chiikawamarket.jp';
const HANDLE = '4571609413806';
const PRODUCT_URL = `${ORIGIN}/products/${HANDLE}`;
const VID = 67759174680817;
const SALE = new Date('2026-12-18T02:00:00Z').getTime(); // 日本時間 11:00
const PRODUCT: Product = { id: 'p1', name: 'マスコットセット', url: PRODUCT_URL, quantity: 1, maxPrice: null, enabled: true, titleKeyword: '', optionKeywords: [] };

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const productJs = (available: boolean, tags = ['1個/1会計', '数量制限', '販売開始前']) => ({
  id: 15350359884017,
  title: 'ちいかわ マスコットセット(福の神なくりまんじゅう・おかめ)',
  tags,
  variants: [{ id: VID, title: 'Default Title', public_title: null, option1: 'Default Title', available, price: 308000 }],
});

/** 分割払いの案内用のフォーム(どのページにもある。カートのボタンは無い) */
const INSTALLMENT = `<form method="post" action="/cart/add" id="product-form-installment-template--1__main" class="installment caption-large"><input type="hidden" name="form_type" value="product"><input type="hidden" name="id" value="${VID}"><input type="hidden" name="product-id" value="15350359884017"></form>`;
const page = (buy: string, limit = '<p class="quantity_limit">※1会計につき1個まで購入可</p>') => `
  <meta property="og:price:amount" content="3,080">
  <main><div class="product__info-container">
    <h1>ちいかわ マスコットセット(福の神なくりまんじゅう・おかめ)</h1>
    <div>${INSTALLMENT}</div>
    ${limit}
    ${buy}
  </div></main>`;
const PRE_OPEN = page('<span class="badge">販売開始前</span><div class="btn-preopen">12/18(金)11時 販売開始予定</div>');
const mainForm = (disabled: boolean) =>
  `<form method="post" action="/cart/add" id="product-form-template--1__main" class="form" data-type="add-to-cart-form"><input type="hidden" name="form_type" value="product"><input type="hidden" name="id" value="${VID}" class="product-variant-id"><div class="product-form__buttons"><button id="ProductSubmitButton-template--1__main" type="submit" name="add" class="product-form__submit button"${disabled ? ' disabled=""' : ''}><span>カートに入れる </span></button></div></form>`;
const ON_SALE = page(mainForm(false));

function load(html: string): Document {
  document.body.innerHTML = html;
  return document;
}

beforeEach(() => resetChiikawaState());
afterEach(() => {
  document.body.innerHTML = '';
});

describe('ちいかわマーケット: ページの読み取り', () => {
  it('対象は https://chiikawamarket.jp だけ。商品のキーは /products/<名前>(一覧の中の商品URLでも同じ)', () => {
    expect(ChiikawaAdapter.matches(new URL(PRODUCT_URL))).toBe(true);
    expect(ChiikawaAdapter.matches(new URL(`http://chiikawamarket.jp/`))).toBe(false);
    expect(ChiikawaAdapter.matches(new URL(`https://www.mellojoyjapan.com/products/x`))).toBe(false);
    expect(ChiikawaAdapter.productKey(new URL(PRODUCT_URL))).toBe(HANDLE);
    expect(ChiikawaAdapter.productKey(new URL(`${ORIGIN}/collections/20261218/products/${HANDLE}`))).toBe(HANDLE);
    expect(ChiikawaAdapter.productKey(new URL(`${ORIGIN}/collections/20261218`))).toBeNull();
    expect(findAdapter(PRODUCT_URL)?.id).toBe('chiikawa');
    expect(findAdapter('https://www.mellojoyjapan.com/')?.id).toBe('mellojoy');
  });

  it('発売前: 購入ボタンの代わりに「販売開始予定」→ 在庫なし。購入上限(1会計1個)・価格・商品名を読む。分割払いのフォームは使わない', () => {
    const doc = load(PRE_OPEN);
    expect(findProductForm(doc)).toBeNull();
    const snap = ChiikawaAdapter.parse(doc, new URL(PRODUCT_URL));
    expect(snap).toMatchObject({ kind: 'product', productKey: HANDLE, stock: 'out', maxPerOrder: 1, price: 3080 });
    expect(snap.title).toContain('マスコットセット');
  });

  it('販売中: 「カートに入れる」が押せれば在庫あり、押せなければ在庫なし', () => {
    expect(ChiikawaAdapter.parse(load(ON_SALE), new URL(PRODUCT_URL)).stock).toBe('in');
    expect(ChiikawaAdapter.parse(load(page(mainForm(true))), new URL(PRODUCT_URL)).stock).toBe('out');
  });

  it('購入ボタンも「販売開始予定」も無いページは、読めない(確認が必要)', () => {
    expect(ChiikawaAdapter.parse(load(page('', '')), new URL(PRODUCT_URL)).stock).toBe('unknown');
  });

  it('購入上限は「1会計につきN個まで」の表示から。無ければ読まない', () => {
    expect(pageLimit(load(page('', '<p class="quantity_limit">※1会計につき3個まで購入可</p>')))).toBe(3);
    expect(pageLimit(load(page('', '<p class="quantity_limit">※数量に限りがございます。</p>')))).toBeUndefined();
  });

  it('商品データの tags「1個/1会計」から、購入上限を読む', () => {
    expect(ChiikawaAdapter.maxPerOrderFromData!(productJs(true))).toBe(1);
    expect(ChiikawaAdapter.maxPerOrderFromData!(productJs(true, ['2個/1会計']))).toBe(2);
    expect(ChiikawaAdapter.maxPerOrderFromData!(productJs(true, ['数量制限']))).toBeNull();
    expect(ChiikawaAdapter.maxPerOrderFromData!({})).toBeNull();
  });

  it('一覧ページ(発売日ごとの一覧)は listing。商品リンクを集める', () => {
    const doc = load(`<ul id="product-grid"><li class="grid__item"><div class="card__information"><h3 class="card__heading"><a href="/collections/20261218/products/${HANDLE}">ちいかわ マスコットセット</a></h3></div><span class="badge">販売開始前</span></li></ul>`);
    const snap = ChiikawaAdapter.parse(doc, new URL(`${ORIGIN}/collections/20261218`));
    expect(snap.kind).toBe('listing');
    expect(snap.links?.[0]?.href).toBe(`${ORIGIN}/collections/20261218/products/${HANDLE}`);
  });

  it('カート・ログイン・順番待ち・チェックアウトの見分けは Shopify 共通', () => {
    const k = (path: string, html = '<p>x</p>') => ChiikawaAdapter.parse(load(html), new URL(`${ORIGIN}${path}`)).kind;
    expect(k('/cart')).toBe('cart');
    expect(k('/account/login')).toBe('login');
    expect(k('/throttle/queue')).toBe('queue');
    expect(k('/checkouts/cn/abc')).toBe('payment');
    expect(k(`/products/${HANDLE}`, '<iframe src="https://hcaptcha.com/x"></iframe>')).toBe('blocked'); // CAPTCHA が出たら止まる(避けない)
  });

  it('「カートに入れる」: 本当の購入フォームのボタンを押す。数量の入力欄が無いときは、希望数量(2以上)を足して送る', () => {
    const doc = load(ON_SALE);
    const btn = doc.querySelector<HTMLButtonElement>('#ProductSubmitButton-template--1__main')!;
    const click = vi.fn((e: Event) => e.preventDefault());
    btn.addEventListener('click', click);
    expect(ChiikawaAdapter.addToCart(doc, 2)).toBe(true);
    expect(click).toHaveBeenCalledTimes(1);
    expect(doc.querySelector<HTMLInputElement>('#product-form-template--1__main input[name="quantity"]')?.value).toBe('2');
    expect(doc.querySelector('#product-form-installment-template--1__main input[name="quantity"]')).toBeNull();
    expect(ChiikawaAdapter.addToCart(load(PRE_OPEN), 1)).toBe(false); // 発売前は押さない
    expect(ChiikawaAdapter.addToCart(load(page(mainForm(true))), 1)).toBe(false);
  });

  it('カートのリンク /cart/<種類ID>:<数量>', () => {
    expect(ChiikawaAdapter.directCheckoutUrl!(new URL(PRODUCT_URL), VID, 1)).toBe(`${ORIGIN}/cart/${VID}:1`);
    expect(ChiikawaAdapter.directCheckoutUrl!(new URL(PRODUCT_URL), VID, 0)).toBeNull();
  });

  it('商品ページのURLは /products/<名前> にそろえる(?variant= だけ残す)。商品ページでなければ null', () => {
    expect(productUrlFor(ChiikawaAdapter, `${ORIGIN}/collections/20261218/products/${HANDLE}?variant=${VID}&utm_source=x`)).toBe(`${PRODUCT_URL}?variant=${VID}`);
    expect(productUrlFor(ChiikawaAdapter, `${ORIGIN}/collections/20261218`)).toBeNull();
  });
});

// ------------------------------------------------------------------ 高速モード(商品データだけ)
type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;
function rig(route: Route) {
  let clock = SALE;
  const calls: { url: string; at: number; method: string }[] = [];
  const logs: string[] = [];
  const deps: FastDeps = {
    fetch: async (url, init) => {
      calls.push({ url, at: clock, method: init?.method ?? 'GET' });
      clock += 80;
      return route(url, init);
    },
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    parseHtml: (h) => new DOMParser().parseFromString(h, 'text/html'),
    adapter: ChiikawaAdapter,
    shouldContinue: () => true,
    markAttempt: async () => undefined,
    log: (m) => void logs.push(m),
    directCheckout: true,
    bustCache: true,
  };
  return { deps, calls, logs };
}
const strip = (u: string) => u.replace(ORIGIN, '').replace(/\?_sa=\d+$/, '');

describe('ちいかわマーケット: 高速モード', () => {
  it('高速モードの決まり: 20秒・約0.5秒おき・1本ずつ・商品ページだけ', () => {
    expect(FAST_POLICY).toEqual({ windowMs: 20_000, intervalMs: 500, maxInFlight: 1, productOnly: true });
  });

  it('買えるようになるまで商品データ(.js)だけを読み、買えるようになったら、カートのリンクでチェックアウトを直接開く', async () => {
    let n = 0;
    const r = rig((url) => {
      if (url.includes(`/products/${HANDLE}.js`)) return json(productJs(++n >= 3, ['1個/1会計']));
      throw new Error(`想定外の通信: ${url}`);
    });
    const res = await runFast(PRODUCT, SALE, FAST_POLICY, r.deps);
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${VID}:1`, polls: 3 });
    expect(r.calls.map((c) => strip(c.url))).toEqual([`/products/${HANDLE}.js`, `/products/${HANDLE}.js`, `/products/${HANDLE}.js`]);
    // 確認の始まりの間隔は 0.5秒(前の返事を待ってから)
    expect(r.calls[1]!.at - r.calls[0]!.at).toBeGreaterThanOrEqual(500);
    expect(r.calls[2]!.at - r.calls[1]!.at).toBeGreaterThanOrEqual(500);
  });

  it('希望数量が、商品データの購入上限(1個/1会計)を超えるときは、上限まで減らす(上限を超える注文はしない)', async () => {
    const r = rig(() => json(productJs(true, ['1個/1会計'])));
    const res = await runFast({ ...PRODUCT, quantity: 3 }, SALE, FAST_POLICY, r.deps);
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${VID}:1` });
    expect(r.logs.join('\n')).toContain('希望数量3個は、お店の購入上限(1会計1個)を超えるため、1個にします');
  });

  it('上限が出ていない商品は、希望数量のまま', async () => {
    const r = rig(() => json(productJs(true, ['ちいかわ'])));
    expect(await runFast({ ...PRODUCT, quantity: 2 }, SALE, FAST_POLICY, r.deps)).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${VID}:2` });
  });

  it('20秒たっても買えなければ timeout。確認は40回前後(0.2秒・同時3本の Mellojoy 版より、ずっと少ない)', async () => {
    const r = rig(() => json(productJs(false)));
    const res = await runFast(PRODUCT, SALE, FAST_POLICY, r.deps);
    expect(res.status).toBe('timeout');
    expect(r.calls.length).toBeGreaterThanOrEqual(30);
    expect(r.calls.length).toBeLessThanOrEqual(41);
    expect(r.calls.every((c) => c.method === 'GET' && strip(c.url) === `/products/${HANDLE}.js`)).toBe(true);
  });

  it('アクセス制限(429・403)や順番待ちの画面になったら、避けずに止まる', async () => {
    for (const status of [429, 403]) {
      const r = rig(() => new Response('', { status }));
      expect(await runFast(PRODUCT, SALE, FAST_POLICY, r.deps)).toMatchObject({ status: 'stopped', code: 'access_restricted' });
      expect(r.calls).toHaveLength(1);
    }
    const q = rig(() => {
      const res = json({});
      Object.defineProperty(res, 'redirected', { value: true });
      Object.defineProperty(res, 'url', { value: `${ORIGIN}/throttle/queue` });
      return res;
    });
    expect(await runFast(PRODUCT, SALE, FAST_POLICY, q.deps)).toMatchObject({ status: 'stopped', code: 'access_restricted' });
  });
});

// ------------------------------------------------------------------ Controller との接続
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

describe('ちいかわマーケット: Controller', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(SALE + 100);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function setup(o: { product?: Partial<Product>; here?: string; html?: string; fetch?: Route; lastSaleAt?: number }) {
    const ctx = makeService();
    await ctx.store.setProduct({ ...PRODUCT, ...(o.product ?? {}) });
    await ctx.store.setSettings({ ...DEFAULT_SETTINGS, autoPurchase: true });
    await ctx.service.handle({ t: 'start', mode: 'live' });
    await ctx.store.patchRun({ lastSaleAt: o.lastSaleAt ?? SALE });
    load(o.html ?? PRE_OPEN);
    const m = new Map<string, string>();
    const navigate = vi.fn();
    const f = vi.fn(async (u: string, i?: RequestInit) => (o.fetch ?? (() => json(productJs(true))))(u, i));
    const controller = new Controller({
      adapter: ChiikawaAdapter,
      doc: document,
      href: () => o.here ?? PRODUCT_URL,
      bridge: bridgeFor(ctx.service),
      navigate,
      pollMs: 0,
      storage: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) },
      fetch: f,
    });
    return { ...ctx, controller, navigate, f };
  }
  const logsOf = async (s: Awaited<ReturnType<typeof setup>>) => (await s.store.getLogs()).map((l) => l.event).join('\n');

  it('販売開始の直後、商品ページで: 商品データだけを読み、買えればカートのリンク(上限まで減らした数量)でチェックアウトを開く', async () => {
    const s = await setup({ product: { quantity: 2 } });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(s.navigate).toHaveBeenCalledWith(`${ORIGIN}/cart/${VID}:1`);
    expect(s.f.mock.calls.map((c) => strip(String(c[0])))).toEqual([`/products/${HANDLE}.js`]);
    const logs = await logsOf(s);
    expect(logs).toContain('高速モード開始(画面を切り替えず、裏で約0.5秒おきに確認・商品データだけ)');
    expect(logs).toContain('1個にします');
  });

  it('一覧の中の商品URL(/collections/…/products/…)を登録していても、商品データは /products/<名前>.js で読む', async () => {
    const s = await setup({ product: { url: `${ORIGIN}/collections/20261218/products/${HANDLE}` } });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(s.f.mock.calls.map((c) => strip(String(c[0])))).toEqual([`/products/${HANDLE}.js`]);
    expect(s.navigate).toHaveBeenCalledWith(`${ORIGIN}/cart/${VID}:1`);
  });

  it('一覧ページ+商品名を登録したときは、高速モードは使わない(重い一覧ページを裏で読まない)', async () => {
    const listing = `<ul id="product-grid"><li class="grid__item"><h3><a href="/collections/20261218/products/zzz">ほかの商品</a></h3></li></ul>`;
    const s = await setup({ product: { url: `${ORIGIN}/collections/20261218`, titleKeyword: 'マスコット' }, here: `${ORIGIN}/collections/20261218`, html: listing });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.f.mock.calls.filter((c) => !String(c[0]).endsWith('/cart.js'))).toEqual([]);
    expect(await logsOf(s)).not.toContain('高速モード開始');
  });

  it('高速モードの時間を過ぎたあと、商品ページで在庫ありなら: 上限まで減らして「カートに入れる」を押す(上限超えで止まらない)', async () => {
    const s = await setup({ product: { quantity: 2 }, html: ON_SALE, lastSaleAt: SALE - 60_000, fetch: () => json({ items: [] }) });
    const click = vi.fn((e: Event) => e.preventDefault());
    document.querySelector('#ProductSubmitButton-template--1__main')!.addEventListener('click', click);
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(click).toHaveBeenCalledTimes(1);
    expect(document.querySelector('#product-form-template--1__main input[name="quantity"]')).toBeNull(); // 1個なので数量の欄は足さない
    const flow = (await s.store.getFlow())!;
    expect(flow.stopCode).not.toBe('quantity_limit');
    expect(await logsOf(s)).toContain('希望数量2個は、お店の購入上限(1会計1個)を超えるため、1個にします');
  });
});

describe('配布物ごとの初期値', () => {
  it('テスト・Chrome 拡張・これまでのビルド(__STORE__ なし)は Mellojoy 版のまま(販売開始 12:00)', () => {
    expect(PROFILE.id).toBe('mellojoy');
    expect(PROFILE.appTitle).toBe('Stock Assist Mobile');
    expect(DEFAULT_SETTINGS.saleTime).toBe('12:00');
  });
});
