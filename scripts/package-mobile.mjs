// 販売用 ZIP を作る。同じ入力から毎回同じ ZIP ができる(再現可能: 更新日時を固定・ファイル順を固定)。
//   node scripts/package-mobile.mjs                 販売用(release ビルド済みであること)
//   node scripts/package-mobile.mjs --review-only   体裁の確認用(設定未完了のビルドでも作る。名前に REVIEW-ONLY が付く。販売不可)
//
// ファイル名は UTF-8(日本語のまま)で格納する(ZIP の「UTF-8 フラグ」を立てる)。
// iPhone の「ファイル」アプリでの展開は、実機での確認が必要(この環境では未確認)。
import { buildZip } from './zip.mjs';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const reviewOnly = process.argv.includes('--review-only');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const version = pkg.version;

const files = [
  ['StockAssist-Mobile.user.js', 'dist-mobile/StockAssist-Mobile.user.js'],
  ['はじめに.txt', 'release-src/はじめに.txt'],
  ['インストール手順.pdf', 'release-src/out/インストール手順.pdf'],
  ['操作マニュアル.pdf', 'release-src/out/操作マニュアル.pdf'],
  ['ライセンス認証マニュアル.pdf', 'release-src/out/ライセンス認証マニュアル.pdf'],
  ['FAQ.txt', 'release-src/FAQ.txt'],
  ['利用許諾.txt', 'release-src/利用許諾.txt'],
  ['プライバシーポリシー.txt', 'release-src/プライバシーポリシー.txt'],
  ['更新履歴.txt', 'release-src/更新履歴.txt'],
];

// 販売物に【要記入】(記入漏れ)が残っていたら、販売用ZIPは作らない(--review-only の体裁確認用は除く)
if (!reviewOnly) {
  const phs = [];
  for (const [name, path] of files) {
    if (!/\.(txt|html|md)$/i.test(path.replace('out/', '')) && !path.startsWith('release-src/')) continue;
    const srcPath = path.replace('release-src/out/', 'release-src/').replace(/\.pdf$/, '.html');
    if (!existsSync(srcPath)) continue;
    const t = readFileSync(srcPath, 'utf8');
    for (const m of t.matchAll(/【要記入[^】]*】/g)) phs.push(`${name}: ${m[0]}`);
  }
  if (phs.length) {
    console.error(`販売用ZIPを作れません。【要記入】が ${phs.length} 件残っています(docs/PLACEHOLDERS.md / docs/SALES_CONDITIONS.md):\n` + phs.slice(0, 40).map((p) => `  - ${p}`).join('\n') + (phs.length > 40 ? `\n  …ほか ${phs.length - 40} 件` : '') + '\n(体裁の確認だけなら --review-only)');
    process.exit(1);
  }
}

const missing = files.filter(([, p]) => !existsSync(p));
if (missing.length) {
  console.error('不足しているファイル:\n' + missing.map(([n, p]) => `  ${n}  (${p})`).join('\n'));
  process.exit(1);
}

// ---- 販売用ビルドの安全確認(開発用ビルド・未設定のビルドを誤って出荷しない) ----
const js = readFileSync('dist-mobile/StockAssist-Mobile.user.js', 'utf8');
const problems = [];
if (/@match\s+http:\/\/(localhost|127\.0\.0\.1)/.test(js)) problems.push('開発用の @match(localhost) が含まれています');
if (!/@connect\s+\S+/.test(js)) problems.push('ライセンス認証の接続先(@connect)がありません(認証なしの開発ビルドの可能性)');
// 認証サーバーの接続先(@connect)が、仮のもの(.invalid・example・review 用)でないこと。
// ※ 内蔵デモの仮想ホスト(demo.stock-assist.invalid)は仕様なので対象外
const connectHost = /@connect\s+(\S+)/.exec(js)?.[1] ?? '';
if (!connectHost || /\.invalid$|example|review|localhost|127\.0\.0\.1/i.test(connectHost)) problems.push(`認証サーバーの接続先が仮のものです(@connect ${connectHost || '(なし)'})`);
if (/REPLACE_WITH/i.test(js)) problems.push('仮の値(REPLACE_WITH)が含まれています');
if (js.includes('__stockAssist')) problems.push('テスト用の口(__stockAssist)が含まれています');
if (/"d":"[A-Za-z0-9_-]{40,}"/.test(js)) problems.push('秘密鍵らしき値が含まれています');
if (problems.length && !reviewOnly) {
  console.error('販売用ZIPを作れません:\n' + problems.map((p) => `  - ${p}`).join('\n') + '\n(体裁の確認だけなら --review-only)');
  process.exit(1);
}
if (problems.length) console.warn('【REVIEW-ONLY】次の理由で販売できません:\n' + problems.map((p) => `  - ${p}`).join('\n'));

// ---- ZIP の書き出し(共通: scripts/zip.mjs) ----
const zip = buildZip(files.map(([name, path]) => [name, readFileSync(path)]));

mkdirSync('release', { recursive: true });
const outName = `StockAssist-Mobile-v${version}${reviewOnly ? '-REVIEW-ONLY' : ''}.zip`;
const outPath = resolve('release', outName);
writeFileSync(outPath, zip);
const mb = statSync(outPath).size / 1048576;
console.log(`ZIP: ${outPath} (${mb.toFixed(2)} MB, ${files.length} ファイル)`);
if (mb > 50) {
  console.error('50MB を超えています');
  process.exit(1);
}
