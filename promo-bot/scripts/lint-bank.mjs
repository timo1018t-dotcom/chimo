// 投稿バンクの検査と、レビュー用の一覧の出力。 使い方: node scripts/lint-bank.mjs [--write-review docs/BANK_REVIEW.md]
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { lintPost, formatIssues } from '../src/lint.ts';
import { renderPost, approvalHash } from '../src/bank.ts';
import { xWeightedLength, threadsLength } from '../src/text.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const wi = args.indexOf('--write-review');
const reviewPath = wi >= 0 ? join(root, args[wi + 1]) : null;
let bad = 0;
const md = ['# 投稿バンク レビュー用一覧', '', '(自動生成: `npm run review:doc`。承認は `npm run approve` で、1本ずつ行う)', ''];
for (const f of readdirSync(join(root, 'products')).filter((n) => n.endsWith('.json'))) {
  const product = JSON.parse(readFileSync(join(root, 'products', f), 'utf8'));
  md.push(`## ${product.name}(${product.id})`, '', `価格 ${product.price} / リンク ${product.link ?? '(未設定)'} / 広告表示 ${product.adLabel ?? 'なし'} / 同一文面の再投稿まで ${product.cooldownDays} 日`, '');
  for (const p of product.bank) {
    const approved = p.approvedHash === (await approvalHash(p));
    md.push(`### ${p.id}  [切り口: ${p.angle}] [対象: ${p.platforms.join(', ')}] [承認: ${approved ? '済' : '未'}]`, '');
    const r = renderPost(p, product, { allowPlaceholderLink: true });
    md.push('```', r.text, '```', '');
    for (const platform of p.platforms) {
      const res = lintPost(r.text, { platform, product, template: false });
      const len = platform === 'x' ? `X ${xWeightedLength(r.text)}/280` : `Threads ${threadsLength(r.text)}/500`;
      md.push(`- ${platform}: ${len} — ${res.ok ? 'リンター OK' : 'リンター NG: ' + formatIssues(res)}`);
      if (!res.ok) { bad++; console.error(`NG ${p.id} [${platform}] ${formatIssues(res)}`); }
    }
    md.push('');
    console.log(`${p.id}: ${p.platforms.map((pl) => pl + ':' + (lintPost(r.text, { platform: pl, product, template: false }).ok ? 'ok' : 'NG')).join(' ')}  承認:${approved ? '済' : '未'}`);
  }
}
if (reviewPath) { writeFileSync(reviewPath, md.join('\n'), 'utf8'); console.log('レビュー用一覧を書き出した:', reviewPath); }
process.exit(bad ? 1 : 0);
