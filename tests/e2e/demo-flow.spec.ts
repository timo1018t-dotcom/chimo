import { expect, test } from '@playwright/test';
import {
  getFlow,
  getLogs,
  getRun,
  launch,
  mockCart,
  openPanel,
  openProductTab,
  setMock,
  sleep,
  startDemo,
  storageGet,
  type Ext,
} from './support';

let ext: Ext;
test.beforeEach(async () => {
  ext = await launch();
});
test.afterEach(async () => {
  await ext.close();
});

async function waitForRunEnd(timeout = 30_000) {
  await expect.poll(async () => (await getRun(ext))?.running, { timeout }).toBe(false);
}

const hasPage = (frag: string) => ext.context.pages().some((p) => p.url().includes(frag));

test('正常系: パネルの「テストモード」ボタンから、在庫復活→カート→チェックアウト→順番待ち→支払い画面まで進む', async () => {
  const panel = await openPanel(ext);
  await panel.click('#btn-demo');

  // 商品ページが開き、在庫なしの間は「在庫なし」と表示される
  await expect(panel.locator('#status')).toHaveText('在庫なし', { timeout: 10_000 });

  // 約10秒後に在庫が復活し、支払い画面まで自動で進む(決済はしない)
  await expect.poll(() => hasPage('payment.html'), { timeout: 40_000 }).toBe(true);
  await waitForRunEnd();

  const flow = await getFlow(ext);
  expect(flow?.step).toBe('done');
  expect(flow?.cartAttempted).toBe(true);
  const t = flow!.timestamps;
  for (const k of ['T0', 'T1', 'T2', 'T3', 'T4', 'T5']) expect(t[k], k).toBeGreaterThan(0);
  expect(t['T1']! >= t['T0']!).toBe(true);
  expect(t['T4']! >= t['T3']!).toBe(true);

  expect(await mockCart(ext)).toMatchObject({ qty: 1 }); // 二重にカートへ入っていない
  const payment = ext.context.pages().find((p) => p.url().includes('payment.html'))!;
  await expect(payment.locator('#pay')).toBeVisible(); // 決済ボタンは押されていない
  expect(payment.url()).toContain('payment.html');

  const events = (await getLogs(ext)).map((l) => l.event);
  expect(events).toEqual(expect.arrayContaining(['デモ開始', '在庫を検知', '支払い画面へ引き渡し']));
  expect(events.some((e) => e.startsWith('通知:'))).toBe(true);
  expect(await storageGet<unknown[]>(ext, 'metrics')).toHaveLength(1);
});

test('異常系: 価格上限を超えると、カートに入れずに停止して理由を表示する', async () => {
  await setMock(ext, { restockAt: Date.now() + 2500, price: 9000 });
  const panel = await openPanel(ext);
  await startDemo(panel, ext, { maxPrice: 5000 });
  await openProductTab(ext);
  await waitForRunEnd();
  expect((await getRun(ext))?.lastError).toBe('price_exceeded');
  expect(await mockCart(ext)).toMatchObject({ qty: 0 });
  await panel.reload();
  await expect(panel.locator('#error-box')).toContainText('価格が上限を超えています');
  await expect(panel.locator('#status')).toHaveText('エラー');
});

test('異常系: 希望数量が購入上限を超える場合は停止する(数量制限は回避しない)', async () => {
  await setMock(ext, { restockAt: Date.now() + 2500, perOrderLimit: 1 });
  const panel = await openPanel(ext);
  await startDemo(panel, ext, { quantity: 2 });
  await openProductTab(ext);
  await waitForRunEnd();
  expect((await getRun(ext))?.lastError).toBe('quantity_limit');
  expect(await mockCart(ext)).toMatchObject({ qty: 0 });
});

test('異常系: 認証(ログイン)画面が出たら停止する。入力はしない', async () => {
  await setMock(ext, { restockAt: Date.now() + 2500, authRequired: true });
  const panel = await openPanel(ext);
  await startDemo(panel, ext);
  const page = await openProductTab(ext);
  await waitForRunEnd();
  expect((await getRun(ext))?.lastError).toBe('auth_required');
  await expect.poll(() => page.url()).toContain('login.html');
  await expect(page.locator('input[type=password]')).toHaveValue('');
});

test('異常系: サーバーエラー画面で停止する', async () => {
  await setMock(ext, { restockAt: Date.now() + 2500 });
  const panel = await openPanel(ext);
  await startDemo(panel, ext);
  await openProductTab(ext);
  // 在庫復活後、カート追加の応答がエラーになる状況を再現
  await sleep(500);
  await setMock(ext, { restockAt: Date.now() + 2500, serverError: true, latencyMs: 0 });
  await waitForRunEnd();
  expect((await getRun(ext))?.lastError).toBe('server_error');
});

test('異常系: アクセス制限(CAPTCHA)は回避せず停止する', async () => {
  await setMock(ext, { restockAt: Date.now() + 2500, accessRestricted: true });
  const panel = await openPanel(ext);
  await startDemo(panel, ext);
  await openProductTab(ext);
  await waitForRunEnd();
  expect((await getRun(ext))?.lastError).toBe('access_restricted');
});

test('異常系: 商品ページの構造が変わると「確認が必要」になり、自動操作しない', async () => {
  await setMock(ext, { restockAt: Date.now() + 1500, structureChanged: true });
  const panel = await openPanel(ext);
  await startDemo(panel, ext);
  await openProductTab(ext);
  await sleep(4000);
  const run = await getRun(ext);
  expect(run?.running).toBe(true);
  expect(run?.status).toBe('needs_check');
  expect(await mockCart(ext)).toMatchObject({ qty: 0 });
  await panel.reload();
  await expect(panel.locator('#status')).toHaveText('確認が必要');
});

test('異常系: 販売終了なら停止する', async () => {
  await setMock(ext, { ended: true });
  const panel = await openPanel(ext);
  await startDemo(panel, ext);
  await openProductTab(ext);
  await waitForRunEnd();
  expect((await getRun(ext))?.lastError).toBe('sale_ended');
  expect((await getRun(ext))?.status).toBe('ended');
});

test('異常系: カートに別商品が混入していたらチェックアウトに進まず停止する', async () => {
  await setMock(ext, { restockAt: Date.now() + 2500, injectOtherItem: true });
  const panel = await openPanel(ext);
  await startDemo(panel, ext);
  await openProductTab(ext);
  await waitForRunEnd();
  expect((await getRun(ext))?.lastError).toBe('product_mismatch');
  expect(hasPage('payment.html')).toBe(false);
});

test('順番待ち: 待機し、順番が来たら支払い画面に進む(回避しない)', async () => {
  await setMock(ext, { restockAt: Date.now() + 2000, queueSec: 4 });
  const panel = await openPanel(ext);
  await startDemo(panel, ext);
  const page = await openProductTab(ext);
  await expect.poll(() => page.url(), { timeout: 20_000 }).toContain('queue.html');
  // 順番待ち中も実行中のまま
  expect((await getRun(ext))?.running).toBe(true);
  expect((await getFlow(ext))?.step).toBe('queued');
  await expect.poll(() => page.url(), { timeout: 20_000 }).toContain('payment.html');
  await waitForRunEnd();
  expect((await getFlow(ext))?.step).toBe('done');
});

test('通信遅延: 応答が遅くても二重にカート追加せず完了する', async () => {
  await setMock(ext, { restockAt: Date.now() + 2000, latencyMs: 1500 });
  const panel = await openPanel(ext);
  await startDemo(panel, ext);
  await openProductTab(ext);
  await expect.poll(() => hasPage('payment.html'), { timeout: 30_000 }).toBe(true);
  expect(await mockCart(ext)).toMatchObject({ qty: 1 });
});

test('通信切断(オフライン)でも、ローカルで完結する模擬サイトでは動作する(クラッシュしない)', async () => {
  await setMock(ext, { restockAt: Date.now() + 2500 });
  const panel = await openPanel(ext);
  await startDemo(panel, ext);
  await openProductTab(ext);
  await ext.context.setOffline(true);
  await expect.poll(() => hasPage('payment.html'), { timeout: 30_000 }).toBe(true);
  await ext.context.setOffline(false);
});

test('手動停止: 停止後に在庫が復活しても何もしない', async () => {
  await setMock(ext, { restockAt: Date.now() + 3000 });
  const panel = await openPanel(ext);
  await startDemo(panel, ext);
  await openProductTab(ext);
  await panel.reload();
  await panel.click('#btn-stop');
  await expect(panel.locator('#status')).toHaveText('停止中');
  await sleep(5000); // 在庫復活後
  expect(await mockCart(ext)).toMatchObject({ qty: 0 });
  expect((await getRun(ext))?.status).toBe('stopped');
});
