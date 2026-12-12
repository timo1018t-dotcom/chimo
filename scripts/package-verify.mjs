// 実機検証セット(あなた専用・販売不可)の ZIP を作る。
//   node scripts/build-mobile.mjs release --verify
//   node scripts/build-mobile.mjs licensecheck
//   node scripts/package-verify.mjs
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildZip } from './zip.mjs';

// ファイル名は iPhone でも扱いやすいよう、英数字のみにする
const files = [
  ['StockAssist-LicenseCheck.user.js', 'dist-mobile/StockAssist-LicenseCheck.user.js'],
  ['StockAssist-Mobile-VERIFY.user.js', 'dist-mobile/StockAssist-Mobile-VERIFY.user.js'],
  ['README.txt', 'release-src/verify/README.txt'],
];
const missing = files.filter(([, p]) => !existsSync(p));
if (missing.length) {
  console.error('不足: ' + missing.map(([n]) => n).join(', '));
  process.exit(1);
}

// 安全確認: 検証版に、開発用の口・開発用ホスト・秘密が入っていないこと。本番ドメイン以外で動かないこと。
const verify = readFileSync('dist-mobile/StockAssist-Mobile-VERIFY.user.js', 'utf8');
const check = readFileSync('dist-mobile/StockAssist-LicenseCheck.user.js', 'utf8');
const problems = [];
for (const [label, js] of [['VERIFY', verify], ['LicenseCheck', check]]) {
  const matches = [...js.matchAll(/@match\s+(\S+)/g)].map((m) => m[1]);
  if (matches.length !== 1 || matches[0] !== 'https://www.mellojoyjapan.com/*') problems.push(`${label}: @match が本番ドメイン1つではありません (${matches.join(', ')})`);
  if (js.includes('__stockAssist')) problems.push(`${label}: テスト用の口が含まれています`);
  if (/"d"\s*:\s*"[A-Za-z0-9_-]{40,}"/.test(js)) problems.push(`${label}: 秘密鍵らしき値が含まれています`);
}
if (!/Date\.now\(\)>0x[0-9a-f]+/.test(verify)) problems.push('VERIFY: 期限(自動停止)の仕組みが含まれていません');
if (/@connect/.test(verify)) problems.push('VERIFY: 認証サーバーへの接続設定が含まれています(認証なしの版のはず)');
if (problems.length) {
  console.error('作れません:\n' + problems.map((p) => `  - ${p}`).join('\n'));
  process.exit(1);
}

const zip = buildZip(files.map(([name, path]) => [name, readFileSync(path)]));
mkdirSync('release', { recursive: true });
const out = resolve('release', 'StockAssist-RealDevice-Verify.zip');
writeFileSync(out, zip);
console.log(`ZIP: ${out} (${(statSync(out).size / 1024).toFixed(1)} KB, ${files.length} ファイル)`);
