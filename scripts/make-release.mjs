// 販売用ZIPを、確認つきで一括で作る。
//   node scripts/make-release.mjs
// 必要な環境変数: LICENSE_API_URL(https の認証サーバー), LICENSE_PUBLIC_JWK_FILE(公開鍵), SUPPORT_CONTACT(任意)
// 途中で1つでも失敗したら、ZIPは作らない(販売できない状態のものを作らないため)。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';

const run = (label, cmd, args) => {
  process.stdout.write(`\n=== ${label}\n`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(`\n失敗: ${label}。ZIPは作りません。`);
    process.exit(1);
  }
};
const node = process.execPath;

// 1. 事前確認
const api = process.env.LICENSE_API_URL ?? '';
const keyFile = process.env.LICENSE_PUBLIC_JWK_FILE ?? '';
const problems = [];
if (!/^https:\/\/[^/\s]+\/?$/.test(api)) problems.push('LICENSE_API_URL が https の URL ではありません');
if (/\.invalid|example|review|localhost/i.test(api)) problems.push('LICENSE_API_URL が仮の値に見えます');
if (!keyFile || !existsSync(keyFile)) problems.push('LICENSE_PUBLIC_JWK_FILE がありません');
else {
  const jwk = JSON.parse(readFileSync(keyFile, 'utf8').replace(/^﻿/, ''));
  if (jwk.d) problems.push('公開鍵のファイルに秘密鍵(d)が含まれています。絶対に使わないでください');
}
if (problems.length) {
  console.error('事前確認で止まりました:\n' + problems.map((p) => `  - ${p}`).join('\n'));
  process.exit(1);
}

// 2. 記入漏れ(販売物の【要記入】)
run('記入漏れの確認', node, ['scripts/list-placeholders.mjs', '--check']);
// 3. テスト
run('単体・統合テスト', 'npx', ['vitest', 'run']);
// 4. ビルド(販売用=難読化あり、確認用=難読化なし)
run('販売用ビルド', node, ['scripts/build-mobile.mjs', 'release']);
run('確認用ビルド(難読化なし)', node, ['scripts/build-mobile.mjs', 'release', '--devlic']);
// 5. 静的セキュリティスキャン
run('セキュリティスキャン', node, ['scripts/security-scan.mjs', 'dist-mobile/StockAssist-Mobile.devlic.user.js', 'dist-mobile/StockAssist-Mobile.user.js']);
// 6. PDF と ZIP
run('PDFマニュアル', node, ['scripts/make-pdf.mjs']);
run('販売用ZIP', node, ['scripts/package-mobile.mjs']);

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const zip = `release/StockAssist-Mobile-v${pkg.version}.zip`;
const sha = createHash('sha256').update(readFileSync(zip)).digest('hex');
console.log(`\n完了: ${zip} (${(statSync(zip).size / 1048576).toFixed(2)} MB)\nSHA-256: ${sha}`);
console.log('次: ① noteに添付 ② 公開後にダウンロードして、iPhoneの「ファイル」アプリで展開できるか確認');
