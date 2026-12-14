import { describe, expect, it } from 'vitest';
import { publishBuffer, ResultUnknownError, BUFFER_ENDPOINT, CREATE_POST_MUTATION } from '../src/adapters/buffer.ts';
import { PlatformError } from '../src/adapters/threads.ts';
import { runTick } from '../src/engine.ts';
import { handleRequest } from '../src/admin.ts';
import { planDay } from '../src/planner.ts';
import { setSetting, getSetting } from '../src/store.ts';
import { GOOD, baseEnv, makeDeps, makeFetch, makeProduct, noNetwork } from './helpers.ts';

const TOKEN = 'BUFTOKEN-secret-0123456789';
const CH = 'channel-id-abc123';
const DAY0 = '2026-12-04';
const slotTime = (p: Awaited<ReturnType<typeof makeProduct>>, platform: 'threads' | 'x', date: string, idx = 0) => new Date(planDay(p.id, platform, date, p.platforms[platform]!)[idx].atMs + 60_000);
const rows = (env: any, where = '1=1') => env.DB.raw.prepare(`SELECT * FROM post_log WHERE ${where} ORDER BY id`).all() as any[];
const ok = (status = 'sending', id = 'BUF-POST-1') => ({ body: { data: { createPost: { __typename: 'PostActionSuccess', post: { id, status } } } } });
const typed = (t: string, message = 'm') => ({ body: { data: { createPost: { __typename: t, message } } } });
const creds = { token: TOKEN, channelId: CH };

describe('Buffer アダプター(公式schema: createPost → PostActionPayload)', () => {
  it('リクエスト: api.buffer.com へ Bearer 認証の POST。createPost の入力は、必須項目を全部入れ、shareNow・automatic', async () => {
    const f = makeFetch(() => ok());
    const r = await publishBuffer({ creds, text: '本文テキスト' }, makeDeps(f.fetch));
    expect(r).toEqual({ id: 'BUF-POST-1', status: 'sending' });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toBe(BUFFER_ENDPOINT);
    expect(f.calls[0].method).toBe('POST');
    const b = JSON.parse(f.calls[0].body);
    expect(b.query).toBe(CREATE_POST_MUTATION);
    expect(b.query).toContain('... on MutationError { message }');
    expect(b.variables.input).toEqual({ text: '本文テキスト', channelId: CH, schedulingType: 'automatic', mode: 'shareNow', needsApproval: false, assets: [] });
  });
  it('Authorization ヘッダーに API キー。キーは本文には入らない', async () => {
    let auth = '';
    const f = makeFetch(() => ok());
    const wrapped = (async (u: any, init: any) => { auth = init.headers.authorization; return f.fetch(u, init); }) as typeof fetch;
    await publishBuffer({ creds, text: 'x' }, makeDeps(wrapped));
    expect(auth).toBe(`Bearer ${TOKEN}`);
    expect(f.calls[0].body).not.toContain(TOKEN);
  });
  it('status が sent / scheduled でも、受け付けた扱い', async () => {
    for (const s of ['sent', 'scheduled']) expect((await publishBuffer({ creds, text: 'x' }, makeDeps(makeFetch(() => ok(s)).fetch))).status).toBe(s);
  });

  const definite: [string, { status?: number; body: unknown }][] = [
    ['InvalidInputError', typed('InvalidInputError', 'bad')],
    ['NotFoundError', typed('NotFoundError')],
    ['UnauthorizedError', typed('UnauthorizedError')],
    ['LimitReachedError', typed('LimitReachedError', 'limit')],
    ['HTTP 401', { status: 401, body: { errors: [{ message: 'no', extensions: { code: 'UNAUTHORIZED' } }] } }],
    ['HTTP 403', { status: 403, body: {} }],
    ['HTTP 429(レート制限)', { status: 429, body: { errors: [{ extensions: { code: 'RATE_LIMIT_EXCEEDED' } }] } }],
    ['最上位 errors: UNAUTHORIZED', { body: { errors: [{ message: 'x', extensions: { code: 'UNAUTHORIZED' } }] } }],
    ['最上位 errors: NOT_FOUND', { body: { errors: [{ message: 'x', extensions: { code: 'NOT_FOUND' } }] } }],
    ['投稿は作られたが status=error', ok('error', 'P-ERR')],
    ['投稿は作られたが status=draft', ok('draft', 'P-DRAFT')],
  ];
  for (const [name, resp] of definite) {
    it(`確定した失敗(投稿は公開されていない): ${name}`, async () => {
      const f = makeFetch(() => resp);
      const p = publishBuffer({ creds, text: 'x' }, makeDeps(f.fetch));
      await expect(p).rejects.toBeInstanceOf(PlatformError);
      await expect(p).rejects.not.toBeInstanceOf(ResultUnknownError);
      expect(f.calls).toHaveLength(1); // 再送しない
    });
  }

  const unknown: [string, () => { status?: number; body: unknown }][] = [
    ['UnexpectedError', () => typed('UnexpectedError')],
    ['RestProxyError', () => typed('RestProxyError')],
    ['HTTP 500', () => ({ status: 500, body: {} })],
    ['HTTP 502', () => ({ status: 502, body: {} })],
    ['最上位 errors: UNEXPECTED', () => ({ body: { errors: [{ extensions: { code: 'UNEXPECTED' } }] } })],
    ['解釈できない形', () => ({ body: { hello: 'world' } })],
    ['成功なのに id が無い', () => ({ body: { data: { createPost: { __typename: 'PostActionSuccess', post: {} } } } })],
    ['未知の型', () => typed('SomethingNew')],
  ];
  for (const [name, mk] of unknown) {
    it(`結果が不明: ${name} → ResultUnknownError(再送しない)`, async () => {
      const f = makeFetch(mk);
      await expect(publishBuffer({ creds, text: 'x' }, makeDeps(f.fetch))).rejects.toBeInstanceOf(ResultUnknownError);
      expect(f.calls).toHaveLength(1);
    });
  }
  it('結果が不明: 通信の失敗・タイムアウト・JSON でない本文', async () => {
    const boom = (async () => { throw new Error('socket hang up'); }) as unknown as typeof fetch;
    await expect(publishBuffer({ creds, text: 'x' }, makeDeps(boom))).rejects.toBeInstanceOf(ResultUnknownError);
    const text = (async () => new Response('<html>oops</html>', { status: 200 })) as unknown as typeof fetch;
    await expect(publishBuffer({ creds, text: 'x' }, makeDeps(text))).rejects.toBeInstanceOf(ResultUnknownError);
  });
  it('エラーメッセージに API キーが出ない', async () => {
    const f = makeFetch(() => typed('InvalidInputError', `token ${TOKEN} is wrong`));
    const err = await publishBuffer({ creds, text: 'x' }, makeDeps(f.fetch)).catch((e) => e);
    expect(String(err.message)).not.toContain(TOKEN);
    const boom = (async () => { throw new Error(`failed with ${TOKEN}`); }) as unknown as typeof fetch;
    const err2 = await publishBuffer({ creds, text: 'x' }, makeDeps(boom)).catch((e) => e);
    expect(String(err2.message)).not.toContain(TOKEN);
  });
});

describe('エンジン: X を Buffer 経由で投稿(初期は無効・排他・再送しない)', () => {
  const liveEnv = async (extra: Record<string, unknown> = {}) => {
    const env = baseEnv({ DRY_RUN: 'false', PLATFORMS: 'x', DRYRUN_PLATFORMS: '', ...extra } as any);
    await setSetting(env.DB, 'live_ack', 'yes', new Date().toISOString());
    return env;
  };
  const buf = { X_BACKEND: 'buffer', BUFFER_API_TOKEN: TOKEN, BUFFER_CHANNEL_ID: CH };

  it('初期は無効: X_BACKEND 未設定なら、Buffer の資格情報があっても Buffer へは出ない(X の直接API の経路のまま)', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = await liveEnv({ BUFFER_API_TOKEN: TOKEN, BUFFER_CHANNEL_ID: CH });
    const a = await runTick(env, { now: slotTime(p, 'x', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(a[0]).toMatchObject({ action: 'failed', detail: 'x_credentials_missing' });
  });
  it('ドライラン(X が DRYRUN_PLATFORMS)では、Buffer が設定されていても外に出ない', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = await liveEnv({ ...buf, DRYRUN_PLATFORMS: 'x' });
    const a = await runTick(env, { now: slotTime(p, 'x', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(a[0].action).toBe('planned');
    expect(rows(env)[0]).toMatchObject({ mode: 'dry_run', status: 'planned' });
  });
  it('投稿: 承認済みの文面を1回だけ Buffer に送り、投稿IDと status を記録する', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = await liveEnv(buf);
    const f = makeFetch(() => ok('sending', 'BUF-77'));
    const t = slotTime(p, 'x', DAY0);
    const a = await runTick(env, { now: t, deps: makeDeps(f.fetch), products: [p] });
    expect(a[0]).toMatchObject({ action: 'posted' });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toBe(BUFFER_ENDPOINT);
    expect(JSON.parse(f.calls[0].body).variables.input.text).toBe(a[0].text);
    expect(rows(env)[0]).toMatchObject({ mode: 'live', status: 'posted', remote_id: 'BUF-77', detail: 'buffer_status=sending' });
    // 同じ枠を、同じ時刻にもう一度回しても、二重投稿しない
    await runTick(env, { now: t, deps: makeDeps(f.fetch), products: [p] });
    expect(f.calls).toHaveLength(1);
  });
  it('未承認の文面は送らない(承認の仕組みはそのまま)', async () => {
    const p = await makeProduct([{ text: GOOD(1), approve: false }]);
    const env = await liveEnv(buf);
    const a = await runTick(env, { now: slotTime(p, 'x', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(a[0].action).toBe('skipped');
    expect(rows(env)[0].status).toBe('skipped');
  });
  it('排他: Buffer と X の直接API の両方が設定されていたら、投稿せず停止する', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    for (const direct of [{ X_CONSUMER_KEY: 'k' }, { X_ACCESS_SECRET: 's' }]) {
      const env = await liveEnv({ ...buf, ...direct });
      const a = await runTick(env, { now: slotTime(p, 'x', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
      expect(a[0].action).toBe('failed');
      expect(a[0].detail).toMatch(/^x_backend_conflict/);
      expect(await getSetting(env.DB, 'halt:x')).toBeTruthy();
    }
  });
  it('資格情報が足りなければ、停止する', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = await liveEnv({ X_BACKEND: 'buffer', BUFFER_API_TOKEN: TOKEN });
    const a = await runTick(env, { now: slotTime(p, 'x', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(a[0]).toMatchObject({ action: 'failed', detail: 'buffer_credentials_missing' });
    expect(await getSetting(env.DB, 'halt:x')).toBeTruthy();
  });
  it('確定した失敗: 記録して X を停止。再送しない', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = await liveEnv(buf);
    const f = makeFetch(() => typed('LimitReachedError', 'daily limit'));
    const t = slotTime(p, 'x', DAY0);
    const a = await runTick(env, { now: t, deps: makeDeps(f.fetch), products: [p] });
    expect(a[0].action).toBe('failed');
    expect(rows(env)[0].status).toBe('failed');
    expect(await getSetting(env.DB, 'halt:x')).toBeTruthy();
    await runTick(env, { now: new Date(t.getTime() + 20 * 60_000), deps: makeDeps(f.fetch), products: [p] });
    expect(f.calls).toHaveLength(1); // 停止中なので、次の起動でも送らない
  });
  it('結果不明: 枠は「投稿中」のまま残し、X を停止。次の起動・解除後でも、同じ枠は再送しない', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = await liveEnv(buf);
    const f = makeFetch(() => ({ status: 502, body: {} }));
    const t = slotTime(p, 'x', DAY0);
    const a = await runTick(env, { now: t, deps: makeDeps(f.fetch), products: [p] });
    expect(a[0].action).toBe('failed');
    expect(a[0].detail).toMatch(/^result_unknown: buffer_http_502/);
    expect(rows(env)[0]).toMatchObject({ status: 'posting', remote_id: null }); // 「失敗」にも「成功」にもしない
    expect(await getSetting(env.DB, 'halt:x')).toBeTruthy();
    const ev = env.DB.raw.prepare("SELECT kind FROM event_log WHERE kind='result_unknown'").all();
    expect(ev).toHaveLength(1);

    // 停止中は何もしない
    await runTick(env, { now: new Date(t.getTime() + 20 * 60_000), deps: makeDeps(f.fetch), products: [p] });
    expect(f.calls.filter((x) => x.body.includes('CreatePost'))).toHaveLength(1); // 投稿の送信は1回だけ(照合の問い合わせは数えない)
    // 人が停止を解除しても、同じ枠は、DB の一意制約で二度と送られない
    env.DB.raw.prepare("DELETE FROM settings WHERE key = 'halt:x'").run();
    await runTick(env, { now: new Date(t.getTime() + 40 * 60_000), deps: makeDeps(f.fetch), products: [p] });
    expect(f.calls.filter((x) => x.body.includes('CreatePost'))).toHaveLength(1); // 投稿の送信は1回だけ(照合の問い合わせは数えない)
    expect(rows(env)).toHaveLength(1);
  });
  it('通信の失敗(送れたか不明)も、同じ扱い', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = await liveEnv(buf);
    const boom = (async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch;
    const a = await runTick(env, { now: slotTime(p, 'x', DAY0), deps: makeDeps(boom), products: [p] });
    expect(a[0].detail).toMatch(/^result_unknown: buffer_network/);
    expect(rows(env)[0].status).toBe('posting');
  });
  it('Threads には影響しない: X_BACKEND=buffer でも Threads は、これまでどおりの経路', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = await liveEnv({ ...buf, PLATFORMS: 'threads', THREADS_TOKEN: 'LONGLIVEDTOKEN-secret-0123456789', THREADS_USER_ID: '1234' });
    const f = makeFetch((c) => (c.url.endsWith('/threads_publish') ? { body: { id: 'POST123' } } : { body: { id: 'CONTAINER1' } }));
    const a = await runTick(env, { now: slotTime(p, 'threads', DAY0), deps: makeDeps(f.fetch), products: [p] });
    expect(a[0].action).toBe('posted');
    expect(f.calls.some((c) => c.url.includes('buffer.com'))).toBe(false);
  });
});

describe('/status: Buffer の設定状況(値は出さない)', () => {
  it('x_backend / buffer_credentials_present / x_backend_conflict を返す。キーそのものは返さない', async () => {
    const env = baseEnv({ ADMIN_KEY: 'KEY', X_BACKEND: 'buffer', BUFFER_API_TOKEN: TOKEN, BUFFER_CHANNEL_ID: CH, X_CONSUMER_KEY: 'k' } as any);
    const res = await handleRequest(new Request('https://x.test/status', { headers: { authorization: 'Bearer KEY' } }), env, makeDeps(noNetwork.fetch));
    const text = await res.text();
    const j = JSON.parse(text);
    expect(j).toMatchObject({ x_backend: 'buffer', buffer_credentials_present: true, x_backend_conflict: true });
    expect(text).not.toContain(TOKEN);
    const res2 = await handleRequest(new Request('https://x.test/status', { headers: { authorization: 'Bearer KEY' } }), baseEnv({ ADMIN_KEY: 'KEY' } as any), makeDeps(noNetwork.fetch));
    expect(await res2.json()).toMatchObject({ x_backend: 'direct', buffer_credentials_present: false, x_backend_conflict: false });
  });
});

describe('X専用フィルタ(textMustInclude / textMustNotMatch): X だけを、特定の記事への文面に限る', () => {
  const BODY = (n: number) => GOOD(n).replace('\n{link}', '');
  const URL_FREE = 'https://note.com/famous_turkey257/n/ne2d21c943c9d';
  const liveEnv = async () => {
    const env = baseEnv({ DRY_RUN: 'false', PLATFORMS: 'x', DRYRUN_PLATFORMS: '', X_BACKEND: 'buffer', BUFFER_API_TOKEN: TOKEN, BUFFER_CHANNEL_ID: CH } as any);
    await setSetting(env.DB, 'live_ack', 'yes', new Date().toISOString());
    return env;
  };
  const withFilter = (p: Awaited<ReturnType<typeof makeProduct>>, f: { textMustInclude?: string[]; textMustNotMatch?: string[] }) => ({ ...p, platforms: { ...p.platforms, x: { ...p.platforms.x!, ...f } } });

  it('URL を含む文面だけが選ばれる。含まない承認済みの文面は、Xには出ない(Threads は制限なし)', async () => {
    const p0 = await makeProduct([
      { id: 'paid', text: `${BODY(1)}\n{link}` },
      { id: 'free', text: `${BODY(2)}\n${URL_FREE}` },
    ]);
    const p = withFilter(p0, { textMustInclude: [URL_FREE] });
    const env = await liveEnv();
    const f = makeFetch(() => ok());
    const a = await runTick(env, { now: slotTime(p, 'x', DAY0), deps: makeDeps(f.fetch), products: [p] });
    expect(a[0]).toMatchObject({ action: 'posted', detail: 'free' });
    expect(JSON.parse(f.calls[0].body).variables.input.text).toContain(URL_FREE);
  });
  it('除外する表現(例: 以前の投稿と同じ書き出し)を含む文面は使わない。使える文面がなければ、何も送らず記録だけ', async () => {
    const p0 = await makeProduct([{ id: 'dup', text: `無料版を知らずに${BODY(1)}\n${URL_FREE}` }]);
    const p = withFilter(p0, { textMustInclude: [URL_FREE], textMustNotMatch: ['無料版を知らずに'] });
    const env = await liveEnv();
    const a = await runTick(env, { now: slotTime(p, 'x', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(a[0].action).toBe('skipped');
    expect(a[0].detail).toContain('platform_filter');
    expect(rows(env)[0].status).toBe('skipped');
  });
  it('正規表現が壊れている設定は、安全側: その文面は使わない', async () => {
    const p0 = await makeProduct([{ id: 'x1', text: `${BODY(1)}\n${URL_FREE}` }]);
    const p = withFilter(p0, { textMustNotMatch: ['(['] });
    const env = await liveEnv();
    const a = await runTick(env, { now: slotTime(p, 'x', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(a[0].action).toBe('skipped');
  });
  it('フィルタが無ければ、これまでどおり(制限なし)', async () => {
    const p = await makeProduct([{ id: 'any', text: `${BODY(1)}\n{link}` }]);
    const env = await liveEnv();
    const a = await runTick(env, { now: slotTime(p, 'x', DAY0), deps: makeDeps(makeFetch(() => ok()).fetch), products: [p] });
    expect(a[0].action).toBe('posted');
  });
});
