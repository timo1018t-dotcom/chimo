// 無料記事の原稿チェック。使い方: node promo-note/lint.mjs promo-note/drafts/<file>.md
// 問題があれば一覧を出して終了コード 1。問題がなければ「OK」と終了コード 0。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SALES_URL = 'https://note.com/famous_turkey257/n/nd6cfcf910207';

export function parseDraft(text) {
  const m = text.replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) return { meta: null, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean);
    meta[kv[1]] = v;
  }
  return { meta, body: m[2] };
}

// FACTS.md に出てくる「小数+秒」の値(例 10.9秒・0.05秒)。記事の小数の秒は、ここにあるものだけ許す。
function allowedDecimalSeconds() {
  const facts = readFileSync(join(here, 'FACTS.md'), 'utf8');
  return new Set([...facts.matchAll(/(\d+\.\d+)(?:〜\d+\.\d+)?\s*秒/g)].flatMap((m) => {
    const out = [m[1]];
    const range = m[0].match(/(\d+\.\d+)〜(\d+\.\d+)/);
    if (range) out.push(range[2]);
    return out;
  }));
}

const BANNED = [
  [/必ず(買|購入|手に入)/, '購入の成功を約束する言い方'],
  [/確実に?(買|購入|手に入|間に合)/, '購入の成功を約束する言い方'],
  [/絶対/, '「絶対」'],
  [/勝て|負けな|勝ち抜|争奪戦/, '競争をあおる言い方'],
  [/最速|No\.?\s*1|ナンバーワン|業界初|日本一/, '最上級の表示'],
  [/転売|せどり|稼げ|稼ぐ|儲か|もうか|利益|買い占め|先に押さえ/, '転売・得をする話'],
  [/mellojoy|メロジョイ/i, 'お店の名前(「対象のお店」と書く)'],
  [/売上|売れました|購入者数|\d+\s*(人|名)が購入|\d+\s*部/, '売上・購入者数(note の規約で禁止)'],
  [/無料版|無料体験|体験キー|1日体験|お試し版|トライアル/, '無料版・体験の話(提供開始が決まるまで書かない)'],
  [/@[\w.-]+\.\w+|timo1018t/, 'メールアドレス'],
  [/[A-Z0-9]{4,}-[A-Z0-9]{4,}-[A-Z0-9]{4,}/, 'ライセンスキーのような文字列'],
];

export function lint(text) {
  const problems = [];
  const { meta, body } = parseDraft(text);
  if (!meta) problems.push('先頭の --- で囲んだ情報(date/topic/title など)がありません');
  else {
    for (const k of ['date', 'topic', 'title', 'new_info', 'header_badge', 'header_big', 'header_sub']) {
      if (!meta[k]) problems.push(`先頭の情報に ${k} がありません`);
    }
    if (meta.title && meta.title.length > 40) problems.push(`タイトルが長すぎます(${meta.title.length}字。40字まで)`);
  }
  const all = (meta ? Object.values(meta).flat().join('\n') + '\n' : '') + body;
  for (const [re, why] of BANNED) {
    const hit = all.match(re);
    if (hit) problems.push(`書かないこと: ${why}(「${hit[0]}」)`);
  }
  if (!body.includes(SALES_URL)) problems.push('販売記事の URL がありません');
  if (!body.includes('非公式のツールです。対象のお店とは関係がありません。購入の成功は保証できません。')) problems.push('末尾の注記(非公式・保証しない)がありません');
  if (!body.includes('AI の手を借りて書いています')) problems.push('末尾の注記(AI の手を借りて書いている)がありません');
  if (!/返金はお受けしていません/.test(body)) problems.push('販売記事のリンクの前に「返金はお受けしていません」がありません');
  if (/^\s*\|.*\|\s*$/m.test(body)) problems.push('表は使えません(note のエディタに表がない)。箇条書きにしてください');
  const allowed = allowedDecimalSeconds();
  for (const m of all.matchAll(/(\d+\.\d+)\s*秒/g)) {
    if (!allowed.has(m[1])) problems.push(`FACTS.md にない秒数です: ${m[0]}`);
  }
  if (/(ミリ秒|100回中100回|100回とも)/.test(all) && !/模擬/.test(all)) problems.push('模擬環境の数字に「模擬環境」と書いていません');
  const len = body.replace(/\s/g, '').length;
  if (len < 600) problems.push(`本文が短すぎます(${len}字)`);
  if (len > 2600) problems.push(`本文が長すぎます(${len}字)`);
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.argv[2];
  if (!file) { console.error('使い方: node promo-note/lint.mjs <原稿.md>'); process.exit(2); }
  const problems = lint(readFileSync(file, 'utf8'));
  if (problems.length) { console.log('NG'); for (const p of problems) console.log(' - ' + p); process.exit(1); }
  console.log('OK');
}
