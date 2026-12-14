import { describe, expect, it } from 'vitest';
import { runEngage, engageApprovalHash, ENGAGE_HARD_MAX_PER_DAY } from '../src/engage.ts';
import { runTick } from '../src/engine.ts';
import { setSetting, getSetting } from '../src/store.ts';
import { planDay } from '../src/planner.ts';
import type { EngageConfig, EngageText, ProductConfig } from '../src/types.ts';
import { GOOD, baseEnv, makeDeps, makeFetch, makeProduct, noNetwork } from './helpers.ts';

const FREE = 'https://note.com/example/n/n0000';
const NOW = new Date('2026-12-14T03:00:00Z'); // 日本時間 12:00(窓の中)
const TOKEN = 'LONGLIVEDTOKEN-secret-0123456789';

async function engageProduct(over: Partial<EngageConfig> = {}, texts?: EngageText[]): Promise<ProductConfig> {
  const p = await makeProduct([{ text: GOOD(1) }], { adLabel: null });
  const raw: EngageText[] = texts ?? [
    { id: 'q1', kind: 'quote', text: `メロジョイ、大変ですよね…🥲 iPhone用の購入アシストを無料公開してます👇\n${FREE}` },
    { id: 'r1', kind: 'reply', text: `わかります〜！準備用のiPhoneツール、無料版あります🙌\n${FREE}` },
  ];
  for (const t of raw) if (!t.approvedHash) t.approvedHash = await engageApprovalHash(t);
  p.engage = { enabled: true, queries: ['メロジョイ'], searchType: 'TOP', maxPerDay: 5, minIntervalHours: 2, windows: [{ startHour: 9, endHour: 21 }], authorCooldownDays: 7, maxPostAgeHours: 72, skipAuthors: [], skipTextPatterns: ['転売'], texts: raw, ...over };
  return p;
}
const hit = (id: string, o: Record<string, unknown> = {}) => ({ id, text: 'メロジョイ買えなかった…', username: `user${id}`, permalink: `https://www.threads.com/@user${id}/post/${id}`, timestamp: '2026-12-14T00:00:00+0000', is_reply: false, is_quote_post: false, media_type: 'TEXT', ...o });
function api(hits: unknown[], opts: { publishFail?: boolean } = {}) {
  return makeFetch((c) => {
    if (c.url.includes('/keyword_search')) return { body: { data: hits } };
    if (c.url.includes('/me?fields=username')) return { body: { username: 'myaccount' } };
    if (c.url.endsWith('/threads_publish')) return { body: { id: 'ENG1' } };
    if (c.url.endsWith('/threads')) return opts.publishFail ? { status: 400, body: { error: { message: 'bad', code: 100 } } } : { body: { id: 'C1' } };
    return { status: 404, body: {} };
  });
}
async function liveEnv(extra = {}) {
  const env = baseEnv({ DRY_RUN: 'false', THREADS_TOKEN: TOKEN, THREADS_USER_ID: '1234', ENGAGE_LIVE: 'true', ...extra });
  await setSetting(env.DB, 'live_ack', 'yes', new Date().toISOString());
  return env;
}
const log = (env: any) => env.DB.raw.prepare('SELECT * FROM engage_log ORDER BY id').all() as any[];

describe('引用・返信(engage)', () => {
  it('二重の鍵: ENGAGE_LIVE が無ければ、実投稿せず「planned」の記録だけ。検索はするが、投稿の API は呼ばない', async () => {
    const p = await engageProduct();
    const env = await liveEnv({ ENGAGE_LIVE: undefined });
    const f = api([hit('100')]);
    const a = await runEngage(env, NOW, makeDeps(f.fetch), p, 'live', TOKEN);
    expect(a?.action).toBe('planned');
    expect(f.calls.some((c) => c.url.endsWith('/threads') || c.url.endsWith('/threads_publish'))).toBe(false);
    expect(log(env)[0]).toMatchObject({ mode: 'dry_run', status: 'planned', target_id: '100' });
  });
  it('実投稿(引用): quote_post_id を付けて、コンテナ作成 → 公開。トピックタグは付けない。記録される', async () => {
    const p = await engageProduct({}, [{ id: 'q1', kind: 'quote', text: `引用の文面です。iPhone用の購入アシスト、無料版あります🙌\n${FREE}` }]);
    p.platforms.threads!.topicTag = 'メロジョイ';
    const env = await liveEnv();
    const f = api([hit('100')]);
    const a = await runEngage(env, NOW, makeDeps(f.fetch), p, 'live', TOKEN);
    expect(a).toMatchObject({ action: 'posted', kind: 'quote', targetId: '100' });
    const create = f.calls.find((c) => c.url.endsWith('/threads'))!;
    const form = new URLSearchParams(create.body);
    expect(form.get('quote_post_id')).toBe('100');
    expect(form.get('reply_to_id')).toBeNull();
    expect(form.get('topic_tag')).toBeNull();
    expect(f.calls.filter((c) => c.url.endsWith('/threads_publish'))).toHaveLength(1);
    expect(log(env)[0]).toMatchObject({ mode: 'live', status: 'posted', remote_id: 'ENG1', kind: 'quote' });
  });
  it('実投稿(返信): reply_to_id を付ける', async () => {
    const p = await engageProduct({}, [{ id: 'r1', kind: 'reply', text: `返信の文面です。無料版あります🙌\n${FREE}` }]);
    const f = api([hit('200')]);
    const a = await runEngage(await liveEnv(), NOW, makeDeps(f.fetch), p, 'live', TOKEN);
    expect(a?.kind).toBe('reply');
    expect(new URLSearchParams(f.calls.find((c) => c.url.endsWith('/threads'))!.body).get('reply_to_id')).toBe('200');
  });
  it('相手の絞り込み: 自分の投稿・返信・引用・古い投稿・転売の話題・除外した相手は、選ばない', async () => {
    const p = await engageProduct({ skipAuthors: ['blocked'] });
    const env = await liveEnv();
    await setSetting(env.DB, 'threads_username', 'MyAccount', NOW.toISOString());
    const f = api([
      hit('1', { username: 'myaccount' }), hit('2', { is_reply: true }), hit('3', { is_quote_post: true }),
      hit('4', { timestamp: '2026-12-01T00:00:00+0000' }), hit('5', { text: 'メロジョイの転売ひどい' }), hit('6', { username: 'Blocked' }),
      hit('7', { text: `無料版はこちら ${FREE}` }), hit('8'),
    ]);
    const a = await runEngage(env, NOW, makeDeps(f.fetch), p, 'live', TOKEN);
    expect(a?.targetId).toBe('8');
  });
  it('同じ投稿には1回だけ。同じ相手には、クールダウンのあいだ続けない', async () => {
    const p = await engageProduct({ minIntervalHours: 0 });
    const env = await liveEnv();
    const f = api([hit('100', { username: 'same' }), hit('101', { username: 'same' }), hit('102', { username: 'other' })]);
    const deps = makeDeps(f.fetch);
    expect((await runEngage(env, NOW, deps, p, 'live', TOKEN))?.targetId).toBe('100');
    expect((await runEngage(env, new Date(NOW.getTime() + 60_000), deps, p, 'live', TOKEN))?.targetId).toBe('102'); // 101 は同じ相手
    const r = await runEngage(env, new Date(NOW.getTime() + 120_000), deps, p, 'live', TOKEN);
    expect(r?.action).toBe('noop');
    expect(log(env).map((x) => x.target_id)).toEqual(['100', '102']);
  });
  it('上限・間隔・時間帯: 守れないときは、ネットワークに出ない', async () => {
    const p = await engageProduct({ maxPerDay: 1 });
    const env = await liveEnv();
    const ok = api([hit('100')]);
    await runEngage(env, NOW, makeDeps(ok.fetch), p, 'live', TOKEN);
    expect(await runEngage(env, new Date(NOW.getTime() + 3 * 3600_000), makeDeps(noNetwork.fetch), p, 'live', TOKEN)).toBeNull(); // 1日の上限
    const p2 = await engageProduct();
    const env2 = await liveEnv();
    await runEngage(env2, NOW, makeDeps(api([hit('1')]).fetch), p2, 'live', TOKEN);
    expect(await runEngage(env2, new Date(NOW.getTime() + 3600_000), makeDeps(noNetwork.fetch), p2, 'live', TOKEN)).toBeNull(); // 最短間隔(2時間)
    expect(await runEngage(await liveEnv(), new Date('2026-12-14T16:00:00Z'), makeDeps(noNetwork.fetch), p2, 'live', TOKEN)).toBeNull(); // 日本時間 01:00(窓の外)
    expect(ENGAGE_HARD_MAX_PER_DAY).toBe(10);
  });
  it('未承認・リンターNGの文面しかなければ、何もしない(ネットワークにも出ない)', async () => {
    const un = await engageProduct({}, [{ id: 'x', kind: 'quote', text: `未承認の文面\n${FREE}`, approvedHash: 'deadbeef' }]);
    expect(await runEngage(await liveEnv(), NOW, makeDeps(noNetwork.fetch), un, 'live', TOKEN)).toBeNull();
    const bad = await engageProduct({}, [{ id: 'y', kind: 'quote', text: `必ず買えます！今すぐ\n${FREE}` }]);
    expect(await runEngage(await liveEnv(), NOW, makeDeps(noNetwork.fetch), bad, 'live', TOKEN)).toBeNull();
  });
  it('失敗したら再試行せず、engage だけを止める(通常の Threads の停止は入らない)', async () => {
    const p = await engageProduct({ minIntervalHours: 0 });
    const env = await liveEnv();
    const f = api([hit('100'), hit('101', { username: 'b' })], { publishFail: true });
    const deps = makeDeps(f.fetch);
    const a = await runEngage(env, NOW, deps, p, 'live', TOKEN);
    expect(a?.action).toBe('failed');
    expect(await getSetting(env.DB, 'halt:engage')).toBeTruthy();
    expect(await getSetting(env.DB, 'halt:threads')).toBeNull();
    const calls = f.calls.length;
    expect(await runEngage(env, new Date(NOW.getTime() + 60_000), deps, p, 'live', TOKEN)).toBeNull();
    expect(f.calls.length).toBe(calls);
    expect(log(env)[0].status).toBe('failed');
  });
  it('検索が断られたら(未承認など)、3時間、検索を止める。何も投稿しない', async () => {
    const p = await engageProduct();
    const env = await liveEnv();
    const f = makeFetch((c) => (c.url.includes('/keyword_search') ? { status: 403, body: { error: { message: 'permission', code: 10 } } } : { body: { username: 'me' } }));
    const a = await runEngage(env, NOW, makeDeps(f.fetch), p, 'live', TOKEN);
    expect(a?.detail).toMatch(/^search_error/);
    expect(await runEngage(env, new Date(NOW.getTime() + 3600_000), makeDeps(noNetwork.fetch), p, 'live', TOKEN)).toBeNull();
    expect(log(env)).toHaveLength(0);
  });
  it('無効(enabled:false)・停止中・全体がドライラン: 実投稿しない', async () => {
    const off = await engageProduct({ enabled: false });
    expect(await runEngage(await liveEnv(), NOW, makeDeps(noNetwork.fetch), off, 'live', TOKEN)).toBeNull();
    const p = await engageProduct();
    const env = await liveEnv();
    await setSetting(env.DB, 'halt:engage', 'x', NOW.toISOString());
    expect(await runEngage(env, NOW, makeDeps(noNetwork.fetch), p, 'live', TOKEN)).toBeNull();
    const env2 = await liveEnv();
    const f = api([hit('100')]);
    const a = await runEngage(env2, NOW, makeDeps(f.fetch), p, 'dry_run', TOKEN);
    expect(a?.action).toBe('planned');
    expect(f.calls.some((c) => c.url.endsWith('/threads'))).toBe(false);
  });
  it('runTick から呼ばれる。通常の投稿と並んで動き、engage の失敗は通常の投稿を止めない', async () => {
    const p = await engageProduct({ windows: [{ startHour: 0, endHour: 24 }] });
    const env = await liveEnv();
    const f = makeFetch((c) => {
      if (c.url.includes('/keyword_search')) return { body: { data: [hit('100')] } };
      if (c.url.includes('/me?fields=username')) return { body: { username: 'me' } };
      if (c.url.endsWith('/threads_publish')) return { body: { id: 'P' } };
      if (c.url.endsWith('/threads')) return new URLSearchParams(c.body).get('quote_post_id') ? { status: 400, body: { error: { message: 'bad', code: 100 } } } : { body: { id: 'C' } };
      return { status: 404, body: {} };
    });
    const slot = planDay(p.id, 'threads', '2026-12-14', p.platforms.threads!)[0];
    const now = new Date(Math.max(slot.atMs + 60_000, NOW.getTime()));
    const acts = await runTick(env, { now, deps: makeDeps(f.fetch), products: [p] });
    expect(acts.find((a) => a.slotKey?.startsWith('engage:'))?.action).toBe('failed');
    expect(acts.find((a) => a.slotKey === slot.key)?.action).toBe('posted');
    expect(await getSetting(env.DB, 'halt:threads')).toBeNull();
  });
});
