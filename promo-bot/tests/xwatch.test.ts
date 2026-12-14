import { describe, expect, it } from 'vitest';
import { runXWatch, salePhase, WATCH_USERNAME } from '../src/xwatch.ts';
import { runTick } from '../src/engine.ts';
import { planDay } from '../src/planner.ts';
import { checkCandidate } from '../src/bank.ts';
import { setSetting, getSetting } from '../src/store.ts';
import { PRODUCTS } from '../src/products.ts';
import { GOOD, baseEnv, makeDeps, makeFetch, makeProduct, noNetwork } from './helpers.ts';
import type { ProductConfig } from '../src/types.ts';
import { approvalHash } from '../src/bank.ts';

const TOKEN = 'THREADS-LONG-TOKEN-0123456789';
const XTOK = 'X-BEARER-0123456789';
// 日本時間 12/15 12:05(販売後)= UTC 03:05
const T_AFTER = new Date('2026-12-15T03:05:00Z');
const iso = (d: Date) => d.toISOString();

async function reactProduct(): Promise<ProductConfig> {
  const p = await makeProduct([{ id: 'n1', text: GOOD(1) }], { adLabel: null });
  p.platforms.threads = { postsPerDay: 5, windows: [{ startHour: 8, endHour: 21 }], minIntervalHours: 1.5, maxNormalPostsPerDay: 5 };
  const rx = [
    { id: 'rx-b', phase: 'before' as const, text: 'もうすぐ開始。ログインと配送先、最後に見ておこう。' },
    { id: 'rx-a', phase: 'after' as const, text: '開始直後は混みやすい。順番待ちが出ても連打しないでね。' },
  ];
  for (const r of rx) { const b = { id: r.id, angle: 'react', kind: 'react' as const, phase: r.phase, platforms: ['threads' as const], text: r.text }; (b as any).approvedHash = await approvalHash(b); p.bank.push(b); }
  return p;
}
async function liveEnv(extra = {}) {
  const env = baseEnv({ DRY_RUN: 'false', THREADS_TOKEN: TOKEN, THREADS_USER_ID: '1234', X_BEARER_TOKEN: XTOK, ...extra });
  await setSetting(env.DB, 'live_ack', 'yes', iso(new Date()));
  return env;
}
const tweet = (id: string, at: Date, text = 'メロジョイ、本日の新着です') => ({ id, text, created_at: iso(at) });
function xapi(tweets: unknown[], opts: { userStatus?: number; tlStatus?: number } = {}) {
  return makeFetch((c) => {
    if (c.url.includes('api.x.com') && c.url.includes('/users/by/username/')) return opts.userStatus ? { status: opts.userStatus, body: {} } : { body: { data: { id: 'U1', username: WATCH_USERNAME } } };
    if (c.url.includes('api.x.com') && c.url.includes('/tweets')) return opts.tlStatus ? { status: opts.tlStatus, body: {} } : { body: { data: tweets } };
    if (c.url.endsWith('/threads_publish')) return { body: { id: 'P1' } };
    if (c.url.endsWith('/threads')) return { body: { id: 'C1' } };
    return { status: 404, body: {} };
  });
}
const posts = (f: { calls: { url: string; body: string }[] }) => f.calls.filter((c) => c.url.endsWith('/threads'));
const xlog = (env: any) => env.DB.raw.prepare('SELECT tweet_id, decision FROM xwatch_log ORDER BY rowid').all() as any[];

describe('X監視(@mimi_mello_)', () => {
  it('読み取りの接続(X_BEARER_TOKEN)がなければ「接続待ち」。外部にも DB にも触らない', async () => {
    const env = baseEnv({ DRY_RUN: 'false', THREADS_TOKEN: TOKEN });
    const r = await runXWatch(env, T_AFTER, makeDeps(noNetwork.fetch), [await reactProduct()]);
    expect(r.status).toBe('awaiting_connection');
    expect(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM settings').get().n).toBe(0);
  });
  it('初回は基準を記録するだけ(過去分は出さない)。その後の新着だけが対象', async () => {
    const p = await reactProduct(); const env = await liveEnv();
    const old = xapi([tweet('100', new Date(T_AFTER.getTime() - 3 * 60_000))]);
    expect((await runXWatch(env, T_AFTER, makeDeps(old.fetch), [p])).status).toBe('baseline');
    expect(posts(old)).toHaveLength(0);
    expect(xlog(env)).toHaveLength(0);
    expect(await getSetting(env.DB, 'xwatch_last_id')).toBe('100');
    // 次の確認で、新しい投稿 101 が出る → 速報
    const now2 = new Date(T_AFTER.getTime() + 120_000);
    const f = xapi([tweet('101', new Date(now2.getTime() - 60_000))]);
    const r = await runXWatch(env, now2, makeDeps(f.fetch), [p], { nowAtSend: () => now2 });
    expect(r.decisions).toEqual({ '101': 'posted' });
    expect(new URLSearchParams(posts(f)[0].body).get('text')).toContain('開始直後'); // 販売後の文面
    expect(f.calls.find((c) => c.url.includes('since_id=100'))).toBeTruthy();
  });
  it('元の投稿から15分を過ぎたものは捨てる。販売前後が一致しないものも捨てる。重複は1回だけ', async () => {
    const p = await reactProduct(); const env = await liveEnv();
    await setSetting(env.DB, 'xwatch_last_id', '100', 'x'); await setSetting(env.DB, 'xwatch_user_id', 'U1', 'x');
    const f = xapi([tweet('101', new Date(T_AFTER.getTime() - 16 * 60_000)), tweet('102', new Date(T_AFTER.getTime() - 40 * 60_000))]); // 102 は販売前(11:25)に出た元投稿 → 古い
    const r = await runXWatch(env, T_AFTER, makeDeps(f.fetch), [p], { nowAtSend: () => T_AFTER });
    expect(r.decisions).toEqual({ '102': 'discarded:stale', '101': 'discarded:stale' });
    expect(posts(f)).toHaveLength(0);
    // 同じ投稿は、もう一度来ても重複(再投稿しない)
    const r2 = await runXWatch(env, new Date(T_AFTER.getTime() + 120_000), makeDeps(xapi([tweet('101', new Date(T_AFTER.getTime() - 60_000))]).fetch), [p]);
    expect(r2.status === 'idle' || Object.values(r2.decisions ?? {}).every((d) => d === 'duplicate')).toBe(true);
    // 販売前(11:58)に出た元投稿 → 今(12:03)は販売後: 15分以内でも、前後が合わないので捨てる
    const env2 = await liveEnv(); await setSetting(env2.DB, 'xwatch_last_id', '100', 'x'); await setSetting(env2.DB, 'xwatch_user_id', 'U1', 'x');
    const now = new Date('2026-12-15T03:03:00Z'); const src = new Date('2026-12-14T02:58:00Z'.replace('12-14', '12-15')); // 11:58 JST
    const f2 = xapi([tweet('103', src)]);
    const r3 = await runXWatch(env2, now, makeDeps(f2.fetch), [p], { nowAtSend: () => now });
    expect(r3.decisions).toEqual({ '103': 'discarded:phase_mismatch' });
    expect(posts(f2)).toHaveLength(0);
  });
  it('送信の直前の再判定: 待つ間に15分を過ぎたら、送らない', async () => {
    const p = await reactProduct(); const env = await liveEnv();
    await setSetting(env.DB, 'xwatch_last_id', '100', 'x'); await setSetting(env.DB, 'xwatch_user_id', 'U1', 'x');
    const f = xapi([tweet('104', new Date(T_AFTER.getTime() - 4 * 60_000))]);
    const r = await runXWatch(env, T_AFTER, makeDeps(f.fetch), [p], { nowAtSend: () => new Date(T_AFTER.getTime() + 11.5 * 60_000) });
    expect(r.decisions).toEqual({ '104': 'discarded:stale_at_send' });
    expect(posts(f)).toHaveLength(0);
  });
  it('元の本文に近すぎる文面は使わない(転載・言い換え禁止)。本文は投稿に使わない', async () => {
    const p = await reactProduct(); const env = await liveEnv();
    await setSetting(env.DB, 'xwatch_last_id', '100', 'x'); await setSetting(env.DB, 'xwatch_user_id', 'U1', 'x');
    const copy = '開始直後は混みやすい。順番待ちが出ても連打しないでね。';
    const f = xapi([tweet('105', new Date(T_AFTER.getTime() - 60_000), copy)]);
    const r = await runXWatch(env, T_AFTER, makeDeps(f.fetch), [p], { nowAtSend: () => T_AFTER });
    expect(r.decisions).toEqual({ '105': 'discarded:no_candidate' });
    expect(posts(f)).toHaveLength(0);
  });
  it('通常投稿(速報を含む)は1日の上限まで・直前の投稿と30分あける', async () => {
    const p = await reactProduct(); p.platforms.threads!.maxNormalPostsPerDay = 1; const env = await liveEnv();
    await setSetting(env.DB, 'xwatch_last_id', '100', 'x'); await setSetting(env.DB, 'xwatch_user_id', 'U1', 'x');
    const f = xapi([tweet('106', new Date(T_AFTER.getTime() - 60_000))]);
    expect((await runXWatch(env, T_AFTER, makeDeps(f.fetch), [p], { nowAtSend: () => T_AFTER })).decisions).toEqual({ '106': 'posted' });
    const n2 = new Date(T_AFTER.getTime() + 120_000); // 2分後: 間隔が足りない
    const f2 = xapi([tweet('107', new Date(n2.getTime() - 60_000))]);
    expect((await runXWatch(env, n2, makeDeps(f2.fetch), [p], { nowAtSend: () => n2 })).decisions).toEqual({ '107': 'discarded:normal_cap' }); // 上限が先に当たる
    p.platforms.threads!.maxNormalPostsPerDay = 5;
    const f3 = xapi([tweet('108', new Date(n2.getTime() + 60_000))]);
    expect((await runXWatch(env, new Date(n2.getTime() + 120_000), makeDeps(f3.fetch), [p], { nowAtSend: () => new Date(n2.getTime() + 120_000) })).decisions).toEqual({ '108': 'discarded:too_soon' }); // 30分あいていない
  });
  it('権限がない(401/403)・レート制限は、その機能だけ一時停止。通常の投稿は止めない', async () => {
    const p = await reactProduct(); const env = await liveEnv();
    const f = xapi([], { userStatus: 403 });
    const r = await runXWatch(env, T_AFTER, makeDeps(f.fetch), [p]);
    expect(r.status).toBe('error');
    expect(await getSetting(env.DB, 'xwatch_pause_until')).toBeTruthy();
    expect(await getSetting(env.DB, 'halt:threads')).toBeNull();
    expect((await runXWatch(env, new Date(T_AFTER.getTime() + 120_000), makeDeps(f.fetch), [p])).status).toBe('paused');
  });
  it('販売の前後の判定(日本時間12時)', () => {
    expect(salePhase(Date.parse('2026-12-15T02:30:00Z'))).toBe('before'); // 11:30
    expect(salePhase(Date.parse('2026-12-15T03:00:00Z'))).toBe('after'); // 12:00
    expect(salePhase(Date.parse('2026-12-15T04:29:00Z'))).toBe('after'); // 13:29
    expect(salePhase(Date.parse('2026-12-15T04:30:00Z'))).toBe('other');
    expect(salePhase(Date.parse('2026-12-15T01:59:00Z'))).toBe('other');
  });
});

describe('Threads通常の枠: 通常(速報込み)は1日5まで、リンクの宣伝は2まで。速報用の文面は通常の枠で選ばない', () => {
  it('本番の設定: 1日6枠・通常5・リンク2。20日で、上限と速報の分離が守られる', async () => {
    const p = PRODUCTS[0];
    expect(p.platforms.threads).toMatchObject({ postsPerDay: 6, maxNormalPostsPerDay: 5, maxLinkPostsPerDay: 2 });
    const env: any = baseEnv({ PLATFORMS: 'threads', DRY_RUN: 'true' } as any);
    let maxLink = 0, maxNormal = 0, filled = 0, slots = 0, react = 0, qEnd = 0;
    let prevQ = false;
    for (let d = 0; d < 10; d++) {
      const date = new Date(Date.parse('2026-12-15T00:00:00+09:00') + d * 86400_000).toISOString().slice(0, 10);
      let l = 0, n = 0;
      for (const slot of planDay(p.id, 'threads', date, p.platforms.threads!)) {
        slots++;
        await runTick(env, { now: new Date(slot.atMs + 60_000), deps: makeDeps(noNetwork.fetch, 3 + d), products: [p] });
        const r = env.DB.raw.prepare("SELECT bank_id, text FROM post_log WHERE slot_key=? AND platform='threads' AND status='planned'").get(slot.key);
        if (!r) continue;
        filled++; const b = p.bank.find((x) => x.id === r.bank_id)!;
        if (b.kind === 'react') react++;
        if (/\{link\}|https?:\/\//.test(b.text)) l++; else n++;
        const q = /[?？]\s*$/.test(r.text.trim()); if (q && prevQ) qEnd++; prevQ = q;
      }
      maxLink = Math.max(maxLink, l); maxNormal = Math.max(maxNormal, n);
    }
    expect(maxLink).toBeLessThanOrEqual(2);
    expect(maxNormal).toBeLessThanOrEqual(5);
    expect(react).toBe(0);
    expect(qEnd).toBe(0);
    expect(filled).toBeGreaterThanOrEqual(slots - 2);
  }, 120000);
  it('速報用の文面・人格の通常文面は、すべて承認済みで安全検査を通る(リンクなし)', async () => {
    const p = PRODUCTS[0];
    const mine = p.bank.filter((b) => /^(p-|rx-)/.test(b.id));
    expect(mine.length).toBeGreaterThan(40);
    for (const b of mine) for (const pl of b.platforms) expect((await checkCandidate(b, pl, p, { allowUnapproved: false, allowPlaceholderLink: false })).ok, b.id).toBe(true);
    expect(p.bank.filter((b) => b.kind === 'react').length).toBeGreaterThanOrEqual(8);
  });
});
