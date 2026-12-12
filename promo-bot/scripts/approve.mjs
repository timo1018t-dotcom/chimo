// 投稿バンクの承認(所有者が実行する)。文面を1本ずつ表示して、y のものだけ approvedHash を書き込む。
// 文面を1文字でも変えると承認は無効になり、投稿されなくなる(変えたら、もう一度承認する)。
// 使い方: node scripts/approve.mjs [製品ID] [文面ID ...]   (文面IDを省くと、未承認のものを順に聞く)
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { approvalHash, renderPost } from '../src/bank.ts';
import { lintPost, formatIssues } from '../src/lint.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [productId = 'stock-assist-mobile', ...ids] = process.argv.slice(2);
const file = join(root, 'products', `${productId}.json`);
const product = JSON.parse(readFileSync(file, 'utf8'));
const rl = createInterface({ input: process.stdin, output: process.stdout });
let changed = 0;
for (const p of product.bank) {
  if (ids.length && !ids.includes(p.id)) continue;
  const already = p.approvedHash === (await approvalHash(p));
  if (already && !ids.length) continue;
  const r = renderPost(p, product, { allowPlaceholderLink: true });
  console.log(`\n===== ${p.id}  [${p.angle}] [${p.platforms.join(',')}] ${already ? '(承認済み)' : ''}`);
  console.log(r.text);
  let ng = false;
  for (const pl of p.platforms) {
    const res = lintPost(r.text, { platform: pl, product, template: false });
    if (!res.ok) { ng = true; console.log(`  !! リンター NG (${pl}): ${formatIssues(res)}`); }
  }
  if (ng) { console.log('  → リンターを通らないので、承認できません。'); continue; }
  const a = (await rl.question('この文面を承認しますか? 事実と違う内容・誇張・未確認の内容がないことを確認してください [y/N] ')).trim().toLowerCase();
  if (a === 'y') { p.approvedHash = await approvalHash(p); p.approvedAt = new Date().toISOString(); changed++; }
}
rl.close();
if (changed) writeFileSync(file, JSON.stringify(product, null, 2) + '\n', 'utf8');
console.log(`\n${changed} 本を承認しました。反映するには、デプロイ(npm run deploy)が必要です。`);
