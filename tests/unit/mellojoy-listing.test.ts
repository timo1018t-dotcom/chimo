// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MellojoyAdapter, RELOAD_POLICY, resetMellojoyState } from '../../src/adapters/mellojoy';
import { Controller, type Bridge } from '../../src/content/controller';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import type { Product } from '../../src/types';
import type { CtxResponse } from '../../src/types/messages';
import { LIVE_PRODUCT, makeService } from './helpers';

const ORIGIN = 'https://www.mellojoyjapan.com';
const SALE = new Date('2026-12-05T03:00:00Z').getTime();
const PRODUCT: Product = { ...LIVE_PRODUCT, url: `${ORIGIN}/`, name: '大福', maxPrice: null, titleKeyword: '大福', optionKeywords: ['ブルーベリー', 'グアバ'] };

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

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

async function setup(opts: { autoPurchase?: boolean; saleStarted?: boolean; product?: Product } = {}) {
  const ctx = makeService();
  await ctx.store.setProduct(opts.product ?? PRODUCT);
  await ctx.store.setSettings({ ...DEFAULT_SETTINGS, autoPurchase: opts.autoPurchase ?? true });
  await ctx.service.handle({ t: 'start', mode: 'live' });
  if (opts.saleStarted !== false) await ctx.store.patchRun({ lastSaleAt: SALE });
  const storage = memoryStorage();
  const make = (href: string) => {
    const navigate = vi.fn();
    const controller = new Controller({ adapter: MellojoyAdapter, doc: document, href: () => href, bridge: bridgeFor(ctx.service), navigate, pollMs: 0, random: () => 0.5, storage });
    return { controller, navigate };
  };
  return { ...ctx, storage, make };
}

const listing = (items: { path: string; title: string }[]) => {
  document.head.innerHTML = '';
  document.body.innerHTML = `<ul>${items.map((i) => `<li class="card"><a href="${i.path}"><img alt=""></a><h3>${i.title}</h3></li>`).join('')}</ul>`;
};

beforeEach(() => {
  resetMellojoyState();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(SALE + 2000);
});
afterEach(() => {
  vi.useRealTimers();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('一覧ページ → 商品名のキーワードで商品を探して開く', () => {
  it('キーワードを含む商品へ移動する(全角・半角・空白の違いは無視)', async () => {
    listing([
      { path: '/products/a035', title: 'Mellojoy - もちもちもち【A035】' },
      { path: '/products/a050', title: 'Mellojoy - クリームまみれ　大福 シリーズ【A050】' },
    ]);
    const s = await setup();
    const { controller, navigate } = s.make(`${ORIGIN}/`);
    await controller.start();
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(`${ORIGIN}/products/a050`);
  });

  it('商品名のキーワードが複数あるとき、上の行が優先。どれか1つを含む商品を開く', async () => {
    const items = [
      { path: '/products/a040', title: 'Mellojoy - ムースクリーム【A040】' },
      { path: '/products/a050', title: 'Mellojoy - クリームまみれ大福【A050】' },
    ];
    // 上の行(大福)が優先: 一覧では、ムースクリームのほうが先に並んでいても、大福を開く
    listing(items);
    const s1 = await setup({ product: { ...PRODUCT, titleKeyword: '大福\nムースクリーム' } });
    const a = s1.make(`${ORIGIN}/`);
    await a.controller.start();
    expect(a.navigate).toHaveBeenCalledWith(`${ORIGIN}/products/a050`);
    // 上の行が一覧に無ければ、次の行で探す
    listing(items);
    const s2 = await setup({ product: { ...PRODUCT, titleKeyword: '存在しない商品\nムースクリーム' } });
    const b = s2.make(`${ORIGIN}/`);
    await b.controller.start();
    expect(b.navigate).toHaveBeenCalledWith(`${ORIGIN}/products/a040`);
    // どれも無ければ、開かない(一覧を読み直す)
    listing(items);
    const s3 = await setup({ product: { ...PRODUCT, titleKeyword: '存在しない商品\nこれも無い' } });
    const c = s3.make(`${ORIGIN}/`);
    await c.controller.start();
    expect(c.navigate).not.toHaveBeenCalled();
    c.controller.stop();
  });

  it('見つからないときは、間隔を空けて一覧を再読み込みする', async () => {
    listing([{ path: '/products/a035', title: 'もちもちもち' }]);
    const s = await setup();
    const { controller, navigate } = s.make(`${ORIGIN}/`);
    await controller.start();
    expect(navigate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RELOAD_POLICY.intervalMs + 500);
    expect(navigate).toHaveBeenCalledWith(`${ORIGIN}/`);
    controller.stop();
  });

  it('販売開始の前や、自動購入がオフのときは、何もしない', async () => {
    listing([{ path: '/products/a050', title: '大福' }]);
    const before = await setup({ saleStarted: false });
    const a = before.make(`${ORIGIN}/`);
    await a.controller.start();
    await vi.advanceTimersByTimeAsync(RELOAD_POLICY.intervalMs * 3);
    expect(a.navigate).not.toHaveBeenCalled();
    a.controller.stop();

    const off = await setup({ autoPurchase: false });
    const b = off.make(`${ORIGIN}/`);
    await b.controller.start();
    await vi.advanceTimersByTimeAsync(RELOAD_POLICY.intervalMs * 3);
    expect(b.navigate).not.toHaveBeenCalled();
    b.controller.stop();
  });

  it('一度開いた商品は、もう一度開かない', async () => {
    listing([{ path: '/products/a050', title: '大福' }]);
    const s = await setup();
    await s.make(`${ORIGIN}/`).controller.start();
    const again = s.make(`${ORIGIN}/`);
    await again.controller.start();
    expect(again.navigate).not.toHaveBeenCalled(); // 同じ商品は開かず、再読み込みを待つ
    again.controller.stop();
  });
});

describe('原因の特定のためのログ(診断ログ)', () => {
  it('一覧ページの読み取り結果を記録し、同じ内容は繰り返さない', async () => {
    listing([{ path: '/products/a035', title: 'もちもちもち【A035】' }]);
    const s = await setup();
    const { controller } = s.make(`${ORIGIN}/`);
    await controller.start();
    await controller.evaluate();
    await controller.evaluate();
    const diag = (await s.store.getLogs()).filter((l) => l.state === 'diag');
    expect(diag.length).toBe(1);
    expect(diag[0]!.event).toContain('ページ=listing');
    expect(diag[0]!.event).toContain('商品リンク=1件');
    expect(diag[0]!.event).toContain('キーワード一致=0件');
    expect(diag[0]!.event).toContain('自動購入=ON');
    controller.stop();
  });

  it('商品ページでは、購入フォーム・ボタン・選択肢・在庫・価格の読み取りを記録する', async () => {
    document.head.innerHTML = '<meta property="og:price:amount" content="2799">';
    document.body.innerHTML = `<h1>大福</h1><form action="/cart/add"><input type="radio" name="o" id="o1" value="1" checked><label for="o1">マンゴー</label><input type="radio" name="o" id="o2" value="2" disabled><label for="o2">ブルーベリー</label><button type="submit" name="add" disabled>売り切れ</button></form>`;
    const s = await setup({ product: { ...PRODUCT, optionKeywords: [] } });
    const { controller } = s.make(`${ORIGIN}/products/a050`);
    await controller.start();
    const diag = (await s.store.getLogs()).filter((l) => l.state === 'diag');
    expect(diag.length).toBeGreaterThanOrEqual(1);
    const text = diag[0]!.event;
    for (const w of ['購入フォーム=あり', '追加ボタン=「売り切れ」(押せない)', '今すぐ購入=なし', '選択肢=2個', '●マンゴー', '○×ブルーベリー', '在庫の読み取り=out', '価格=2799']) expect(text).toContain(w);
    controller.stop();
  });
});

describe('商品ページ → 選びたい種類を、優先順に選ぶ', () => {
  const productPage = (opts: { blueberryAvail: boolean; guavaAvail: boolean; checked?: string }) => {
    document.head.innerHTML = '<meta property="og:price:amount" content="2799">';
    const radio = (id: string, text: string, avail: boolean) =>
      `<input type="radio" name="opt" id="${id}" value="${id}" ${avail ? '' : 'disabled class="disabled"'} ${opts.checked === id ? 'checked' : ''}><label for="${id}">${text}${avail ? '' : '(売り切れ)'}</label>`;
    document.body.innerHTML = `<h1>大福シリーズ</h1><form action="/cart/add" method="post">${radio('o1', 'マンゴー', true)}${radio('o2', 'ブルーベリー', opts.blueberryAvail)}${radio('o3', 'グアバ', opts.guavaAvail)}<input name="quantity" value="1"><button type="submit" name="add">カートに追加</button></form>`;
  };

  it('第1希望が選べるときは、それを選んでから、カートに追加する', async () => {
    productPage({ blueberryAvail: true, guavaAvail: true, checked: 'o1' });
    const addClick = vi.fn();
    document.querySelector('button[name="add"]')!.addEventListener('click', addClick);
    const s = await setup();
    const { controller } = s.make(`${ORIGIN}/products/a050`);
    await controller.start();
    expect((document.getElementById('o2') as HTMLInputElement).checked).toBe(true);
    expect(addClick).not.toHaveBeenCalled(); // 種類を切り替えた直後は、表示が変わるのを待つ
    await vi.advanceTimersByTimeAsync(900);
    await controller.evaluate();
    expect(addClick).toHaveBeenCalledTimes(1);
    controller.stop();
  });

  it('第1希望が売り切れなら、第2希望を選ぶ', async () => {
    productPage({ blueberryAvail: false, guavaAvail: true, checked: 'o1' });
    const s = await setup();
    const { controller } = s.make(`${ORIGIN}/products/a050`);
    await controller.start();
    expect((document.getElementById('o3') as HTMLInputElement).checked).toBe(true);
    controller.stop();
  });

  it('どちらも選べないときは、買わずに待って、再読み込みする', async () => {
    productPage({ blueberryAvail: false, guavaAvail: false, checked: 'o1' });
    const addClick = vi.fn();
    document.querySelector('button[name="add"]')!.addEventListener('click', addClick);
    const s = await setup();
    const { controller, navigate } = s.make(`${ORIGIN}/products/a050`);
    await controller.start();
    expect(addClick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RELOAD_POLICY.intervalMs + 500);
    expect(navigate).toHaveBeenCalledWith(`${ORIGIN}/products/a050`);
    controller.stop();
  });

  it('同じ商品ページを3回読み直しても買えないときは、一覧へ戻る', async () => {
    productPage({ blueberryAvail: false, guavaAvail: false, checked: 'o1' });
    const s = await setup();
    const hkey = (runId: string) => `stock-assist:hits:${runId}:${SALE}:/products/a050`;
    const runId = (await s.store.getFlow())!.runId;
    s.storage.setItem(hkey(runId), '3');
    const { controller, navigate } = s.make(`${ORIGIN}/products/a050`);
    await controller.start();
    await vi.advanceTimersByTimeAsync(RELOAD_POLICY.intervalMs + 500);
    expect(navigate).toHaveBeenCalledWith(`${ORIGIN}/`);
    controller.stop();
  });

  it('キーワードを設定していないときは、種類を選ばない', async () => {
    productPage({ blueberryAvail: true, guavaAvail: true, checked: 'o1' });
    const s = await setup({ product: { ...PRODUCT, optionKeywords: [] } });
    const { controller } = s.make(`${ORIGIN}/products/a050`);
    await controller.start();
    expect((document.getElementById('o1') as HTMLInputElement).checked).toBe(true);
    controller.stop();
  });
});
