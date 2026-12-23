import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { installUserscript, IPHONE, launchBrowser, tid, type GmStore } from './support';

/**
 * ちいかわマーケット版(StockAssist-Mobile-Chiikawa.dev.user.js)の検証。事前に `npm run build:mobile:chiikawa` が必要。
 * 本物のお店には一切接続しない: chiikawamarket.jp への要求は、すべてテストの中で作った返事で終わらせる(302 は使わない)。
 * それ以外への要求は、すべて止めて記録する(何も外へ出ていないことを確かめる)。
 */
const APP = resolve(process.cwd(), 'dist-mobile/StockAssist-Mobile-Chiikawa.dev.user.js');
const ORIGIN = 'https://chiikawamarket.jp';
const HANDLE = '4571609413806';
const VID = 67759174680817;
const PRODUCT_URL = `${ORIGIN}/products/${HANDLE}`;

const HEAD = '<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta property="og:price:amount" content="3,080"></head>';
const PRODUCT_HTML = `${HEAD}<body><main><div class="product__info-container"><h1>ちいかわ マスコットセット(テスト)</h1>
  <form method="post" action="/cart/add" id="product-form-installment-template--1__main" class="installment"><input type="hidden" name="id" value="${VID}"></form>
  <p class="quantity_limit">※1会計につき1個まで購入可</p><div class="btn-preopen">12/18(金)11時 販売開始予定</div></div></main></body></html>`;
const CHECKOUT_HTML = `${HEAD}<body><h1>チェックアウト(テスト用の偽ページ)</h1></body></html>`;
const productJs = (available: boolean) =>
  JSON.stringify({ id: 1, title: 'ちいかわ マスコットセット(テスト)', tags: ['1個/1会計'], variants: [{ id: VID, title: 'Default Title', available, price: 308000 }] });

let browser: Browser;
let context: BrowserContext;
let page: Page;
let store: GmStore;
const outside: string[] = [];
const hits: { url: string; at: number }[] = [];

test.beforeAll(async () => {
  browser = await launchBrowser();
});
test.afterAll(async () => {
  await browser.close();
});
test.afterEach(async () => {
  await context?.close();
});

async function open(seed: Record<string, unknown>, opts: { availableFrom?: number } = {}) {
  outside.length = 0;
  hits.length = 0;
  store = { data: new Map() };
  for (const [k, v] of Object.entries({ 'ui-prefs': { expanded: true, tutorialDone: true }, schema: 1, ...seed })) store.data.set(`stock-assist:${k}`, JSON.stringify(v));
  context = await browser.newContext({ ...IPHONE });
  let jsCount = 0;
  await context.route('**/*', (route) => {
    const u = route.request().url();
    if (!u.startsWith(`${ORIGIN}/`)) {
      outside.push(u);
      return route.abort();
    }
    hits.push({ url: u, at: Date.now() });
    const path = new URL(u).pathname;
    if (path === `/products/${HANDLE}.js`) {
      jsCount++;
      return route.fulfill({ status: 200, contentType: 'application/json', body: productJs(opts.availableFrom !== undefined && jsCount >= opts.availableFrom) });
    }
    if (path === '/cart.js') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' });
    if (path.startsWith('/cart/')) return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: CHECKOUT_HTML });
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: PRODUCT_HTML });
  });
  await installUserscript(context, APP, store);
  page = await context.newPage();
  await page.goto(PRODUCT_URL);
  await page.waitForFunction(() => !!(window as any).__stockAssist);
}

const SETTINGS = { saleTime: '11:00', days: [0, 1, 2, 3, 4, 5, 6], leadMinutes: 5, notifyLead: false, notifyStock: true, soundEnabled: false, autoPurchase: true };

test('ちいかわマーケット版: 名前・販売開始11:00の初期値・商品ページを登録する案内・更新履歴(本物のお店には接続しない)', async () => {
  await open({});
  await expect(page.locator('#stock-assist-host .title')).toHaveText('Stock Assist Mobile(ちいかわマーケット版)');
  await tid(page, 'tab-settings').click();
  await expect(tid(page, 'f-time')).toHaveValue('11:00');
  await expect(tid(page, 'url-note')).toContainText('発売前から商品ページが開けます');
  await expect(tid(page, 'auto-notice')).toContainText('約0.5秒おき');
  await tid(page, 'from-page').click();
  await expect(tid(page, 'f-url')).toHaveValue(`${PRODUCT_URL}?variant=${VID}`);
  await tid(page, 'tab-about').click();
  await expect(tid(page, 'version')).toContainText('Stock Assist Mobile(ちいかわマーケット版) v1.1.0');
  await expect(page.locator('#stock-assist-host')).toContainText('ちいかわマーケット版の最初の版');
  expect(outside).toEqual([]);
});

test('ちいかわマーケット版: 販売開始の直後、商品データだけを約0.5秒おきに読み、買えたらカートのリンク(1個)でチェックアウトを開く', async () => {
  const now = Date.now();
  await open(
    {
      settings: SETTINGS,
      // 希望数量2 → お店の上限(1会計1個)まで減らす
      product: { id: 'p1', name: 'マスコット', url: PRODUCT_URL, quantity: 2, maxPrice: null, enabled: true, titleKeyword: '', optionKeywords: [] },
      run: { running: true, mode: 'live', status: 'waiting', startedAt: now - 60_000, nextSaleAt: now + 86_000_000, lastSaleAt: now - 300, lastError: null },
      flow: { runId: 'r1', step: 'watching', cartAttempted: false, detectedAt: null, timestamps: {}, stopCode: null },
    },
    { availableFrom: 4 },
  );
  await page.waitForURL(`${ORIGIN}/cart/${VID}:1`, { timeout: 10_000 });
  const js = hits.filter((h) => new URL(h.url).pathname === `/products/${HANDLE}.js`);
  expect(js.length).toBe(4);
  for (let i = 1; i < js.length; i++) expect(js[i]!.at - js[i - 1]!.at).toBeGreaterThanOrEqual(400); // 約0.5秒おき(多少のずれは許す)
  // 一覧ページ・カートへの追加(cart/add.js)は読まない。読んだのは、開いたページ・商品データ・カートの中身の確認・カートのリンクだけ
  const paths = hits.map((h) => new URL(h.url).pathname);
  expect(paths.filter((p) => p.startsWith('/collections') || p === '/cart/add.js')).toEqual([]);
  expect(outside).toEqual([]);
  const logs = JSON.parse(store.data.get('stock-assist:logs') ?? '[]') as { event: string }[];
  expect(logs.map((l) => l.event).join('\n')).toContain('希望数量2個は、お店の購入上限(1会計1個)を超えるため、1個にします');
});

// ------------------------------------------------------------------ 複数のアイテム(2026-12-12)
const pageFor = (title: string, vid: number) =>
  `${HEAD}<body><main><div class="product__info-container"><h1>${title}</h1><form method="post" action="/cart/add" id="product-form-installment-template--1__main" class="installment"><input type="hidden" name="id" value="${vid}"></form><p class="quantity_limit">※1会計につき1個まで購入可</p><div class="btn-preopen">11時 販売開始予定</div></div></main></body></html>`;

async function openMulti(seed: Record<string, unknown>, opts: { available?: boolean; start?: string } = {}) {
  outside.length = 0;
  hits.length = 0;
  store = { data: new Map() };
  for (const [k, v] of Object.entries({ 'ui-prefs': { expanded: true, tutorialDone: true }, schema: 1, ...seed })) store.data.set(`stock-assist:${k}`, JSON.stringify(v));
  context = await browser.newContext({ ...IPHONE });
  await context.route('**/*', (route) => {
    const u = route.request().url();
    if (!u.startsWith(`${ORIGIN}/`)) {
      outside.push(u);
      return route.abort();
    }
    hits.push({ url: u, at: Date.now() });
    const path = new URL(u).pathname;
    const m = /^\/products\/(\d+)(\.js)?$/.exec(path);
    if (m && m[2]) {
      const id = Number(m[1]) * 10;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ title: `商品${m[1]}`, tags: ['1個/1会計'], variants: [{ id, title: 'Default Title', available: opts.available ?? false, price: 77000 }] }) });
    }
    if (path === '/cart.js') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' });
    if (path.startsWith('/cart/')) return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: CHECKOUT_HTML });
    if (m) return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: pageFor(`ハロウィン マスコット(${m[1] === '111' ? 'うさぎ' : 'ハチワレ'})`, Number(m[1]) * 10) });
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: PRODUCT_HTML });
  });
  await installUserscript(context, APP, store);
  page = await context.newPage();
  await page.goto(opts.start ?? `${ORIGIN}/products/111`);
  await page.waitForFunction(() => !!(window as any).__stockAssist);
}

test('複数のアイテム: 商品ページを開いて「アイテムに追加」→ 保存すると、2つのアイテムが保存される。URLの無いアイテムはエラー(本物のお店には接続しない)', async () => {
  await openMulti({});
  await tid(page, 'tab-settings').click();
  await tid(page, 'from-page').click();
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  // 2つ目の商品ページへ
  await page.goto(`${ORIGIN}/products/222`);
  await page.waitForFunction(() => !!(window as any).__stockAssist);
  await tid(page, 'tab-settings').click();
  await expect(tid(page, 'items-note')).toContainText('商品ページのURLが必要です');
  if (!(await tid(page, 'detail-box').evaluate((e) => (e as HTMLDetailsElement).open))) await tid(page, 'detail-toggle').click(); // 詳細設定は、ふだんは折り畳み
  await tid(page, 'item-from-page').click();
  await expect(tid(page, 'item-url-0')).toHaveValue(`${ORIGIN}/products/222?variant=2220`);
  await expect(tid(page, 'item-keyword-0')).toHaveValue('ハロウィン マスコット(ハチワレ)');
  // URLの無いアイテムを足すと、保存できない
  await tid(page, 'item-add').click();
  await tid(page, 'item-keyword-1').fill('ラバーストラップ');
  await tid(page, 'save').click();
  await expect(tid(page, 'err-items')).toContainText('3つ目のアイテム: このお店では、どのアイテムにも商品ページのURLが必要です');
  // 消して保存
  await tid(page, 'item-remove-1').click();
  await expect(tid(page, 'item-1')).toHaveCount(0);
  await tid(page, 'item-qty-0').fill('2');
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  const saved = JSON.parse(store.data.get('stock-assist:product')!) as { name: string; items: unknown[] };
  expect(saved.items).toEqual([
    { keyword: '', detail: [], quantity: 1, url: `${ORIGIN}/products/111?variant=1110` },
    { keyword: 'ハロウィン マスコット(ハチワレ)', detail: [], quantity: 2, url: `${ORIGIN}/products/222?variant=2220` },
  ]);
  expect(saved.name).toContain('ほか1件');
  await page.reload();
  await page.waitForFunction(() => !!(window as any).__stockAssist);
  await tid(page, 'tab-settings').click();
  await expect(tid(page, 'item-qty-0')).toHaveValue('2'); // 保存した内容が出る
  expect(outside).toEqual([]);
});

test('複数のアイテム: 販売開始の直後、2つの商品データを確かめ、買えるものをまとめて1つのチェックアウトで開く', async () => {
  const now = Date.now();
  await openMulti(
    {
      settings: SETTINGS,
      product: {
        id: 'p1', name: 'ハロウィン ほか1件', url: `${ORIGIN}/products/111`, quantity: 1, maxPrice: null, enabled: true, optionKeywords: [],
        items: [
          { keyword: '', detail: [], quantity: 1, url: `${ORIGIN}/products/111` },
          { keyword: '', detail: [], quantity: 3, url: `${ORIGIN}/products/222` },
        ],
      },
      run: { running: true, mode: 'live', status: 'waiting', startedAt: now - 60_000, nextSaleAt: now + 86_000_000, lastSaleAt: now - 300, lastError: null },
      flow: { runId: 'r1', step: 'watching', cartAttempted: false, detectedAt: null, timestamps: {}, stopCode: null },
    },
    { available: true },
  );
  // 2つ目は希望3個だが、お店の上限(1個/1会計)まで減らす
  await page.waitForURL(`${ORIGIN}/cart/1110:1,2220:1`, { timeout: 10_000 });
  const paths = hits.map((h) => new URL(h.url).pathname);
  expect(paths.filter((p) => p.startsWith('/collections') || p === '/cart/add.js')).toEqual([]);
  expect(outside).toEqual([]);
});
