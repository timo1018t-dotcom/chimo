// release-src/note_article.md を、note のエディタに貼りやすい形(表を箇条書きに)に変換する。
//   node scripts/make-note-paste.mjs
// 出力: release-src/note_article_paste.txt
// 変換: 表 → 「・見出し: 内容」の行 / 画像のファイル名 → 【ここに画像を貼る: ファイル名】 / 見出し(##)はそのまま
// 注意: 【要記入】は残ります(販売条件の入力と、実機検証の後に埋める)。
import { readFileSync, writeFileSync } from 'node:fs';

const src = readFileSync('release-src/note_article.md', 'utf8').replace(/^﻿/, '').split(/\r?\n/);
const out = [];
let header = null;
let inTable = false;

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const isSep = (line) => /^\s*\|?\s*:?-{2,}/.test(line) && line.includes('|');

for (let i = 0; i < src.length; i++) {
  const line = src[i];
  if (line.trim().startsWith('|') && !inTable) {
    header = cells(line);
    inTable = true;
    continue;
  }
  if (inTable) {
    if (isSep(line)) continue;
    if (line.trim().startsWith('|')) {
      const c = cells(line);
      if (header.length === 2) out.push(`・${c[0]}: ${c[1]}`);
      else out.push(`・${c.map((v, k) => (header[k] ? `${header[k]}=${v}` : v)).join(' / ')}`);
      continue;
    }
    inTable = false;
    header = null;
    out.push('');
  }
  let t = line;
  t = t.replace(/`(docs\/screenshots\/[^`]+)`/g, (_m, p) => `【ここに画像を貼る: ${p.split('/').pop()}】`);
  t = t.replace(/\(記事のサムネイル案:[^)]*\)/, '(見出し画像: release-src/images/note-header.png を設定する)');
  t = t.replace(/^\(note に画像を貼るときは、上のファイルを使います。\)$/, '(画像は docs/screenshots の同名のファイルを使う)');
  t = t.replace(/`([^`]+)`/g, '$1'); // インラインコードの記号を外す
  out.push(t);
}

const text = out.join('\n').replace(/\n{3,}/g, '\n\n');
writeFileSync('release-src/note_article_paste.txt', text, 'utf8');
const left = (text.match(/【要記入/g) ?? []).length;
console.log(`release-src/note_article_paste.txt を作成(${text.split('\n').length} 行、【要記入】${left} 件)`);
