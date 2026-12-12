// 原稿(Markdown の一部)を、note のエディタに貼り付ける HTML にする。
// 使い方: node promo-note/to-html.mjs <原稿.md>  → 標準出力に {"title":..., "html":..., "hashtags":[...]} の JSON
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseDraft } from './lint.mjs';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function inline(s) {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(https:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
}

export function toHtml(body) {
  const out = [];
  const lines = body.replace(/\r/g, '').split('\n');
  let list = null; // 'ul' | 'ol'
  let para = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of lines) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) { flushPara(); closeList(); continue; }
    if ((m = line.match(/^(#{2,3})\s+(.*)$/))) { flushPara(); closeList(); const h = m[1].length === 2 ? 'h2' : 'h3'; out.push(`<${h}>${inline(m[2])}</${h}>`); continue; }
    if (/^---+$/.test(line)) { flushPara(); closeList(); out.push('<hr>'); continue; }
    if ((m = line.match(/^>\s?(.*)$/))) { flushPara(); closeList(); out.push(`<blockquote><p>${inline(m[1])}</p></blockquote>`); continue; }
    if ((m = line.match(/^[-*]\s+(.*)$/))) { flushPara(); if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${inline(m[1])}</li>`); continue; }
    if ((m = line.match(/^\d+\.\s+(.*)$/))) { flushPara(); if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${inline(m[1])}</li>`); continue; }
    closeList();
    para.push(line);
  }
  flushPara(); closeList();
  return out.join('');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { meta, body } = parseDraft(readFileSync(process.argv[2], 'utf8'));
  process.stdout.write(JSON.stringify({ title: meta?.title ?? '', html: toHtml(body), hashtags: meta?.hashtags ?? [] }));
}
