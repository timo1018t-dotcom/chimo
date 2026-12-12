// note用の画像と、暫定のデモ動画を作る(PC上の Chromium。iPhone の画面サイズに設定)。
//   node scripts/make-note-assets.mjs
// 出力: release-src/images/note-header.png (1280x670) / release-src/demo/*.webm
// 注意: これは PC のブラウザで録画した暫定版。実機で撮り直したら差し替える(販売ページでも「PCで撮影」と書く)。
import { chromium } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const custom = process.env.STOCK_ASSIST_CHROMIUM ?? join(homedir(), 'pw-chromium', 'chrome.exe');
const browser = await chromium.launch({ ...(existsSync(custom) ? { executablePath: custom } : { channel: 'chromium' }), headless: true });

// ---- 1. 見出し画像 ----
mkdirSync('release-src/images', { recursive: true });
const hp = await browser.newPage({ viewport: { width: 1280, height: 670 }, deviceScaleFactor: 1 });
await hp.goto(pathToFileURL(resolve('release-src/images/note-header.html')).toString());
await hp.waitForLoadState('load');
await hp.screenshot({ path: 'release-src/images/note-header.png' });
await hp.close();
console.log(`見出し画像: release-src/images/note-header.png (${(statSync('release-src/images/note-header.png').size / 1024).toFixed(0)} KB)`);

if (process.argv.includes('--header-only')) {
  await browser.close();
  process.exit(0);
}

// ---- 2. 暫定のデモ動画(アプリ内デモを iPhone の画面サイズで録画) ----
const file = resolve('dist-mobile/StockAssist-Mobile.dev.user.js');
if (!existsSync(file)) throw new Error('先に npm run build:mobile を実行してください');
const script = readFileSync(file, 'utf8');
const PAGE = '<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>限定商品ページ(撮影用)</title></head><body style="margin:0;font-family:sans-serif;padding:16px"><h1 style="font-size:22px">限定商品ページ(撮影用)</h1><p>練習用の何もしないページです。</p><div style="height:900px"></div></body></html>';
const { createServer } = await import('node:http');
const server = createServer((_q, r) => (r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }), r.end(PAGE)));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
mkdirSync('release-src/demo', { recursive: true });
const tmpDir = resolve('release-src/demo/_tmp');
rmSync(tmpDir, { recursive: true, force: true });

async function record(name, scenarioId, waitFor) {
  const store = new Map();
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    recordVideo: { dir: tmpDir, size: { width: 390, height: 844 } },
  });
  await ctx.exposeFunction('__gmGet', (k) => store.get(k) ?? null);
  await ctx.exposeFunction('__gmSet', (k, v) => void store.set(k, v));
  await ctx.exposeFunction('__gmDel', (k) => void store.delete(k));
  store.set('stock-assist:ui-prefs', JSON.stringify({ expanded: true, tutorialDone: true }));
  store.set('stock-assist:schema', '1');
  await ctx.addInitScript({ content: `window.GM = { getValue: async (k, d) => { const v = await window.__gmGet(k); return v === null ? d : v; }, setValue: async (k, v) => { await window.__gmSet(k, v); }, deleteValue: async (k) => { await window.__gmDel(k); } };` });
  await ctx.addInitScript({ content: script });
  const page = await ctx.newPage();
  await page.goto(url);
  const q = (id) => page.locator(`#stock-assist-host >> [data-testid=${id}]`);
  await page.waitForTimeout(1200);
  await q('demo').click();
  await page.waitForTimeout(1500);
  await q(`scn-${scenarioId}`).click();
  await page.locator('#stock-assist-host >> [data-testid=demo-status]').waitFor();
  await waitFor(page);
  await page.waitForTimeout(2500);
  const video = page.video();
  await ctx.close();
  const tmp = await video.path();
  const out = resolve(`release-src/demo/${name}.webm`);
  renameSync(tmp, out);
  console.log(`動画: release-src/demo/${name}.webm (${(statSync(out).size / 1024).toFixed(0)} KB)`);
}

const statusIs = (label) => async (page) => {
  await page.locator('#stock-assist-host >> [data-testid=demo-status]').filter({ hasText: label }).waitFor({ timeout: 45_000 });
};
await record('demo-1-normal-flow', 'normal', statusIs('完了'));
await record('demo-2-price-exceeded', 'price', statusIs('エラー'));
await record('demo-3-network-error', 'neterror', statusIs('エラー'));

server.close();
rmSync(tmpDir, { recursive: true, force: true });
await browser.close();
