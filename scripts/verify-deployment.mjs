// デプロイした認証サーバーの動作確認(秘密・管理者キーは不要。公開されているAPIだけを叩く)。
//   node scripts/verify-deployment.mjs https://assist-license.<アカウント>.workers.dev
// 管理画面(Cloudflare Access)の確認と、実機での認証は、この後に手で行う(docs/DEPLOYMENT_GUIDE.md)。
const base = (process.argv[2] ?? '').replace(/\/+$/, '');
if (!/^https:\/\/[^/\s]+$/.test(base) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) {
  console.error('使い方: node scripts/verify-deployment.mjs https://<サーバーのURL>');
  process.exit(2);
}
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  if (!ok) failed++;
};
const req = async (path, init = {}) => {
  let lastErr;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(base + path, { redirect: 'manual', ...init });
      const text = await r.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* HTML など */
      }
      return { status: r.status, headers: r.headers, text, json };
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw lastErr;
};
const post = (path, body) => req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const pre = await req('/api/v1/license/activate', { method: 'OPTIONS' });
check('購入者向けAPIがCORS(プリフライト)に応答する', pre.status === 204 && pre.headers.get('access-control-allow-origin') === '*', `HTTP ${pre.status}`);

const iid = 'a'.repeat(32);
const ch = await post('/api/v1/license/challenge', { installationId: iid, productId: 'stock-assist-mobile' });
check('チャレンジ(ナンス)を発行できる = Worker と D1 が動いている', ch.status === 200 && ch.json?.ok === true && /^[0-9a-f]{32}$/.test(ch.json?.nonce ?? ''), `HTTP ${ch.status}`);
check('応答に no-store が付く', (ch.headers.get('cache-control') ?? '').includes('no-store'));

const bad = await post('/api/v1/license/activate', { key: 'SAM-0000-0000-0000-0000', productId: 'stock-assist-mobile', installationId: iid, publicKey: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } });
check('不正な公開鍵は 400 で拒否される(入力検証)', bad.status === 400, `HTTP ${bad.status}`);

const nokey = await post('/api/v1/license/verify', { installationId: iid, productId: 'stock-assist-mobile', nonce: 'b'.repeat(32), signature: 'c'.repeat(90) });
check('発行していないナンスでの認証は拒否される', nokey.status === 400 && nokey.json?.error === 'challenge_invalid', `HTTP ${nokey.status}`);

const unknown = await post('/api/v1/license/nope', {});
check('未知のルートは 404', unknown.status === 404);

const get = await req('/api/v1/license/activate');
check('GET は 405(POST のみ)', get.status === 405, `HTTP ${get.status}`);

// 管理画面: Cloudflare Access で保護されていれば、ログインしていない状態では開けない
const admin = await req('/admin');
const adminOk = admin.status === 401 || admin.status === 403 || admin.status === 302 || admin.status === 301;
check('管理画面は、ログインなしでは開けない(Access の保護)', adminOk && !admin.text.includes('ライセンス管理'), `HTTP ${admin.status}`);
const adminApi = await req('/api/v1/admin/stats');
check('管理APIは、ログインなしでは使えない', adminApi.status === 401 || adminApi.status === 403 || adminApi.status === 302, `HTTP ${adminApi.status}`);

console.log(failed === 0 ? '\nすべて合格(この後、管理画面にログインして開けること、実機での認証を確認してください)' : `\n${failed} 件失敗`);
process.exit(failed === 0 ? 0 : 1);
