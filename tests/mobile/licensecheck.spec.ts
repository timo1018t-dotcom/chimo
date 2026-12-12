import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { startLicenseServer } from '../license/devServer';
import { installUserscript, IPHONE, launchBrowser, startServer } from './support';

const FILE = resolve(process.cwd(), 'dist-mobile/StockAssist-LicenseCheck.dev.user.js');

test('実機検証スクリプト: 保存・暗号・鍵の保管・通信の結果が画面に出て、コピーできる', async () => {
  const browser = await launchBrowser();
  const site = await startServer();
  const lic = await startLicenseServer();
  const context = await browser.newContext({ ...IPHONE });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site.url.replace(/\/$/, '') }).catch(() => undefined);
  const store = { data: new Map<string, string>() };
  await installUserscript(context, FILE, store);
  const page = await context.newPage();
  await page.goto(site.url);
  const q = (id: string) => page.locator(`#stock-assist-licensecheck >> #${id}`);
  await q('api').fill(lic.url);
  await q('go').click();
  const out = page.locator('#stock-assist-licensecheck >> #out');
  await expect(out).toContainText('通信(認証サーバー)');
  const text = await out.innerText();
  expect(text).toMatch(/\[OK\]\s*保存\(GM ストレージ\)/);
  expect(text).toMatch(/\[OK\]\s*暗号\(非抽出鍵の生成・署名\)/);
  expect(text).toMatch(/\[OK\]\s*鍵の保管\(初回\)/);
  expect(text).toMatch(/\[OK\]\s*通信\(認証サーバー\)/);
  // もう一度実行すると、前回保存した鍵を読み出して署名できる(再読み込み後に相当)
  await page.reload();
  await q('api').fill(lic.url);
  await q('go').click();
  await expect(out).toContainText('鍵の保管(再読み込み後)');
  expect(await out.innerText()).toMatch(/\[OK\]\s*鍵の保管\(再読み込み後\)/);
  expect(await out.innerText()).toContain('前回=1');
  await q('copy').click();
  await context.close();
  await browser.close();
  await site.close();
  await lic.close();
});
