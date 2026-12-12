// 実機検証セット2(あなた専用・販売不可・本番の認証サーバー入り)の ZIP を作る。
//   $env:LICENSE_API_URL=...; $env:LICENSE_PUBLIC_JWK_FILE=...; node scripts/build-mobile.mjs release     (本番ビルド)
//   $env:LICENSE_API_URL=...; node scripts/build-mobile.mjs licensecheck
//   node scripts/build-mobile.mjs release --verify
//   node scripts/package-verify2.mjs <本番のURL>
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildZip } from './zip.mjs';

const api = (process.argv[2] ?? '').replace(/\/+$/, '');
if (!/^https:\/\/[^/\s]+$/.test(api)) {
  console.error('使い方: node scripts/package-verify2.mjs https://<認証サーバーのURL>');
  process.exit(2);
}
const host = new URL(api).hostname;

// 本番ビルドのファイル名は、検証用と区別できるようにコピーして使う(元の StockAssist-Mobile.user.js はそのまま)
const src = {
  check: 'dist-mobile/StockAssist-LicenseCheck.user.js',
  prod: 'dist-mobile/StockAssist-Mobile.user.js',
  verify: 'dist-mobile/StockAssist-Mobile-VERIFY.user.js',
  readme: 'release-src/verify/README2.txt',
};
const missing = Object.values(src).filter((p) => !existsSync(p));
if (missing.length) {
  console.error('不足: ' + missing.join(', '));
  process.exit(1);
}

const problems = [];
const read = (p) => readFileSync(p, 'utf8');
const js = { LicenseCheck: read(src.check), 本番ビルド: read(src.prod), VERIFY: read(src.verify) };
for (const [label, text] of Object.entries(js)) {
  const matches = [...text.matchAll(/@match\s+(\S+)/g)].map((m) => m[1]);
  if (matches.length !== 1 || matches[0] !== 'https://www.mellojoyjapan.com/*') problems.push(`${label}: @match が本番ドメイン1つではありません (${matches.join(', ')})`);
  if (text.includes('__stockAssist')) problems.push(`${label}: テスト用の口が含まれています`);
  if (/localhost|127\.0\.0\.1/.test(text.split('==/UserScript==')[0])) problems.push(`${label}: ヘッダに localhost が含まれています`);
  if (/"d"\s*:\s*"[A-Za-z0-9_-]{40,}"/.test(text) || /\\"d\\"/.test(text)) problems.push(`${label}: 秘密鍵らしき値が含まれています`);
  if (/SIGNING_KEY_JWK|PEPPER|CLOUDFLARE_API_TOKEN/.test(text)) problems.push(`${label}: 秘密の名前が含まれています`);
}
for (const label of ['LicenseCheck', '本番ビルド']) {
  const connects = [...js[label].matchAll(/@connect\s+(\S+)/g)].map((m) => m[1]);
  if (connects.length !== 1 || connects[0] !== host) problems.push(`${label}: @connect が ${host} の1つだけではありません (${connects.join(', ')})`);
}
if (/@connect/.test(js.VERIFY)) problems.push('VERIFY: 認証サーバーへの接続設定が含まれています(認証なしの版のはず)');
if (!/Date\.now\(\)>0x[0-9a-f]+/.test(js.VERIFY)) problems.push('VERIFY: 期限(自動停止)の仕組みが含まれていません');
if (!js.LicenseCheck.includes(api)) problems.push('LicenseCheck: 本番URLが埋め込まれていません');
if (problems.length) {
  console.error('作れません:\n' + problems.map((p) => `  - ${p}`).join('\n'));
  process.exit(1);
}

const entries = [
  ['StockAssist-LicenseCheck.user.js', readFileSync(src.check)],
  ['StockAssist-Mobile-AUTHTEST.user.js', readFileSync(src.prod)],
  ['StockAssist-Mobile-VERIFY.user.js', readFileSync(src.verify)],
  ['README.txt', readFileSync(src.readme)],
];
mkdirSync('release', { recursive: true });
const out = resolve('release', 'StockAssist-RealDevice-Verify2.zip');
writeFileSync(out, buildZip(entries));
copyFileSync(src.prod, resolve('release', 'StockAssist-Mobile-AUTHTEST.user.js'));
console.log(`ZIP: ${out} (${(statSync(out).size / 1024).toFixed(1)} KB, ${entries.length} ファイル)`);
console.log(`通信先: ${host}`);
