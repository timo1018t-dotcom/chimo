// 文書に残っている「【要記入…】」と「【未確認…】」を一覧にして docs/PLACEHOLDERS.md に書き出す。
//   node scripts/list-placeholders.mjs          一覧を書き出す(販売条件シート用)
//   node scripts/list-placeholders.mjs --check  販売物(release-src)に【要記入】が残っていれば、一覧を表示して終了コード1
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const check = process.argv.includes('--check');
const SALES_DIRS = ['release-src'];
const ALL_FILES = [];
const walk = (dir) => {
  for (const f of readdirSync(dir)) {
    if (f === 'node_modules' || f === 'out' || f.startsWith('.')) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(md|txt|html)$/i.test(f)) ALL_FILES.push(p.replace(/\\/g, '/'));
  }
};
for (const d of ['.', 'docs', 'release-src']) {
  if (d === '.') for (const f of readdirSync('.')) if (/\.(md|txt)$/i.test(f)) ALL_FILES.push(f);
  else walk(d);
}

const hits = [];
for (const file of [...new Set(ALL_FILES)]) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/【(要記入|未確認)[^】]*】/g)) hits.push({ file, line: i + 1, kind: m[1], text: m[0] });
  });
}

const sales = hits.filter((h) => h.kind === '要記入' && SALES_DIRS.some((d) => h.file.startsWith(d + '/')));
if (check) {
  if (sales.length) {
    console.error(`販売物に【要記入】が ${sales.length} 件残っています:`);
    for (const h of sales) console.error(`  ${h.file}:${h.line}  ${h.text}`);
    process.exit(1);
  }
  console.log('販売物に【要記入】は残っていません');
  process.exit(0);
}

const byFile = new Map();
for (const h of hits) (byFile.get(h.file) ?? byFile.set(h.file, []).get(h.file)).push(h);
let md = `# 記入が必要な項目の一覧 (PLACEHOLDERS.md)\n\n自動生成: \`node scripts/list-placeholders.mjs\`(${new Date().toISOString().slice(0, 10)})\n\n`;
md += `- 【要記入】: あなたが決めて、教えてください(販売条件。\`docs/SALES_CONDITIONS.md\` のシートに書くと、まとめて反映できます)\n- 【未確認】: 調べても分からなかった、または実機・本番で確かめる必要がある項目(記入ではなく確認)\n\n`;
md += `合計: 【要記入】${hits.filter((h) => h.kind === '要記入').length}件 / 【未確認】${hits.filter((h) => h.kind === '未確認').length}件\n\n`;
for (const [file, list] of [...byFile].sort()) {
  md += `## ${file}\n`;
  for (const h of list) md += `- L${h.line} ${h.text}\n`;
  md += '\n';
}
writeFileSync('docs/PLACEHOLDERS.md', md);
console.log(`docs/PLACEHOLDERS.md を書き出しました(【要記入】${hits.filter((h) => h.kind === '要記入').length}件, 【未確認】${hits.filter((h) => h.kind === '未確認').length}件)`);
console.log(`うち販売物(release-src)の【要記入】: ${sales.length}件`);
