// 本物の Workers 実行環境(workerd, ローカル)に対するスモークテスト。Cloudflare のアカウントは使わない。
//   1) npx wrangler d1 migrations apply DB --local --config license-server/wrangler.toml
//   2) npx wrangler dev --local --port 8799 --config license-server/wrangler.toml   (別ターミナル)
//   3) node scripts/smoke-worker.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac, webcrypto } from 'node:crypto';

const BASE = process.env.SMOKE_BASE ?? 'http://127.0.0.1:8799';
const vars = Object.fromEntries(
  readFileSync('license-server/.dev.vars', 'utf8').split(/\r?\n/).filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const PID = 'smoke-product';
let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) failed++;
};

function sql(command) {
  // 引用符の扱いがOSごとに違うため、SQL は一時ファイル経由で渡す
  const file = join(tmpdir(), `smoke-${process.pid}-${Math.random().toString(36).slice(2)}.sql`);
  writeFileSync(file, command);
  try {
    execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['wrangler', 'd1', 'execute', 'DB', '--local', '--config', 'license-server/wrangler.toml', `--file=${file}`], { stdio: 'pipe', shell: process.platform === 'win32' });
  } finally {
    unlinkSync(file);
  }
}

// 販売用のキーと同じ形式で、テスト用ライセンスを1件、直接 DB に入れる(管理画面は Access で保護されているため)
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const rnd = webcrypto.getRandomValues(new Uint8Array(16));
const body = Array.from(rnd, (b) => ALPHABET[b & 31]).join('');
const key = `SAM-${body.match(/.{4}/g).join('-')}`;
const normalized = key;
const keyHash = createHmac('sha256', vars.PEPPER).update(`key|${normalized}`).digest('hex');
const now = Date.now();
sql(`INSERT OR REPLACE INTO products (id, name, status, max_installations, features, created_at) VALUES ('${PID}', 'Smoke', 'active', 1, '["assist"]', ${now})`);
sql(`INSERT INTO licenses (id, product_id, key_hash, key_hint, status, max_installations, issued_at) VALUES ('smoke${now}', '${PID}', '${keyHash}', '${key.slice(-4)}', 'unused', 1, ${now})`);

// ローカルの開発サーバーは、しばらく使われなかった接続を切ることがあり、再利用した接続で ECONNRESET になる
// (サーバーのエラーではなく、接続の使い回しの問題。ログに例外は出ない)。通信レベルの失敗に限って、2回まで再試行する。
// このAPIの各操作は、同じ内容を繰り返しても結果が変わらないように作ってある(再認証は成功・ナンスは1回限り)。
const post = async (path, b, headers = {}) => {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(`${BASE}/api/v1/license/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(b) });
      return { status: r.status, headers: r.headers, body: await r.json() };
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw lastErr;
};
const b64url = (u8) => Buffer.from(u8).toString('base64url');
async function device() {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const jwk = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  return { pair, jwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, iid: Buffer.from(webcrypto.getRandomValues(new Uint8Array(16))).toString('hex') };
}
async function proof(d) {
  const ch = await post('challenge', { installationId: d.iid, productId: PID });
  const nonce = ch.body.nonce;
  const sig = new Uint8Array(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, d.pair.privateKey, new TextEncoder().encode(`sam-v1|${nonce}|${d.iid}|${PID}`)));
  return { installationId: d.iid, productId: PID, nonce, signature: b64url(sig) };
}

const a = await device();
const b = await device();
const pre = await fetch(`${BASE}/api/v1/license/activate`, { method: 'OPTIONS' });
check('CORS プリフライト (204 + ACAO)', pre.status === 204 && pre.headers.get('access-control-allow-origin') === '*');

const act = await post('activate', { key, productId: PID, installationId: a.iid, publicKey: a.jwk });
check('初回認証 (workerd 上で ECDSA 署名・D1 登録)', act.status === 200 && act.body.ok === true && act.body.token.split('.').length === 3, `status=${act.status}`);

const again = await post('activate', { key, productId: PID, installationId: a.iid, publicKey: a.jwk });
check('同じ環境の再認証は成功', again.status === 200);

const other = await post('activate', { key, productId: PID, installationId: b.iid, publicKey: b.jwk });
check('別環境は拒否 (409 already_registered)', other.status === 409 && other.body.error === 'already_registered');

const p1 = await proof(a);
const v1 = await post('verify', p1);
check('チャレンジ署名での継続認証', v1.status === 200 && v1.body.ok === true);
const v2 = await post('verify', p1);
check('使用済みチャレンジの再利用は拒否 (リプレイ対策)', v2.status === 400 && v2.body.error === 'challenge_invalid');

const concurrent = await Promise.all(Array.from({ length: 5 }, () => device())).then(async (ds) => {
  const k2 = `SAM-${Array.from(webcrypto.getRandomValues(new Uint8Array(16)), (x) => ALPHABET[x & 31]).join('').match(/.{4}/g).join('-')}`;
  const h2 = createHmac('sha256', vars.PEPPER).update(`key|${k2}`).digest('hex');
  sql(`INSERT INTO licenses (id, product_id, key_hash, key_hint, status, max_installations, issued_at) VALUES ('conc${now}', '${PID}', '${h2}', '${k2.slice(-4)}', 'unused', 1, ${now})`);
  return Promise.all(ds.map((d) => post('activate', { key: k2, productId: PID, installationId: d.iid, publicKey: d.jwk })));
});
check('5台から同時に初回認証 → 成功は1台だけ', concurrent.filter((r) => r.status === 200).length === 1, `ok=${concurrent.filter((r) => r.status === 200).length}`);

const admin = await fetch(`${BASE}/api/v1/admin/stats`);
check('管理APIは未認証だと 401', admin.status === 401);
const adminPage = await fetch(`${BASE}/admin`);
check('管理画面は未認証だと 401(Access 未設定のため安全側に拒否)', adminPage.status === 401);
const unknown = await post('nope', {});
check('未知のルートは 404', unknown.status === 404);

console.log(failed === 0 ? '\nすべて合格' : `\n${failed} 件失敗`);
process.exit(failed === 0 ? 0 : 1);
