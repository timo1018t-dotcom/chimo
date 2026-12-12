import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { installUserscript, IPHONE, launchBrowser, PAGE_HTML, tid } from './support';

/**
 * 実機検証版(StockAssist-Mobile-VERIFY.user.js)のテスト。
 * 本番ドメイン(www.mellojoyjapan.com)だけで動く版なので、実際のサイトには接続せず、
 * Playwright の通信の差し替えで「そのドメインに見えるテスト用ページ」を返して確認する。
 */
const FILE = resolve(process.cwd(), 'dist-mobile/StockAssist-Mobile-VERIFY.user.js');
const URL_REAL = 'https://www.mellojoyjapan.com/products/test-item';

let browser: Browser;
let context: BrowserContext;
const outside: string[] = [];

test.beforeAll(async () => {
  browser = await launchBrowser();
});
test.afterAll(async () => {
  await browser.close();
});
test.afterEach(async () => {
  await context?.close();
});

async function open(opts: { clockAt?: number } = {}): Promise<Page> {
  outside.length = 0;
  context = await browser.newContext({ ...IPHONE });
  // 本物のサイトには一切接続しない: そのドメインへの要求は、テスト用ページを返して終わりにする
  await context.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith('https://www.mellojoyjapan.com/')) return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: PAGE_HTML });
    outside.push(u);
    return route.abort();
  });
  const store = { data: new Map<string, string>() };
  store.data.set('stock-assist:ui-prefs', JSON.stringify({ expanded: true, tutorialDone: true }));
  await installUserscript(context, FILE, store);
  const page = await context.newPage();
  if (opts.clockAt !== undefined) await page.clock.install({ time: opts.clockAt });
  await page.goto(URL_REAL);
  return page;
}

test('実機検証版: ライセンス認証なしで使え、デモが最後まで動く。本物のサイトへは何も送らない', async () => {
  const page = await open();
  await expect(tid(page, 'start')).toBeVisible();
  await expect(tid(page, 'lic-key')).toHaveCount(0); // 認証画面は出ない
  await tid(page, 'demo').click();
  for (const s of ['normal', 'price', 'limit', 'neterror', 'auth', 'captcha', 'soldout', 'structure', 'queue']) await expect(tid(page, `scn-${s}`)).toBeVisible();
  await tid(page, 'scn-normal').click();
  await expect(tid(page, 'demo-status')).toHaveText('完了', { timeout: 40_000 });
  expect(outside).toEqual([]); // 外部への通信なし(認証サーバーも無い)
});

test('実機検証版: 期限(作成から14日)を過ぎると、何も表示しない', async () => {
  const js = readFileSync(FILE, 'utf8');
  const hex = /Date\.now\(\)>(0x[0-9a-f]+)/.exec(js)?.[1];
  expect(hex, '期限の定数がビルドに含まれる').toBeTruthy();
  const expiresAt = Number(hex);
  const days = (expiresAt - Date.now()) / 86_400_000;
  expect(days).toBeGreaterThan(13);
  expect(days).toBeLessThanOrEqual(14.01);

  const after = await open({ clockAt: expiresAt + 3_600_000 });
  await after.waitForTimeout(800);
  expect(await after.locator('#stock-assist-host').count()).toBe(0);
  await context.close();

  const before = await open({ clockAt: expiresAt - 3_600_000 });
  await expect(tid(before, 'start')).toBeVisible();
});

test('実機検証版: 本番ドメイン以外では動かない', async () => {
  const page = await open();
  await page.goto('about:blank');
  expect(await page.locator('#stock-assist-host').count()).toBe(0);
  const js = readFileSync(FILE, 'utf8');
  expect(js).not.toMatch(/localhost|127\.0\.0\.1/);
  expect(js).not.toContain('__stockAssist');
});
