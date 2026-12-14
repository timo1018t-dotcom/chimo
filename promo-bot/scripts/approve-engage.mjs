// 引用・返信(engage)の文面の承認(所有者が実行する)。使い方: node scripts/approve-engage.mjs [製品ID] [文面ID ...]
// 1文字でも変えると承認は無効になる。
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { engageApprovalHash, isEngageApproved } from '../src/engage.ts';
import { lintPost, formatIssues } from '../src/lint.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [productId = 'stock-assist-mobile', ...ids] = process.argv.slice(2);
const file = join(root, 'products', `${productId}.json`);
const product = JSON.parse(readFileSync(file, 'utf8'));
const rl = createInterface({ input: process.stdin, output: process.stdout });
let changed = 0;
for (const t of product.engage?.texts ?? []) {
  if (ids.length && !ids.includes(t.id)) continue;
  const already = await isEngageApproved(t);
  if (already && !ids.length) continue;
  console.log(`\n===== ${t.id}  [${t.kind === 'quote' ? '引用' : '返信'}] ${already ? '(承認済み)' : ''}`);
  console.log(t.text);
  const res = lintPost(t.text, { platform: 'threads', product, template: false });
  if (!res.ok) { console.log(`  !! リンター NG: ${formatIssues(res)}\n  → 承認できません。`); continue; }
  const a = (await rl.question('この文面を承認しますか? 事実と違う内容・誇張・未確認の内容がないことを確認してください [y/N] ')).trim().toLowerCase();
  if (a === 'y') { t.approvedHash = await engageApprovalHash(t); t.approvedAt = new Date().toISOString(); changed++; }
}
rl.close();
if (changed) writeFileSync(file, JSON.stringify(product, null, 2) + '\n', 'utf8');
console.log(`\n${changed} 本を承認しました。反映するには、デプロイが必要です。`);
