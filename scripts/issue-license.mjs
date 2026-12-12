// ライセンスをコマンドラインから発行する(管理画面が使えないときの代替。Cloudflare Access の設定前など)。
//   node scripts/issue-license.mjs --product stock-assist-mobile --ref note-<購入の参照> [--note "メモ"] [--local]
// 本番の D1 に直接書く(--local を付けるとローカルの D1)。平文のキーは、この画面に1回だけ表示される(保存されるのはハッシュだけ)。
// ペッパーは license-secrets/prod/pepper.txt(環境変数 PEPPER_FILE で変更可)から読む。サーバーに登録した値と同じでないと、認証できない。
import { execFileSync } from 'node:child_process';
import { randomBytes, webcrypto } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const product = opt('product') ?? 'stock-assist-mobile';
const ref = opt('ref');
const note = opt('note') ?? '';
const local = args.includes('--local');
const pepper = readFileSync(process.env.PEPPER_FILE ?? 'license-secrets/prod/pepper.txt', 'utf8').trim();
if (!/^[a-z0-9-]{3,60}$/.test(product)) throw new Error('--product が正しくありません');
if (ref !== undefined && !/^[\w.\-:]{1,80}$/.test(ref)) throw new Error('--ref は英数字・- _ . : の80文字以内にしてください');
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function generateKey() {
  const bytes = randomBytes(10);
  let bits = 0, acc = 0, out = '';
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  return `SAM-${out.match(/.{4}/g).join('-')}`;
}
async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await webcrypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return Buffer.from(await webcrypto.subtle.sign('HMAC', key, enc.encode(message))).toString('hex');
}
function d1(sql) {
  const f = join(tmpdir(), `issue-${Date.now()}.sql`);
  writeFileSync(f, sql);
  try {
    return execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['wrangler', 'd1', 'execute', 'DB', local ? '--local' : '--remote', '--config', 'license-server/wrangler.toml', `--file=${f}`], { stdio: 'pipe', shell: process.platform === 'win32', encoding: 'utf8' });
  } finally {
    unlinkSync(f);
  }
}

const id = randomBytes(8).toString('hex');
const key = generateKey();
const hash = await hmacHex(pepper, `key|${key}`);
const now = Date.now();
const sql = [
  ...(ref ? [`INSERT INTO purchase_records (id, sales_channel, purchase_reference, product_id, license_id, purchase_status, created_at) VALUES (${q(randomBytes(8).toString('hex'))}, 'note', ${q(ref)}, ${q(product)}, NULL, 'paid', ${now});`] : []),
  `INSERT INTO licenses (id, product_id, key_hash, key_hint, status, max_installations, purchase_reference, distribution_id, note, issued_at) SELECT ${q(id)}, id, ${q(hash)}, ${q(key.slice(-4))}, 'unused', max_installations, ${ref ? q(ref) : 'NULL'}, NULL, ${q(note)}, ${now} FROM products WHERE id = ${q(product)};`,
  ...(ref ? [`UPDATE purchase_records SET license_id = ${q(id)} WHERE sales_channel = 'note' AND purchase_reference = ${q(ref)};`] : []),
  `INSERT INTO activation_events (license_id, event_type, result, suspicious, detail, created_at) VALUES (${q(id)}, 'admin_issue', 'ok', 0, 'cli', ${now});`,
].join('\n');
d1(sql);
console.log(`発行しました(${local ? 'ローカル' : '本番'}D1)`);
console.log(`  製品: ${product}`);
console.log(`  ライセンスID: ${id}`);
console.log(`  ライセンスキー: ${key}   ← この画面でしか見られません。購入者に、他人に見られない方法で送ってください`);
