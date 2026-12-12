// release-src\*.html を PDF にする(Playwright 同梱の Chromium を使用)。
//   node scripts/make-pdf.mjs
// 出力: release-src\out\<同名>.pdf
import { chromium } from '@playwright/test';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const src = resolve('release-src');
const out = join(src, 'out');
mkdirSync(out, { recursive: true });
const custom = process.env.STOCK_ASSIST_CHROMIUM ?? join(homedir(), 'pw-chromium', 'chrome.exe');
const browser = await chromium.launch({ ...(existsSync(custom) ? { executablePath: custom } : { channel: 'chromium' }), headless: true });
const page = await browser.newPage();
const files = readdirSync(src).filter((f) => f.endsWith('.html'));
if (files.length === 0) throw new Error('release-src に HTML がありません');
for (const f of files) {
  await page.goto(pathToFileURL(join(src, f)).toString(), { waitUntil: 'load' });
  await page.emulateMedia({ media: 'print' });
  const pdf = join(out, f.replace(/\.html$/, '.pdf'));
  await page.pdf({ path: pdf, format: 'A4', printBackground: true, margin: { top: '16mm', bottom: '16mm', left: '14mm', right: '14mm' } });
  console.log(`pdf: ${pdf}`);
}
await browser.close();
