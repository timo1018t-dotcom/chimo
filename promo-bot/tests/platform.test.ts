import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { oauth1Signature } from '../src/adapters/x.ts';
import { loadThreadsToken, REFRESH_EVERY_MS } from '../src/threadsToken.ts';
import { handleRequest } from '../src/admin.ts';
import { LIVE_CONFIRM_PHRASE, modeOf } from '../src/engine.ts';
import { getSetting } from '../src/store.ts';
import { baseEnv, makeDeps, makeFetch, noNetwork } from './helpers.ts';

describe('X: OAuth 1.0a 署名', () => {
  it('X 公式ドキュメントの例と同じ署名になる', async () => {
    const params = {
      include_entities: 'true', oauth_consumer_key: 'xvz1evFS4wEEPTGEFPHBog', oauth_nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg',
      oauth_signature_method: 'HMAC-SHA1', oauth_timestamp: '1318622958', oauth_token: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb',
      oauth_version: '1.0', status: 'Hello Ladies + Gentlemen, a signed OAuth request!',
    };
    const sig = await oauth1Signature('POST', 'https://api.twitter.com/1/statuses/update.json', params, 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw', 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE');
    expect(sig).toBe('tnnArxj06cWHq44gCs1OSKk/jLY=');
  });
  it('別実装(node:crypto)の計算結果と一致する', async () => {
    const params = { oauth_consumer_key: 'ck', oauth_nonce: 'n', oauth_signature_method: 'HMAC-SHA1', oauth_timestamp: '1', oauth_token: 'tk', oauth_version: '1.0' };
    const base = 'POST&' + encodeURIComponent('https://api.x.com/2/tweets') + '&' + encodeURIComponent(Object.entries(params).map(([k, v]) => `${k}=${v}`).join('&'));
    const expected = createHmac('sha1', 'cs&ts').update(base).digest('base64');
    expect(await oauth1Signature('POST', 'https://api.x.com/2/tweets', params, 'cs', 'ts')).toBe(expected);
  });
});

describe('Threads 長期トークンの更新', () => {
  const T0 = new Date('2026-12-04T00:00:00Z');
  const env = () => baseEnv({ THREADS_TOKEN: 'TOKEN-AAAAAAAAAAAA' });

  it('取り込んだ直後は更新しない。10日たったら更新して、新しいトークンと期限を保存する', async () => {
    const e = env();
    const f = makeFetch((c) => ({ body: { access_token: 'TOKEN-BBBBBBBBBBBB', token_type: 'bearer', expires_in: 5183944 } }));
    const d = makeDeps(f.fetch);
    expect((await loadThreadsToken(e, T0, d)).status).toBe('ok');
    expect(f.calls).toHaveLength(0);
    const later = new Date(T0.getTime() + REFRESH_EVERY_MS + 1000);
    const st = await loadThreadsToken(e, later, d);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toContain('refresh_access_token?grant_type=th_refresh_token');
    expect(st.token).toBe('TOKEN-BBBBBBBBBBBB');
    expect(await getSetting(e.DB, 'threads_token')).toBe('TOKEN-BBBBBBBBBBBB');
    // その直後の起動では、もう更新しない
    await loadThreadsToken(e, new Date(later.getTime() + 15 * 60_000), d);
    expect(f.calls).toHaveLength(1);
  });
  it('secret の値を入れ替えたとき(再認可)は、D1 の値を置き換える', async () => {
    const e = env();
    await loadThreadsToken(e, T0, makeDeps(noNetwork.fetch));
    e.THREADS_TOKEN = 'TOKEN-NEWNEWNEWNEW';
    await loadThreadsToken(e, T0, makeDeps(noNetwork.fetch));
    expect(await getSetting(e.DB, 'threads_token')).toBe('TOKEN-NEWNEWNEWNEW');
  });
  it('更新に失敗しても、期限内なら今回は使える。失敗は記録される', async () => {
    const e = env();
    const f = makeFetch(() => ({ status: 400, body: { error: { message: 'bad', code: 190 } } }));
    await loadThreadsToken(e, T0, makeDeps(f.fetch));
    const st = await loadThreadsToken(e, new Date(T0.getTime() + REFRESH_EVERY_MS + 1000), makeDeps(f.fetch));
    expect(st.status).toBe('ok');
    expect(e.DB.raw.prepare("SELECT kind FROM event_log WHERE level='error'").all()).toEqual([{ kind: 'token_refresh_failed' }]);
  });
  it('60日をすぎたら expired(再認可が必要)', async () => {
    const e = env();
    await loadThreadsToken(e, T0, makeDeps(noNetwork.fetch));
    const st = await loadThreadsToken(e, new Date(T0.getTime() + 61 * 86400_000), makeDeps(noNetwork.fetch));
    expect(st.status).toBe('expired');
  });
  it('トークンがなければ missing', async () => {
    expect((await loadThreadsToken(baseEnv(), T0, makeDeps(noNetwork.fetch))).status).toBe('missing');
  });
});

describe('トークンの保守はドライランでも動く', () => {
  it('THREADS_TOKEN を入れて tick すると、D1 に取り込まれる。外部には出ない', async () => {
    const { runTick } = await import('../src/engine.ts');
    const e = baseEnv({ THREADS_TOKEN: 'TOKEN-AAAAAAAAAAAA' });
    await runTick(e, { now: new Date('2026-12-04T00:00:00Z'), deps: makeDeps(noNetwork.fetch), products: [] });
    expect(await getSetting(e.DB, 'threads_token')).toBe('TOKEN-AAAAAAAAAAAA');
    expect(noNetwork.calls).toHaveLength(0);
  });
});

describe('管理用HTTP', () => {
  const req = (path: string, method = 'GET', body?: unknown, key = 'KEY') => new Request('https://x.invalid' + path, { method, headers: { authorization: `Bearer ${key}` }, body: body ? JSON.stringify(body) : undefined });

  it('ADMIN_KEY が未登録なら 503、違う鍵なら 401', async () => {
    expect((await handleRequest(req('/status'), baseEnv())).status).toBe(503);
    expect((await handleRequest(req('/status', 'GET', undefined, 'WRONG'), baseEnv({ ADMIN_KEY: 'KEY' }))).status).toBe(401);
    expect((await handleRequest(new Request('https://x.invalid/status'), baseEnv({ ADMIN_KEY: 'KEY' }))).status).toBe(401);
  });
  it('/status は秘密の値を出さず、モードや枠を返す', async () => {
    const env = baseEnv({ ADMIN_KEY: 'KEY', THREADS_TOKEN: 'TOKEN-SECRETSECRET' });
    const res = await handleRequest(req('/status'), env, makeDeps(noNetwork.fetch));
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain('TOKEN-SECRETSECRET');
    expect(text).not.toContain('KEY"');
    expect(JSON.parse(text).mode).toBe('dry_run');
  });
  it('/live は確認の合言葉がないと拒否。/halt で停止、/resume で解除', async () => {
    const env = baseEnv({ ADMIN_KEY: 'KEY', DRY_RUN: 'false' });
    expect((await handleRequest(req('/live', 'POST', {}), env)).status).toBe(400);
    expect(await modeOf(env)).toBe('dry_run');
    expect((await handleRequest(req('/live', 'POST', { confirm: LIVE_CONFIRM_PHRASE }), env)).status).toBe(200);
    expect(await modeOf(env)).toBe('live');
    await handleRequest(req('/live/off', 'POST'), env);
    expect(await modeOf(env)).toBe('dry_run');
    await handleRequest(req('/halt', 'POST', { platform: 'threads', reason: 'テスト' }), env);
    expect(await getSetting(env.DB, 'halt:threads')).toContain('テスト');
    await handleRequest(req('/resume', 'POST', { platform: 'threads' }), env);
    expect(await getSetting(env.DB, 'halt:threads')).toBeNull();
  });
  it('/bank は各文面の承認とリンターの結果を返す', async () => {
    const res = await handleRequest(req('/bank'), baseEnv({ ADMIN_KEY: 'KEY' }));
    const list = (await res.json()) as any[];
    expect(list.length).toBeGreaterThanOrEqual(10);
    // 承認の有無は、所有者の作業で変わる。ここでは、返す項目の形だけを見る
    expect(list.every((x) => typeof x.approved === 'boolean' && x.id && typeof x.platforms === 'object')).toBe(true);
  });
});
