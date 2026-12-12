// 見出し画像(1280×670)を作る。お店のロゴ・店名・商品は入れない。
// 写真を入れるときは、原稿の先頭の情報に header_photo: <photos/ の中のファイル名> を書く(右にスマホの枠で入る)。
// 写真は、店名・ロゴ・商品・個人情報が写っていないものだけ(所有者が撮ったもの)。
// 使い方(stock-assist フォルダで): node promo-note/header/render.mjs promo-note/drafts/<原稿.md>
// 出力: promo-note/drafts/<原稿名>.header.png
import { readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { parseDraft } from '../lint.mjs';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function headerHtml({ badge, big, sub, date, photo }) {
  const phone = photo ? `<div class="phone"><img src="${photo}" alt=""></div>` : '';
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0}
html,body{width:1280px;height:670px;overflow:hidden}
body{font-family:"Hiragino Sans","Yu Gothic UI","Noto Sans JP","Meiryo",sans-serif;color:#1f2433;
 background:linear-gradient(135deg,#f7f3ff 0%,#ffffff 55%,#fdf0f7 100%);position:relative}
.wrap{position:absolute;left:88px;top:70px;right:88px}
.badge{display:inline-block;padding:10px 22px;border-radius:999px;background:#ede9fe;color:#5b21b6;font-weight:700;font-size:28px}
.big{margin-top:34px;font-size:150px;line-height:1;font-weight:800;color:#4c1d95;letter-spacing:-2px}
.sub{margin-top:30px;font-size:44px;font-weight:700;line-height:1.35}
.foot{position:absolute;left:88px;right:88px;bottom:44px;display:flex;justify-content:space-between;font-size:24px;color:#5d6479}
.name{font-weight:800;color:#7c3aed}
.phone{position:absolute;right:70px;top:30px;width:262px;height:560px;border-radius:40px;background:#111827;padding:9px;box-shadow:0 18px 44px rgba(76,29,149,.28)}
.phone img{width:100%;height:100%;object-fit:cover;object-position:top;border-radius:32px;display:block;background:#fff}
.has-photo .wrap{right:400px}
.has-photo .big{font-size:120px}
.has-photo .sub{font-size:38px}
.has-photo .foot{right:400px;flex-direction:column;gap:4px;font-size:20px}
</style></head><body class="${photo ? 'has-photo' : ''}">${phone}<div class="wrap">
<span class="badge">${esc(badge)}</span>
<div class="big">${esc(big)}</div>
<div class="sub">${esc(sub)}</div></div>
<div class="foot"><span><span class="name">Stock Assist Mobile</span> / iPhone の購入アシスト(非公式)・購入の成功は保証しません</span><span>${esc(date)} ナリタ</span></div>
</body></html>`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.argv[2];
  const { meta } = parseDraft(readFileSync(file, 'utf8'));
  const out = file.replace(/\.md$/, '.header.png');
  let photo = '';
  if (meta.header_photo) {
    const pf = resolve(join(dirname(fileURLToPath(import.meta.url)), '..', 'photos', meta.header_photo));
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extname(pf).toLowerCase()] || 'image/png';
    photo = `data:${mime};base64,${readFileSync(pf).toString('base64')}`;
  }
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 670 } });
  await page.setContent(headerHtml({ badge: meta.header_badge, big: meta.header_big, sub: meta.header_sub, date: meta.date, photo }));
  await page.screenshot({ path: out });
  await browser.close();
  console.log(out);
}
