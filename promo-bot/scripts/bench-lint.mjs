// 目安の計測: 投稿の枠が来た起動で、バンク全体(18本)の承認確認+リンターにかかる時間。無料枠の CPU 上限は 1 起動あたり 10ms。
import { readFileSync } from 'node:fs';
import { checkCandidate } from '../src/bank.ts';
const product = JSON.parse(readFileSync(new URL('../products/stock-assist-mobile.json', import.meta.url), 'utf8'));
for (let round = 0; round < 5; round++) {
  const t0 = performance.now();
  for (const p of product.bank) for (const pl of ['threads', 'x']) await checkCandidate(p, pl, product, { allowUnapproved: true, allowPlaceholderLink: true });
  console.log(`round ${round}: ${(performance.now() - t0).toFixed(1)} ms`);
}
