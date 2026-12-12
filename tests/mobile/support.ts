import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const CHROMIUM = process.env['STOCK_ASSIST_CHROMIUM'] ?? join(homedir(), 'pw-chromium', 'chrome.exe');

export const SCRIPT = {
  dev: resolve(process.cwd(), 'dist-mobile/StockAssist-Mobile-PoC.dev.user.js'),
  prod: resolve(process.cwd(), 'dist-mobile/StockAssist-Mobile-PoC.user.js'),
};

export const PAGE_HTML = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>テストページ</title></head>
<body style="margin:0;font-family:sans-serif"><h1>限定商品ページ(テスト用)</h1><p>これはPoC検証用の何もしないページです。</p><button id="orig">元の購入ボタン</button><div style="height:1600px"></div></body></html>`;

export interface TestServer { url: string; close(): Promise<void> }
export function startServer(): Promise<TestServer> {
  return new Promise((res) => {
    const s: Server = createServer((_q, r) => {
      r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      r.end(PAGE_HTML);
    });
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as AddressInfo).port;
      res({ url: `http://127.0.0.1:${port}/`, close: () => new Promise((r) => s.close(() => r())) });
    });
  });
}

export async function launchBrowser(): Promise<Browser> {
  return chromium.launch({
    ...(existsSync(CHROMIUM) ? { executablePath: CHROMIUM } : { channel: 'chromium' as const }),
    headless: true,
  });
}

export const IPHONE = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
};

export interface GmStore { data: Map<string, string> }

/**
 * Userscripts が提供する `GM.getValue/setValue/deleteValue`(非同期)の代替。
 * 値は Node 側の Map に保存されるので、ページの再読み込みをまたいで残る(実機の GM ストレージと同じ性質)。
 */
export async function installUserscript(
  context: BrowserContext,
  file: string,
  store: GmStore,
  opts: { gm?: 'GM.*' | 'GM_*' | 'none'; noAudio?: boolean; extraInit?: string } = {},
): Promise<void> {
  const mode = opts.gm ?? 'GM.*';
  await context.exposeFunction('__gmGet', (k: string) => store.data.get(k) ?? null);
  await context.exposeFunction('__gmSet', (k: string, v: string) => void store.data.set(k, v));
  await context.exposeFunction('__gmDel', (k: string) => void store.data.delete(k));
  const shim = `
    ${opts.noAudio ? 'delete window.AudioContext; delete window.webkitAudioContext;' : ''}
    ${
      mode === 'GM.*'
        ? `window.GM = { getValue: async (k, d) => { const v = await window.__gmGet(k); return v === null ? d : v; }, setValue: async (k, v) => { await window.__gmSet(k, v); }, deleteValue: async (k) => { await window.__gmDel(k); } };`
        : mode === 'GM_*'
          ? `window.GM_getValue = (k, d) => d; /* 同期版は Node と同期できないため、この検証では未使用 */ window.GM_setValue = () => {};`
          : ''
    }`;
  await context.addInitScript({ content: shim + (opts.extraInit ?? '') });
  await context.addInitScript({ content: readFileSync(file, 'utf8') });
}

export const panel = (page: Page) => page.locator('#stock-assist-host');
export const tid = (page: Page, id: string) => page.locator(`#stock-assist-host >> [data-testid=${id}]`);
export const JST_MS = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h - 9, mi, s);
