import { chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEFAULT_CONFIG, type MockConfig } from '../../mock-store/src/state';

export const DIST = resolve(process.cwd(), 'dist');

/**
 * Playwright 同梱 Chromium の実行ファイル。
 * 環境によっては %LOCALAPPDATA%\ms-playwright 配下から直接起動できない(SxS エラー)ことがあるため、
 * STOCK_ASSIST_CHROMIUM で別の場所にコピーしたものを指定できる。未指定時は Playwright 標準を使う。
 */
const CUSTOM_CHROMIUM = process.env['STOCK_ASSIST_CHROMIUM'] ?? join(homedir(), 'pw-chromium', 'chrome.exe');

export interface Ext {
  context: BrowserContext;
  id: string;
  sw: Worker;
  userDataDir: string;
  url(path: string): string;
  close(removeProfile?: boolean): Promise<void>;
}

export async function launch(userDataDir?: string): Promise<Ext> {
  const dir = userDataDir ?? mkdtempSync(join(tmpdir(), 'stock-assist-e2e-'));
  const context = await chromium.launchPersistentContext(dir, {
    ...(existsSync(CUSTOM_CHROMIUM) ? { executablePath: CUSTOM_CHROMIUM } : { channel: 'chromium' as const }),
    headless: true,
    viewport: { width: 1000, height: 800 },
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const id = new URL(sw.url()).host;
  return {
    context,
    id,
    sw,
    userDataDir: dir,
    url: (p) => `chrome-extension://${id}/${p}`,
    async close(removeProfile = true) {
      await context.close();
      if (removeProfile) rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function openPanel(ext: Ext): Promise<Page> {
  const page = await ext.context.newPage();
  await page.setViewportSize({ width: 420, height: 860 });
  await page.goto(ext.url('sidepanel.html'));
  await page.waitForSelector('#status');
  return page;
}

/** 模擬サイトの設定を書き換える(模擬サイトと同じオリジンの localStorage を使う) */
export async function setMock(ext: Ext, patch: Partial<MockConfig>): Promise<void> {
  const page = await ext.context.newPage();
  await page.goto(ext.url('mock-store/admin.html'));
  await page.evaluate(
    ([cfg]) => {
      localStorage.removeItem('mock:cart');
      localStorage.removeItem('mock:session');
      localStorage.removeItem('mock:queueStart');
      localStorage.setItem('mock:config', JSON.stringify(cfg));
    },
    [{ ...DEFAULT_CONFIG, ...patch }] as const,
  );
  await page.close();
}

export interface DemoProductOverrides {
  quantity?: number;
  maxPrice?: number | null;
  enabled?: boolean;
}

/** パネルから「デモ開始」メッセージを送る(UIボタンを使わずに条件を細かく指定したいとき用) */
export async function startDemo(panel: Page, ext: Ext, o: DemoProductOverrides = {}): Promise<void> {
  const product = {
    id: 'demo',
    name: '限定ぬいぐるみ「ステラ」(模擬商品)',
    url: ext.url('mock-store/product.html?id=limited-01'),
    quantity: o.quantity ?? 1,
    maxPrice: o.maxPrice === undefined ? 5000 : o.maxPrice,
    enabled: o.enabled ?? true,
  };
  const res = await panel.evaluate(
    (p) => chrome.runtime.sendMessage({ t: 'start', mode: 'demo', demoProduct: p }),
    product,
  );
  if (!(res as { ok: boolean }).ok) throw new Error(`start failed: ${JSON.stringify(res)}`);
}

export async function openProductTab(ext: Ext): Promise<Page> {
  const page = await ext.context.newPage();
  await page.goto(ext.url('mock-store/product.html?id=limited-01'));
  return page;
}

export async function storageGet<T = unknown>(ext: Ext, key: string): Promise<T | undefined> {
  return ext.sw.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key) as Promise<T | undefined>;
}

export interface RunLike { running: boolean; status: string; lastError: string | null; mode: string; nextSaleAt: number | null }
export interface FlowLike { step: string; cartAttempted: boolean; timestamps: Record<string, number>; stopCode: string | null }
export interface LogLike { event: string; state: string; error?: string; durationMs?: number }

export const getRun = (ext: Ext) => storageGet<RunLike>(ext, 'run');
export const getFlow = (ext: Ext) => storageGet<FlowLike>(ext, 'flow');
export const getLogs = async (ext: Ext) => (await storageGet<LogLike[]>(ext, 'logs')) ?? [];

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function mockCart(ext: Ext): Promise<{ qty: number; other: boolean }> {
  const page = await ext.context.newPage();
  await page.goto(ext.url('mock-store/admin.html'));
  const cart = await page.evaluate(() => JSON.parse(localStorage.getItem('mock:cart') ?? '{"qty":0,"other":false}'));
  await page.close();
  return cart;
}
