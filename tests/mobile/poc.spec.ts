import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import {
  installUserscript,
  IPHONE,
  JST_MS,
  launchBrowser,
  SCRIPT,
  startServer,
  tid,
  type GmStore,
  type TestServer,
} from './support';

let browser: Browser;
let server: TestServer;
let context: BrowserContext;
let page: Page;
let store: GmStore;

test.beforeAll(async () => {
  browser = await launchBrowser();
  server = await startServer();
  mkdirSync('docs/screenshots', { recursive: true });
});
test.afterAll(async () => {
  await browser.close();
  await server.close();
});

async function open(opts: Parameters<typeof installUserscript>[3] = {}, file = SCRIPT.dev, prefill?: Record<string, unknown>) {
  store = { data: new Map() };
  if (prefill) for (const [k, v] of Object.entries(prefill)) store.data.set(`stock-assist:${k}`, JSON.stringify(v));
  context = await browser.newContext({ ...IPHONE, permissions: [] });
  await installUserscript(context, file, store, opts);
  page = await context.newPage();
  // 固定の日時(日本時間 2026-12-02 11:59:30)で動かす
  await page.clock.install({ time: JST_MS(2026, 12, 2, 11, 59, 30) });
  await page.goto(server.url);
}
test.afterEach(async () => {
  await context?.close();
});

test('対象外ドメイン: 本番ビルドは localhost/127.0.0.1 では何も表示しない', async () => {
  await open({}, SCRIPT.prod);
  await page.waitForLoadState('domcontentloaded');
  await page.clock.runFor(1000);
  expect(await page.locator('#stock-assist-host').count()).toBe(0);
});

test('パネルが1秒以内に表示され、元のページの操作を妨げない', async () => {
  const t0 = Date.now();
  await open();
  await expect(tid(page, 'status')).toBeVisible();
  expect(Date.now() - t0).toBeLessThan(1000 + 400); // ブラウザの起動・遷移分の余裕を含む
  await expect(tid(page, 'status')).toHaveText('停止中');
  // 元のページのボタンは(パネルの外側で)クリックできる
  await page.evaluate(() => {
    (window as unknown as { __clicked: number }).__clicked = 0;
    document.getElementById('orig')!.addEventListener('click', () => ((window as unknown as { __clicked: number }).__clicked += 1));
  });
  await page.locator('#orig').click();
  expect(await page.evaluate(() => (window as unknown as { __clicked: number }).__clicked)).toBe(1);
  // ホストは固定表示でページのスクロールに影響しない
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'docs/screenshots/poc-iphone-expanded.png' });
});

test('折りたたみ・展開ができ、状態が保存される', async () => {
  await open();
  await tid(page, 'collapse').click();
  await expect(tid(page, 'expand')).toBeVisible();
  await page.screenshot({ path: 'docs/screenshots/poc-iphone-collapsed.png' });
  await page.reload();
  await expect(tid(page, 'expand')).toBeVisible(); // 再読み込み後も折りたたみのまま
  await tid(page, 'expand').click();
  await expect(tid(page, 'status')).toBeVisible();
});

test('開始→カウントダウン→販売開始で表示と通知音(画面)が出る', async () => {
  await open();
  await page.clock.pauseAt(JST_MS(2026, 12, 2, 11, 59, 31)); // 時計を止めて、進める量を厳密に制御する
  await tid(page, 'time').fill('12:00');
  await tid(page, 'time').dispatchEvent('change');
  await tid(page, 'start').click();
  await expect(tid(page, 'status')).toHaveText('待機中');
  await expect(tid(page, 'countdown')).toHaveText('00:00:29');
  await page.clock.runFor(10_000);
  await expect(tid(page, 'countdown')).toHaveText('00:00:19');
  await expect(tid(page, 'start')).toBeDisabled();
  await expect(tid(page, 'stop')).toBeEnabled();
  await page.screenshot({ path: 'docs/screenshots/poc-iphone-counting.png' });
  await page.clock.runFor(20_000);
  await expect(tid(page, 'status')).toHaveText('販売開始');
  await expect(tid(page, 'banner')).toContainText('販売開始の時刻');
  await expect(tid(page, 'start')).toBeEnabled();
});

test('停止ボタンでカウントダウンが止まる', async () => {
  await open();
  await tid(page, 'start').click();
  await expect(tid(page, 'status')).toHaveText('待機中');
  await tid(page, 'stop').click();
  await expect(tid(page, 'status')).toHaveText('停止中');
  await expect(tid(page, 'countdown')).toHaveText('--:--:--');
  await page.clock.runFor(60_000);
  await expect(tid(page, 'status')).toHaveText('停止中'); // 時刻を過ぎても発火しない
});

test('設定の保存と、再読み込み後の復元(待機中のまま続く)', async () => {
  await open();
  await tid(page, 'time').fill('12:00');
  await tid(page, 'time').dispatchEvent('change');
  await tid(page, 'start').click();
  await expect(tid(page, 'status')).toHaveText('待機中');
  await page.reload();
  await expect(tid(page, 'status')).toHaveText('待機中');
  await expect(tid(page, 'time')).toHaveValue('12:00');
  await expect(tid(page, 'countdown')).not.toHaveText('--:--:--');
  // 保存された内容(時刻・実行状態)が GM ストレージに入っている
  const saved = JSON.parse(store.data.get('stock-assist:poc-state')!);
  expect(saved).toMatchObject({ saleTime: '12:00', running: true });
});

test('保存方式の診断表示: GM.* が使えるときは GM.* を使う', async () => {
  await open();
  await expect(tid(page, 'diag')).toContainText('保存方式: GM.*');
});

test('GM が無い環境では localStorage に自動フォールバックして保存・復元できる', async () => {
  await open({ gm: 'none' });
  await expect(tid(page, 'diag')).toContainText('保存方式: localStorage');
  await tid(page, 'time').fill('18:30');
  await tid(page, 'time').dispatchEvent('change');
  await page.reload();
  await expect(tid(page, 'time')).toHaveValue('18:30');
});

test('販売開始時刻を過ぎて再読み込みした場合は警告を出し、勝手に再開しない', async () => {
  const past = JST_MS(2026, 12, 2, 11, 50);
  await open({}, SCRIPT.dev, { 'poc-state': { saleTime: '11:50', running: true, targetAt: past, firedFor: null, expanded: true, soundOn: true } });
  await expect(tid(page, 'banner')).toContainText('販売開始時刻を過ぎています');
  await expect(tid(page, 'status')).toHaveText('停止中');
  await page.clock.runFor(5000);
  await expect(tid(page, 'status')).toHaveText('停止中');
});

test('発火済みの時刻は、再読み込みしても二重に通知しない', async () => {
  const target = JST_MS(2026, 12, 2, 12, 0);
  await open({}, SCRIPT.dev, { 'poc-state': { saleTime: '12:00', running: false, targetAt: target, firedFor: target, expanded: true, soundOn: true } });
  await expect(tid(page, 'status')).toHaveText('販売開始');
  await expect(tid(page, 'banner')).toHaveCount(0);
});

test('通知音テスト: AudioContext が使えれば鳴らし、使えなければ画面表示にフォールバック', async () => {
  await open();
  await tid(page, 'sound-test').click();
  await expect(tid(page, 'banner')).toContainText('通知音を鳴らしました');
  await expect(tid(page, 'diag')).toContainText('通知音: running');
  await context.close();

  await open({ noAudio: true });
  await tid(page, 'sound-test').click();
  await expect(tid(page, 'banner')).toContainText('鳴らせませんでした');
  await expect(tid(page, 'status')).toBeVisible(); // 落ちずに動き続ける
});

test('端末通知: 使えない・許可されない環境でも画面表示にフォールバックする', async () => {
  await open();
  await tid(page, 'notif-test').click();
  await expect(tid(page, 'banner')).toContainText(/端末通知/);
});

test('画面が見えなかった時間の警告(バックグラウンド復帰)', async () => {
  await open();
  await tid(page, 'start').click();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.runFor(8000);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(tid(page, 'banner')).toContainText('画面が見えない状態');
});

test('二重表示しない / 外部へ通信しない', async () => {
  const requests: string[] = [];
  store = { data: new Map() };
  context = await browser.newContext(IPHONE);
  await installUserscript(context, SCRIPT.dev, store);
  page = await context.newPage();
  page.on('request', (r) => requests.push(r.url()));
  await page.goto(server.url);
  await expect(tid(page, 'status')).toBeVisible();
  await page.reload();
  expect(await page.locator('#stock-assist-host').count()).toBe(1);
  expect(requests.every((u) => u.startsWith(server.url))).toBe(true);
});

