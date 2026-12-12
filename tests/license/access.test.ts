import { describe, expect, it } from 'vitest';
import { cloudflareAccessVerifier } from '../../src/license/server/access';
import { b64urlEncode, utf8 } from '../../src/license/shared/encoding';

const TEAM = 'myteam.cloudflareaccess.com';
const AUD = 'aud-tag-123';
const NOW = Date.UTC(2026, 11, 2, 3, 0, 0);
const sec = NOW / 1000;

async function rsaKeys(kid = 'k1') {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { pair, jwks: { keys: [{ ...pub, kid, alg: 'RS256', use: 'sig' }] }, kid };
}

async function jwt(keys: Awaited<ReturnType<typeof rsaKeys>>, claims: Record<string, unknown>, opts: { alg?: string; kid?: string; tamper?: boolean } = {}) {
  const h = b64urlEncode(utf8(JSON.stringify({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? keys.kid, typ: 'JWT' })));
  const b = b64urlEncode(utf8(JSON.stringify({ aud: [AUD], iss: `https://${TEAM}`, exp: sec + 600, nbf: sec - 10, email: 'owner@example.test', ...claims })));
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.pair.privateKey, utf8(`${h}.${b}`)));
  if (opts.tamper) sig[0] = (sig[0] ?? 0) ^ 0xff;
  return `${h}.${b}.${b64urlEncode(sig)}`;
}

const req = (token?: string) => new Request('https://license.test/admin', { headers: token ? { 'Cf-Access-Jwt-Assertion': token } : {} });

async function verifier(keys: Awaited<ReturnType<typeof rsaKeys>>, cfg = { teamDomain: TEAM, aud: AUD }) {
  let fetched = 0;
  const v = cloudflareAccessVerifier(cfg, { fetchJwks: async () => (fetched++, keys.jwks), now: () => NOW });
  return { v, fetched: () => fetched };
}

describe('Cloudflare Access の JWT 検証(管理画面への入口)', () => {
  it('正しいトークンは通り、メールアドレスが取れる。鍵の取得は1回だけ(キャッシュ)', async () => {
    const keys = await rsaKeys();
    const { v, fetched } = await verifier(keys);
    expect(await v(req(await jwt(keys, {})))).toEqual({ email: 'owner@example.test' });
    expect(await v(req(await jwt(keys, {})))).not.toBeNull();
    expect(fetched()).toBe(1);
  });

  it('設定(チーム名・AUD)が無いときは、誰も通さない(安全側)', async () => {
    const keys = await rsaKeys();
    const t = await jwt(keys, {});
    expect(await (await verifier(keys, { teamDomain: '', aud: AUD })).v(req(t))).toBeNull();
    expect(await (await verifier(keys, { teamDomain: TEAM, aud: '' })).v(req(t))).toBeNull();
    expect(await cloudflareAccessVerifier({}, { now: () => NOW })(req(t))).toBeNull();
  });

  it('ヘッダーが無い・形式が違うものは拒否', async () => {
    const keys = await rsaKeys();
    const { v } = await verifier(keys);
    expect(await v(req())).toBeNull();
    expect(await v(req('garbage'))).toBeNull();
    expect(await v(req('a.b.c'))).toBeNull();
  });

  it('期限切れ・まだ有効でない・aud 違い・iss 違いは拒否', async () => {
    const keys = await rsaKeys();
    const { v } = await verifier(keys);
    expect(await v(req(await jwt(keys, { exp: sec - 1 })))).toBeNull();
    expect(await v(req(await jwt(keys, { nbf: sec + 3600 })))).toBeNull();
    expect(await v(req(await jwt(keys, { aud: ['other'] })))).toBeNull();
    expect(await v(req(await jwt(keys, { aud: 'other' })))).toBeNull();
    expect(await v(req(await jwt(keys, { iss: 'https://evil.cloudflareaccess.com' })))).toBeNull();
    expect(await v(req(await jwt(keys, { aud: AUD })))).not.toBeNull(); // aud が文字列でも一致すれば通る
  });

  it('署名の改ざん・別の鍵で署名・alg の差し替え(none / HS256)・未知の kid は拒否', async () => {
    const keys = await rsaKeys();
    const other = await rsaKeys();
    const { v } = await verifier(keys);
    expect(await v(req(await jwt(keys, {}, { tamper: true })))).toBeNull();
    expect(await v(req(await jwt(other, {})))).toBeNull();
    expect(await v(req(await jwt(keys, {}, { alg: 'none' })))).toBeNull();
    expect(await v(req(await jwt(keys, {}, { alg: 'HS256' })))).toBeNull();
    expect(await v(req(await jwt(keys, {}, { kid: 'unknown' })))).toBeNull();
  });

  it('公開鍵の取得に失敗しても、例外にせず拒否する', async () => {
    const keys = await rsaKeys();
    const v = cloudflareAccessVerifier({ teamDomain: TEAM, aud: AUD }, { fetchJwks: async () => { throw new Error('network'); }, now: () => NOW });
    expect(await v(req(await jwt(keys, {})))).toBeNull();
  });
});
