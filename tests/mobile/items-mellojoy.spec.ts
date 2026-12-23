import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { installUserscript, IPHONE, launchBrowser, tid, type GmStore } from './support';

/**
 * Mellojoy 版(StockAssist-Mobile.dev.user.js)の、複数のアイテム(2026-12-12)。
 * 本物のお店には一切接続しない: www.mellojoyjapan.com への要求は、すべてテストの中で作った返事で終わらせる(302 は使わない)。
 */
const APP = resolve(process.cwd(), 'dist-mobile/StockAssist-Mobile.dev.user.js');
const ORIGIN = 'https://www.mellojoyjapan.com';
const HEAD = '<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>';
const LIST = `${HEAD}<body><ul>
  <li class="card"><a href="/products/h-usagi">ハロウィン マスコット(うさぎ)</a></li>
  <li class="card"><a href="/products/h-hachi">ハロウィン マスコット(ハチワレ)</a></li>
  <li class="card"><a href="/products/x-usagi">クリスマス(うさぎ)</a></li></ul></body></html>`;

let browser: Browser;
let context: BrowserContext;
let page: Page;
let store: GmStore;
const outside: string[] = [];
const hits: string[] = [];

test.beforeAll(async () => {
  browser = await launchBrowser();
});
test.afterAll(async () => {
  await browser.close();
});
test.afterEach(async () => {
  await context?.close();
});

async function open(seed: Record<string, unknown>) {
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
    hits.push(u);
    const path = new URL(u).pathname;
    if (path === '/products/h-usagi.js') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ title: 'ハロウィン マスコット(うさぎ)', variants: [{ id: 101, title: 'Default Title', available: true, price: 150000 }] }) });
    if (path === '/products/h-hachi.js') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ title: 'ハロウィン マスコット(ハチワレ)', variants: [{ id: 202, title: 'Default Title', available: true, price: 150000 }] }) });
    if (path === '/cart.js') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' });
    if (path.startsWith('/cart/')) return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: `${HEAD}<body><h1>チェックアウト(テスト用の偽ページ)</h1></body></html>` });
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: LIST });
  });
  await installUserscript(context, APP, store);
  page = await context.newPage();
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => !!(window as any).__stockAssist);
}

test('Mellojoy 版・複数のアイテム: 設定(商品名+詳細+個数)を保存できる。Mellojoy 版の文言はそのまま(本物のお店には接続しない)', async () => {
  await open({});
  await tid(page, 'tab-settings').click();
  await expect(page.locator('#stock-assist-host .title')).toHaveText('メロジョイ購入ツール');
  await expect(tid(page, 'f-time')).toHaveValue('12:00');
  await tid(page, 'mode-manual').click(); // これまでの「URL を自分で入力する」方法(v1.6.0 から既定は「一覧から選ぶ」)
  await tid(page, 'f-url').fill(`${ORIGIN}/`);
  await tid(page, 'f-keyword').fill('ハロウィン');
  if (!(await tid(page, 'detail-box').evaluate((e) => (e as HTMLDetailsElement).open))) await tid(page, 'detail-toggle').click(); // 詳細設定は、ふだんは折り畳み
  await tid(page, 'f-options').fill('うさぎ');
  await tid(page, 'item-add').click();
  await tid(page, 'item-keyword-0').fill('ハロウィン');
  await tid(page, 'item-detail-0').fill('ハチワレ、ちいかわ');
  await tid(page, 'item-qty-0').fill('2');
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  const saved = JSON.parse(store.data.get('stock-assist:product')!) as { items: unknown[] };
  expect(saved.items).toEqual([
    { keyword: 'ハロウィン', detail: ['うさぎ'], quantity: 1 },
    { keyword: 'ハロウィン', detail: ['ハチワレ', 'ちいかわ'], quantity: 2 },
  ]);
  expect(outside).toEqual([]);
});

test('Mellojoy 版・複数のアイテム: 販売開始の直後、一覧から商品を見つけ、1つ目を1個だけカートのリンクで開く(v1.6.3。残りは順番待ちの間に)', async () => {
  const now = Date.now();
  await open({
    settings: { saleTime: '12:00', days: [0, 1, 2, 3, 4, 5, 6], leadMinutes: 5, notifyLead: false, notifyStock: true, soundEnabled: false, autoPurchase: true },
    product: {
      id: 'p1', name: 'ハロウィン ほか1件', url: `${ORIGIN}/`, quantity: 1, maxPrice: null, enabled: true, titleKeyword: 'ハロウィン', optionKeywords: ['うさぎ'],
      items: [
        { keyword: 'ハロウィン', detail: ['うさぎ'], quantity: 1 },
        { keyword: 'ハロウィン', detail: ['ハチワレ'], quantity: 2 },
      ],
    },
    run: { running: true, mode: 'live', status: 'waiting', startedAt: now - 60_000, nextSaleAt: now + 86_000_000, lastSaleAt: now - 300, lastError: null },
    flow: { runId: 'r1', step: 'watching', cartAttempted: false, detectedAt: null, timestamps: {}, stopCode: null },
  });
  await page.waitForURL(`${ORIGIN}/cart/101:1`, { timeout: 10_000 });
  expect(hits.some((u) => u.includes('/products/x-usagi'))).toBe(false);
  expect(outside).toEqual([]);
});
