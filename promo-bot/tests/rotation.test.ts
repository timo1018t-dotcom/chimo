import { describe, expect, it } from 'vitest';
import { runTick } from '../src/engine.ts';
import { planDay } from '../src/planner.ts';
import { hasLink, pickPost, textSimilarity } from '../src/bank.ts';
import { computeWeights, engagementRate, weekKey, weeklyReview, angleWeights, MIN_TOTAL_POSTS } from '../src/metrics.ts';
import { reconcileBuffer } from '../src/reconcile.ts';
import { probeMetrics, whoami } from '../src/metrics.ts';
import { getHistory, setSetting, getSetting } from '../src/store.ts';
import { GOOD, baseEnv, makeDeps, makeFetch, makeProduct, noNetwork } from './helpers.ts';

const day = (d: string) => d;
const NOLINK = (n: number) => GOOD(n).replace('\n{link}', '');
const wide = { postsPerDay: 7, windows: [{ startHour: 8, endHour: 21 }], minIntervalHours: 1.5 };
async function runDay(p: Awaited<ReturnType<typeof makeProduct>>, date: string, seed = 3) {
  const env = baseEnv();
  const ids: string[] = [];
  for (const slot of planDay(p.id, 'threads', date, p.platforms.threads!)) {
    await runTick(env, { now: new Date(slot.atMs + 60_000), deps: makeDeps(noNetwork.fetch, seed), products: [p] });
    const r = env.DB.raw.prepare("SELECT bank_id FROM post_log WHERE slot_key=? AND status='planned'").get(slot.key);
    if (r) ids.push(r.bank_id);
  }
  return ids;
}

describe('1日の上限(リンク広告・季節)と類似の連投防止', () => {
  it('リンクつきの宣伝は、1日に設定の本数まで。残りはリンクなしの文面になる', async () => {
    const texts = [...Array.from({ length: 6 }, (_, i) => ({ id: `ad${i}`, angle: `A${i}`, text: GOOD(i + 1) })), ...Array.from({ length: 8 }, (_, i) => ({ id: `v${i}`, angle: `V${i}`, text: NOLINK(i + 20) }))];
    const p = await makeProduct(texts, { adLabel: null });
    p.platforms.threads = { ...wide, maxLinkPostsPerDay: 2 };
    const ids = await runDay(p, day('2026-12-20'));
    expect(ids.length).toBe(7);
    expect(ids.filter((id) => hasLink(p.bank.find((b) => b.id === id)!)).length).toBeLessThanOrEqual(2);
    expect(ids.filter((id) => id.startsWith('v')).length).toBeGreaterThanOrEqual(5);
  });
  it('季節の文面(期間つき)は、1日に1本まで', async () => {
    const texts = [...Array.from({ length: 4 }, (_, i) => ({ id: `s${i}`, angle: `S${i}`, text: GOOD(i + 1), availability: { threads: { until: '2026-12-24' } } })), ...Array.from({ length: 8 }, (_, i) => ({ id: `n${i}`, angle: `N${i}`, text: GOOD(i + 20) }))];
    const p = await makeProduct(texts, { adLabel: null });
    p.platforms.threads = { ...wide };
    const ids = await runDay(p, day('2026-12-20'));
    expect(ids.filter((id) => id.startsWith('s')).length).toBe(1);
    expect(ids.length).toBe(7);
  });
  it('直近の投稿と似すぎている文面は、選ばない(見送る)', async () => {
    const a = GOOD(1);
    const p = await makeProduct([{ id: 'a', text: a }, { id: 'a2', text: a.replace('その1です', 'その1ですよ') }], { adLabel: null });
    p.platforms.threads = { ...wide, postsPerDay: 2 };
    const env = baseEnv();
    const slots = planDay(p.id, 'threads', '2026-12-20', p.platforms.threads);
    const r1 = await runTick(env, { now: new Date(slots[0].atMs + 60_000), deps: makeDeps(noNetwork.fetch, 1), products: [p] });
    expect(r1[0].action).toBe('planned');
    const r2 = await runTick(env, { now: new Date(slots[1].atMs + 60_000), deps: makeDeps(noNetwork.fetch, 1), products: [p] });
    expect(r2[0].action).toBe('skipped');
    expect(r2[0].detail).toContain('similar');
    expect(textSimilarity(GOOD(1), GOOD(2))).toBeLessThan(0.5);
  });
  it('切り口ごとの重み: 0 の切り口は、他にあれば選ばれない。重みがなければ均等', async () => {
    const p = await makeProduct([{ id: 'x1', angle: 'A', text: GOOD(1) }, { id: 'x2', angle: 'B', text: GOOD(2) }]);
    const cands = p.bank.map((post) => ({ post }));
    const rng = (() => { let i = 0; return () => ((i++ * 0.37) % 1); })();
    for (let i = 0; i < 20; i++) expect(pickPost(cands, new Map(), undefined, 0, 14, rng, { A: 0, B: 1 })!.post.id).toBe('x2');
    const seen = new Set<string>(); for (let i = 0; i < 20; i++) seen.add(pickPost(cands, new Map(), undefined, 0, 14, rng)!.post.id);
    expect(seen.size).toBe(2);
  });
});

describe('成果の集計と週次の配分', () => {
  const row = (angle: string, views: number | null, likes = 0) => ({ angle, views, likes, replies: 0, reposts: 0, quotes: 0, clicks: 0 });
  it('反応率: 表示が測れていない投稿は含めない', () => {
    expect(engagementRate(row('a', null, 5))).toBeNull();
    expect(engagementRate(row('a', 0, 5))).toBeNull();
    expect(engagementRate(row('a', 100, 5))).toBe(0.05);
  });
  it('データが少ない・切り口が足りない・欠測のときは、均等(重みなし)', () => {
    expect(computeWeights([]).weights).toBeUndefined();
    expect(computeWeights(Array.from({ length: MIN_TOTAL_POSTS - 1 }, (_, i) => row(`a${i % 3}`, 100, 5))).weights).toBeUndefined();
    expect(computeWeights(Array.from({ length: 20 }, () => row('only', 100, 5))).weights).toBeUndefined(); // 切り口が1つ
    expect(computeWeights(Array.from({ length: 20 }, (_, i) => row(`a${i % 4}`, null, 5))).weights).toBeUndefined(); // 表示が全部欠測
  });
  it('十分なデータがあれば、0.5〜1.5倍の範囲で配分する(反応が高い切り口が重い)', () => {
    const rows = [...Array.from({ length: 10 }, () => row('hi', 100, 20)), ...Array.from({ length: 10 }, () => row('lo', 100, 1))];
    const w = computeWeights(rows).weights!;
    expect(w.hi).toBeGreaterThan(w.lo);
    for (const v of Object.values(w)) { expect(v).toBeGreaterThanOrEqual(0.5); expect(v).toBeLessThanOrEqual(1.5); }
  });
  it('週の区切りは、日本時間の月曜日', () => {
    expect(weekKey(new Date('2026-12-14T15:00:00Z'))).toBe('2026-12-14'); // 日本時間 12/15(火)
    expect(weekKey(new Date('2026-12-13T14:59:00Z'))).toBe('2026-12-07'); // 日本時間 12/13(日)
    expect(weekKey(new Date('2026-12-13T15:00:00Z'))).toBe('2026-12-14'); // 日本時間 12/14(月) 0:00
  });
  it('週次の見直し: 権限がなく測れない(欠測)ときは、均等のまま。同じ週は2回やらない。売上は扱わない', async () => {
    const p = await makeProduct([{ id: 'a', angle: 'A', text: GOOD(1) }]);
    const env = baseEnv();
    await setSetting(env.DB, 'angle_weights:threads', JSON.stringify({ A: 1.4 }), '2026-12-01T00:00:00Z'); // 以前の重み
    env.DB.raw.prepare("INSERT INTO post_log (created_at, product_id, platform, bank_id, slot_key, mode, status, remote_id, text) VALUES ('2026-12-10T00:00:00Z', ?, 'threads', 'a', '2026-12-10#0', 'live', 'posted', 'R1', 't')").run(p.id);
    const f = makeFetch(() => ({ status: 403, body: { error: { message: 'permission threads_manage_insights', code: 10 } } }));
    expect(await weeklyReview(env, new Date('2026-12-15T03:00:00Z'), makeDeps(f.fetch), [p], 'TOKEN-0123456789')).toBe(true);
    expect(await angleWeights(env.DB, 'threads')).toBeUndefined();
    const sum = JSON.parse((await getSetting(env.DB, 'metrics_summary'))!);
    expect(sum.threads.unavailable).toMatch(/threads_insights_http_403/);
    expect(sum.threads.weights).toBe('equal');
    expect(JSON.stringify(sum)).not.toMatch(/売上|revenue|sales/i);
    const calls = f.calls.length;
    expect(await weeklyReview(env, new Date('2026-12-16T03:00:00Z'), makeDeps(f.fetch), [p], 'TOKEN-0123456789')).toBe(false);
    expect(f.calls.length).toBe(calls);
  });
  it('週次の見直し: 投稿固有の400(消えた・読めない投稿)だけ記録して次へ進む。認証失効・権限・429・5xx・ネットワークは、そこで止める', async () => {
    const mk = async () => {
      const p = await makeProduct([{ id: 'a', angle: 'A', text: GOOD(1) }]); const env = baseEnv();
      for (const [i, id] of ['R1', 'R2', 'R3'].entries()) env.DB.raw.prepare("INSERT INTO post_log (created_at, product_id, platform, bank_id, slot_key, mode, status, remote_id, text) VALUES (?, ?, 'threads', 'a', ?, 'live', 'posted', ?, 't')").run('2026-12-1' + i + 'T00:00:00Z', p.id, '2026-12-1' + i + '#0', id);
      return { p, env };
    };
    const ok = { body: { data: [{ name: 'views', values: [{ value: 5 }] }, { name: 'likes', values: [{ value: 1 }] }] } };
    // R2 だけが消えている: 他の2件は保存、R2は記録して継続
    { const { p, env } = await mk();
      const f = makeFetch((c) => c.url.includes('/R2/') ? { status: 400, body: { error: { message: "Unsupported get request. Object with ID 'R2' does not exist", code: 100, error_subcode: 33 } } } : ok);
      await weeklyReview(env, new Date('2026-12-15T03:00:00Z'), makeDeps(f.fetch), [p], 'TOKEN-0123456789');
      const sum = JSON.parse((await getSetting(env.DB, 'metrics_summary'))!);
      expect(sum.threads).toMatchObject({ collected: 2, skipped_posts: 1, unavailable: null });
      expect(f.calls.filter((c) => c.url.includes('/insights')).length).toBe(3);
      expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM event_log WHERE kind = 'insights_post_skipped'").get().n).toBe(1);
    }
    // 全体の問題は、止める(以降の投稿には問い合わせない)
    for (const [status, body] of [[400, { error: { code: 190, message: 'token expired' } }], [400, { error: { code: 102, message: 'session' } }], [401, { error: { code: 190, message: 'x' } }], [403, { error: { code: 10, message: 'perm' } }], [429, { error: { code: 4, message: 'rate' } }], [500, { error: { code: 2, message: 'server' } }]] as const) {
      const { p, env } = await mk();
      const f = makeFetch((c) => c.url.includes('/R3/') ? ok : { status, body }); // 新しい順: R3(正常) → R2(全体の問題)
      await weeklyReview(env, new Date('2026-12-15T03:00:00Z'), makeDeps(f.fetch), [p], 'TOKEN-0123456789');
      const sum = JSON.parse((await getSetting(env.DB, 'metrics_summary'))!);
      expect(sum.threads.unavailable, String(status) + JSON.stringify(body)).toMatch(new RegExp('threads_insights_http_' + status));
      expect(sum.threads.skipped_posts).toBe(0);
      expect(sum.threads.collected).toBe(1); // R3 は保存済み。R2 で止まり、R1 には問い合わせない
      expect(f.calls.filter((c) => c.url.includes('/insights')).length).toBe(2);
    }
    // ネットワークエラーも止める
    { const { p, env } = await mk(); const f = makeFetch(() => { throw new Error('boom'); });
      await weeklyReview(env, new Date('2026-12-15T03:00:00Z'), makeDeps(f.fetch), [p], 'TOKEN-0123456789');
      expect(JSON.parse((await getSetting(env.DB, 'metrics_summary'))!).threads.unavailable).toMatch(/threads_insights_network/); }
  });
  it('週次の見直し: 測れた投稿が十分にあれば、重みを保存する', async () => {
    const p = await makeProduct([{ id: 'a', angle: 'A', text: GOOD(1) }]);
    const env = baseEnv();
    const ins = env.DB.raw.prepare("INSERT INTO post_metrics (fetched_at, platform, remote_id, bank_id, angle, views, likes, replies, reposts, quotes, clicks, source) VALUES ('2026-12-14T00:00:00Z', 'threads', ?, 'a', ?, 100, ?, 0, 0, 0, NULL, 'threads_insights')");
    for (let i = 0; i < 10; i++) { ins.run(`H${i}`, 'hi', 20); ins.run(`L${i}`, 'lo', 1); }
    const f = makeFetch(() => ({ status: 403, body: { error: { message: 'x' } } }));
    await weeklyReview(env, new Date('2026-12-15T03:00:00Z'), makeDeps(f.fetch), [p], undefined);
    const w = await angleWeights(env.DB, 'threads');
    expect(w!.hi).toBeGreaterThan(w!.lo);
  });
});

describe('Buffer のタイムアウトの自動照合(再送しない)', () => {
  const buf = { X_BACKEND: 'buffer', BUFFER_API_TOKEN: 'buffer-token-0123456789', BUFFER_CHANNEL_ID: 'CH1' } as const;
  async function setup(createdAt: string) {
    const env = baseEnv({ DRY_RUN: 'false', ...buf });
    await setSetting(env.DB, 'halt:x', '2026-12-14T12:00:40Z result_unknown: buffer_network: timeout', createdAt);
    env.DB.raw.prepare("INSERT INTO post_log (created_at, product_id, platform, bank_id, slot_key, mode, status, text) VALUES (?, 'test-product', 'x', 'bx', '2026-12-14#0', 'live', 'posting', ?)").run(createdAt, 'Xの文面です\nhttps://note.com/example/n/n0000');
    return env;
  }
  const handler = (nodes: unknown[], failPosts = false) => makeFetch((c) => {
    if (c.body.includes('GetOrganizations')) return { body: { data: { account: { organizations: [{ id: 'ORG1' }] } } } };
    if (failPosts) return { status: 500, body: {} };
    return { body: { data: { posts: { edges: nodes.map((node) => ({ node })) } } } };
  });
  const row = (env: any) => env.DB.raw.prepare("SELECT status, remote_id, detail FROM post_log WHERE platform='x'").get();
  const T0 = new Date('2026-12-14T12:00:00Z');
  it('Buffer に同じ本文の投稿があれば「送信済み」と記録し、その停止を解除する。再送はしない', async () => {
    const env = await setup(T0.toISOString());
    const f = handler([{ id: 'BP1', text: 'Xの文面です\nhttps://note.com/example/n/n0000', status: 'sent', createdAt: '2026-12-14T12:00:05Z', externalLink: 'https://x.com/Chimonst/status/999' }]);
    const r = await reconcileBuffer(env, new Date(T0.getTime() + 10 * 60_000), makeDeps(f.fetch));
    expect(r).toEqual({ resolved: 1, pending: 0 });
    expect(row(env)).toMatchObject({ status: 'posted', remote_id: '999' });
    expect(await getSetting(env.DB, 'halt:x')).toBeNull();
    expect(f.calls.some((c) => c.body.includes('CreatePost'))).toBe(false);
  });
  it('まだ5分たっていない・見つからない(3時間未満)・APIが答えない: 何も変えない(停止も残す)', async () => {
    const env = await setup(T0.toISOString());
    expect(await reconcileBuffer(env, new Date(T0.getTime() + 2 * 60_000), makeDeps(noNetwork.fetch))).toBeNull();
    const f1 = handler([]);
    expect(await reconcileBuffer(env, new Date(T0.getTime() + 60 * 60_000), makeDeps(f1.fetch))).toEqual({ resolved: 0, pending: 1 });
    const f2 = handler([], true);
    await reconcileBuffer(env, new Date(T0.getTime() + 60 * 60_000), makeDeps(f2.fetch));
    expect(row(env).status).toBe('posting');
    expect(await getSetting(env.DB, 'halt:x')).toBeTruthy();
  });
  it('3時間たっても見つからなければ「確認できなかった」と記録(再送しない・同じ文面は続けて出さない)。停止は解除', async () => {
    const env = await setup(T0.toISOString());
    const f = handler([]);
    expect(await reconcileBuffer(env, new Date(T0.getTime() + 181 * 60_000), makeDeps(f.fetch))).toEqual({ resolved: 1, pending: 0 });
    expect(row(env)).toMatchObject({ status: 'failed' });
    expect(row(env).detail).toMatch(/^unconfirmed:/);
    expect(await getSetting(env.DB, 'halt:x')).toBeNull();
    const h = await getHistory(env.DB, 'test-product', 'x', 'live');
    expect(h.map.has('bx')).toBe(true); // 使ったことになる(クールダウン)
  });
  it('Buffer の設定がなければ、何もしない', async () => {
    const env = baseEnv({ DRY_RUN: 'false' });
    expect(await reconcileBuffer(env, T0, makeDeps(noNetwork.fetch))).toBeNull();
  });
});

describe('読み取り専用の実API確認(probe)', () => {
  it('直近の投稿済み1件ずつを読むだけ。GET だけで、設定は変えず、トークンは返さない', async () => {
    const env = baseEnv({ DRY_RUN: 'false', X_BACKEND: 'buffer', BUFFER_API_TOKEN: 'buffer-secret-0123456789', BUFFER_CHANNEL_ID: 'CH1' } as any);
    await setSetting(env.DB, 'threads_token', 'THREADS-SECRET-0123456789', '2026-12-01T00:00:00Z');
    const ins = env.DB.raw.prepare("INSERT INTO post_log (created_at, product_id, platform, bank_id, slot_key, mode, status, remote_id, text) VALUES ('2026-12-14T00:00:00Z', 'p', ?, 'b', ?, 'live', 'posted', ?, ?)");
    ins.run('threads', '2026-12-14#0', 'TH1', 'ts'); ins.run('x', '2026-12-14#0', 'XR1', 'Xの本文');
    const before = env.DB.raw.prepare('SELECT COUNT(*) AS n FROM settings').get().n;
    const f = makeFetch((c) => {
      if (c.url.includes('/insights')) return { status: 403, body: { error: { message: 'permission THREADS-SECRET-0123456789 threads_manage_insights', code: 10 } } };
      if (c.url.includes('graph.threads.com')) return { body: { id: 'TH1' } };
      if (c.body.includes('GetOrganizations')) return { body: { data: { account: { organizations: [{ id: 'O' }] } } } };
      return { body: { data: { posts: { edges: [{ node: { id: 'B1', text: 'Xの本文', status: 'sent', metrics: [{ type: 'impressions', name: 'Impressions', value: 12 }] } }] } } } };
    });
    const r: any = await probeMetrics(env, makeDeps(f.fetch));
    expect(r.threads.insights_available).toBe(false);
    expect(r.threads.own_post_readable).toBe(true);
    expect(JSON.stringify(r)).not.toContain('THREADS-SECRET');
    expect(r.x.metrics_present).toBe(true);
    expect(f.calls.every((c) => c.method === 'GET' || c.url.includes('buffer'))).toBe(true);
    expect(f.calls.some((c) => c.body.includes('CreatePost'))).toBe(false);
    expect(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM settings').get().n).toBe(before);
  });
});

describe('whoami(現行トークンが期待のアカウントか。値は返さない)', () => {
  it('一致/不一致の真偽だけを返す。トークン・ID・ユーザー名は返さない。GET のみ', async () => {
    const mk = async (username: string) => {
      const env = baseEnv({ THREADS_USER_ID: '999' } as any);
      await setSetting(env.DB, 'threads_token', 'THREADS-SECRET-0123456789', '2026-12-01T00:00:00Z');
      const f = makeFetch(() => ({ body: { id: '999', username } }));
      return { r: (await whoami(env, makeDeps(f.fetch))) as any, f };
    };
    const ok = await mk('MewMewCaat');
    expect(ok.r).toMatchObject({ checked: true, username_matches_expected: true, id_matches_stored_user_id: true });
    const ng = await mk('someoneelse');
    expect(ng.r.username_matches_expected).toBe(false);
    for (const x of [ok, ng]) { const s = JSON.stringify(x.r); expect(s).not.toMatch(/THREADS-SECRET|999|someoneelse/); expect(x.f.calls.every((c) => c.method === 'GET')).toBe(true); }
    const none = await whoami(baseEnv(), makeDeps(noNetwork.fetch));
    expect(none).toMatchObject({ checked: false, reason: 'no_token' });
  });
});
