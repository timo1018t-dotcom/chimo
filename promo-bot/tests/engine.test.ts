import { describe, expect, it } from 'vitest';
import { runTick, modeOf } from '../src/engine.ts';
import { planDay, CATCHUP_MS, HARD_MAX_POSTS_PER_DAY } from '../src/planner.ts';
import { approvalHash, isApproved } from '../src/bank.ts';
import { jstDateString, jstMidnightUtcMs } from '../src/text.ts';
import { setSetting } from '../src/store.ts';
import { PRODUCTS } from '../src/products.ts';
import { GOOD, baseEnv, makeDeps, makeFetch, makeProduct, noNetwork } from './helpers.ts';

const DAY0 = '2026-12-04';
const dayN = (n: number) => jstDateString(new Date(jstMidnightUtcMs(DAY0) + n * 86400_000 + 3600_000));
/** その日の最初の枠の1分後(Cron が拾う時刻の想定) */
const slotTime = (p: Awaited<ReturnType<typeof makeProduct>>, platform: 'threads' | 'x', date: string, idx = 0) => new Date(planDay(p.id, platform, date, p.platforms[platform]!)[idx].atMs + 60_000);
const rows = (env: any, where = '1=1') => env.DB.raw.prepare(`SELECT * FROM post_log WHERE ${where} ORDER BY id`).all() as any[];

describe('枠の計画(planner)', () => {
  it('同じ入力なら何度計算しても同じ。日本時間の窓の中に入る', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const a = planDay(p.id, 'threads', DAY0, p.platforms.threads!);
    const b = planDay(p.id, 'threads', DAY0, p.platforms.threads!);
    expect(a).toEqual(b);
    expect(a).toHaveLength(1);
    const h = (a[0].atMs + 9 * 3600_000) / 3600_000 % 24;
    expect((h >= 11 && h < 13) || (h >= 19 && h < 22)).toBe(true);
  });
  it('設定で何本にしても、1日の上限(12)を超えない。最短間隔をあける', async () => {
    const pol = { postsPerDay: 99, windows: [{ startHour: 11, endHour: 12 }, { startHour: 12, endHour: 13 }], minIntervalHours: 4 };
    const s = planDay('x', 'threads', DAY0, pol);
    expect(s).toHaveLength(HARD_MAX_POSTS_PER_DAY);
    for (let i = 1; i < s.length; i++) expect(s[i].atMs - s[i - 1].atMs).toBeGreaterThanOrEqual(4 * 3600_000);
  });
  it('日が変わると時刻も変わる(毎日同じ時刻にならない)', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const times = new Set(Array.from({ length: 10 }, (_, i) => planDay(p.id, 'threads', dayN(i), p.platforms.threads!)[0].atMs % 86400_000));
    expect(times.size).toBeGreaterThan(5);
  });
});

describe('承認', () => {
  it('文面を1文字変えると承認は無効になる', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    expect(await isApproved(p.bank[0])).toBe(true);
    expect(await isApproved({ ...p.bank[0], text: p.bank[0].text + '。' })).toBe(false);
    expect(await isApproved({ ...p.bank[0], platforms: ['x'] })).toBe(false);
    expect(await approvalHash(p.bank[0])).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('ドライラン', () => {
  it('枠の時刻より前は何もしない。時刻が来たら「planned」を記録し、外部には一切つながない', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = baseEnv();
    const before = new Date(planDay(p.id, 'threads', DAY0, p.platforms.threads!)[0].atMs - 60_000);
    expect(await runTick(env, { now: before, deps: makeDeps(noNetwork.fetch), products: [p] })).toEqual([]);
    const acts = await runTick(env, { now: slotTime(p, 'threads', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(acts).toHaveLength(1);
    expect(acts[0].action).toBe('planned');
    expect(acts[0].text).toMatch(/^【PR】/);
    expect(acts[0].text).toContain('https://note.com/example/n/n0000');
    expect(noNetwork.calls).toHaveLength(0);
    const r = rows(env);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ mode: 'dry_run', status: 'planned', platform: 'threads' });
  });
  it('同じ枠は何回 tick しても1回だけ', async () => {
    const p = await makeProduct([{ text: GOOD(1) }, { text: GOOD(2) }]);
    const env = baseEnv();
    const t = slotTime(p, 'threads', DAY0);
    for (let i = 0; i < 6; i++) await runTick(env, { now: new Date(t.getTime() + i * 15 * 60_000), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(rows(env, "status='planned'")).toHaveLength(1);
  });
  it('未承認の文面は選ばれない。ドライランのプレビュー設定のときだけ選べる', async () => {
    const p = await makeProduct([{ text: GOOD(1), approve: false }]);
    const env = baseEnv();
    const a = await runTick(env, { now: slotTime(p, 'threads', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(a[0].action).toBe('skipped');
    expect(a[0].detail).toContain('not_approved');
    const env2 = baseEnv({ PREVIEW_UNAPPROVED: 'true' });
    const b = await runTick(env2, { now: slotTime(p, 'threads', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(b[0].action).toBe('planned');
    expect(b[0].detail).toContain('preview_unapproved');
  });
  it('リンクが未設定のとき、ドライランはダミーを使うと明記して記録。リンク付きの文面は、実投稿では出さない', async () => {
    const p = await makeProduct([{ text: GOOD(1) }], { link: null });
    const env = baseEnv();
    const a = await runTick(env, { now: slotTime(p, 'threads', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(a[0].detail).toContain('link_placeholder');
  });
  it('リンターに落ちる文面は、承認済みでも選ばれない', async () => {
    const bad = GOOD(1).replace('カウントダウンを表示します', '必ず買えます');
    const p = await makeProduct([{ text: bad }]);
    const a = await runTick(baseEnv(), { now: slotTime(p, 'threads', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(a[0].action).toBe('skipped');
    expect(a[0].detail).toContain('lint_template');
  });
  it('Xは既定で無効(PLATFORMS=threads)。有効にしてもドライランでは外に出ない', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = baseEnv();
    await runTick(env, { now: slotTime(p, 'threads', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(rows(env, "platform='x'")).toHaveLength(0);
    const env2 = baseEnv({ PLATFORMS: 'threads,x' });
    await runTick(env2, { now: slotTime(p, 'x', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(rows(env2, "platform='x'")).toHaveLength(1);
    expect(noNetwork.calls).toHaveLength(0);
  });
});

describe('選び方: ゆらぎ・クールダウン・切り口', () => {
  it('40日回しても、同じ文面は14日以内に再投稿されず、毎日1本ずつ出る(バンク16本)', async () => {
    const p = await makeProduct(Array.from({ length: 16 }, (_, i) => ({ id: `p${i}`, angle: `a${i % 5}`, text: GOOD(i) })));
    const env = baseEnv();
    const deps = makeDeps(noNetwork.fetch, 7);
    for (let d = 0; d < 40; d++) await runTick(env, { now: slotTime(p, 'threads', dayN(d)), deps, products: [p] });
    const r = rows(env, "status='planned'");
    expect(r).toHaveLength(40);
    const last = new Map<string, number>();
    r.forEach((row, i) => {
      if (last.has(row.bank_id)) expect(i - last.get(row.bank_id)!, row.bank_id).toBeGreaterThanOrEqual(14);
      last.set(row.bank_id, i);
    });
    expect(new Set(r.slice(0, 16).map((x) => x.bank_id)).size).toBe(16); // 最初の16日は、全部が1回ずつ
    const seq = r.map((x) => x.bank_id).join();
    expect(seq).not.toBe(Array.from({ length: 16 }, (_, i) => `p${i}`).join()); // 順番にゆらぎがある
  });
  it('直前と同じ切り口は、他に選べるなら避ける', async () => {
    const p = await makeProduct(Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, angle: i < 4 ? 'A' : 'B', text: GOOD(i) })));
    const env = baseEnv();
    const deps = makeDeps(noNetwork.fetch, 3);
    for (let d = 0; d < 8; d++) await runTick(env, { now: slotTime(p, 'threads', dayN(d)), deps, products: [p] });
    const angles = rows(env, "status='planned'").map((r) => p.bank.find((b) => b.id === r.bank_id)!.angle);
    for (let i = 1; i < angles.length; i++) expect(angles[i]).not.toBe(angles[i - 1]);
  });
  it('バンクが尽きたら、再投稿で埋めずに「見送り」を記録する', async () => {
    const p = await makeProduct([{ text: GOOD(1) }, { text: GOOD(2) }, { text: GOOD(3) }]);
    const env = baseEnv();
    const deps = makeDeps(noNetwork.fetch);
    const acts = [];
    for (let d = 0; d < 6; d++) acts.push((await runTick(env, { now: slotTime(p, 'threads', dayN(d)), deps, products: [p] }))[0]);
    expect(acts.slice(0, 3).map((a) => a.action)).toEqual(['planned', 'planned', 'planned']);
    expect(acts.slice(3).every((a) => a.action === 'skipped' && a.detail!.startsWith('bank_exhausted'))).toBe(true);
    expect(rows(env, "status='planned'")).toHaveLength(3);
  });
  it('3時間以上過ぎた枠は、変な時刻に投稿せず「missed」で見送る', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = baseEnv();
    const late = new Date(planDay(p.id, 'threads', DAY0, p.platforms.threads!)[0].atMs + CATCHUP_MS + 60_000);
    const a = await runTick(env, { now: late, deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(a[0]).toMatchObject({ action: 'skipped', detail: 'missed' });
  });
});

describe('停止スイッチと二重の鍵', () => {
  it('halt:threads が入っていると、何もしない。解除すると動く', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = baseEnv();
    await setSetting(env.DB, 'halt:threads', 'テスト', new Date().toISOString());
    const a = await runTick(env, { now: slotTime(p, 'threads', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(a[0].action).toBe('noop');
    expect(rows(env)).toHaveLength(0);
    env.DB.raw.exec("DELETE FROM settings WHERE key='halt:threads'");
    expect((await runTick(env, { now: slotTime(p, 'threads', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] }))[0].action).toBe('planned');
  });
  it('FORCE_HALT=true と halt:* は全部止める', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const a = await runTick(baseEnv({ FORCE_HALT: 'true' }), { now: slotTime(p, 'threads', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(a[0].action).toBe('noop');
    const env = baseEnv();
    await setSetting(env.DB, 'halt:*', 'x', new Date().toISOString());
    expect((await runTick(env, { now: slotTime(p, 'threads', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] }))[0].action).toBe('noop');
  });
  it('実投稿は DRY_RUN="false" と live_ack の両方がそろったときだけ', async () => {
    const env = baseEnv({ DRY_RUN: 'false' });
    expect(await modeOf(env)).toBe('dry_run');
    const env2 = baseEnv({ DRY_RUN: 'true' });
    await setSetting(env2.DB, 'live_ack', 'yes', new Date().toISOString());
    expect(await modeOf(env2)).toBe('dry_run');
    await setSetting(env.DB, 'live_ack', 'yes', new Date().toISOString());
    expect(await modeOf(env)).toBe('live');
    expect(await modeOf(baseEnv({ DRY_RUN: undefined }))).toBe('dry_run');
  });
});

describe('実投稿(外部APIは偽物)', () => {
  const liveEnv = async (extra = {}) => {
    const env = baseEnv({ DRY_RUN: 'false', THREADS_TOKEN: 'LONGLIVEDTOKEN-secret-0123456789', THREADS_USER_ID: '1234', ...extra });
    await setSetting(env.DB, 'live_ack', 'yes', new Date().toISOString());
    return env;
  };
  const okThreads = () => makeFetch((c) => (c.url.endsWith('/threads_publish') ? { body: { id: 'POST123' } } : { body: { id: 'CONTAINER1' } }));

  it('Threads: コンテナ作成 → 30秒待つ → 公開。投稿IDと文面を記録する', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = await liveEnv();
    const f = okThreads();
    const deps = makeDeps(f.fetch);
    const a = await runTick(env, { now: slotTime(p, 'threads', DAY0), deps, products: [p] });
    expect(a[0].action).toBe('posted');
    expect(f.calls.map((c) => c.url.split('/').slice(-1)[0])).toEqual(['threads', 'threads_publish']);
    expect(f.calls[0].body).toContain('media_type=TEXT');
    expect(f.calls[0].url).not.toContain('LONGLIVED'); // トークンをURLに載せない
    expect(deps.sleeps).toEqual([30_000]);
    expect(rows(env)[0]).toMatchObject({ mode: 'live', status: 'posted', remote_id: 'POST123' });
  });
  it('未承認の文面は、実投稿では(プレビュー設定があっても)絶対に出ない', async () => {
    const p = await makeProduct([{ text: GOOD(1), approve: false }]);
    const env = await liveEnv({ PREVIEW_UNAPPROVED: 'true' });
    const f = okThreads();
    const a = await runTick(env, { now: slotTime(p, 'threads', DAY0), deps: makeDeps(f.fetch), products: [p] });
    expect(a[0].action).toBe('skipped');
    expect(f.calls).toHaveLength(0);
  });
  it('リンク付きの文面は、リンク未設定の実投稿では出さない', async () => {
    const p = await makeProduct([{ text: GOOD(1) }], { link: null });
    const f = okThreads();
    const a = await runTick(await liveEnv(), { now: slotTime(p, 'threads', DAY0), deps: makeDeps(f.fetch), products: [p] });
    expect(a[0].action).toBe('skipped');
    expect(a[0].detail).toContain('link_unset');
    expect(f.calls).toHaveLength(0);
  });
  it('失敗したら再試行せずに停止して記録する。トークンはログに出ない', async () => {
    const p = await makeProduct([{ text: GOOD(1) }, { text: GOOD(2) }]);
    const env = await liveEnv();
    const f = makeFetch(() => ({ status: 400, body: { error: { message: 'Invalid token LONGLIVEDTOKEN-secret-0123456789', code: 190 } } }));
    const deps = makeDeps(f.fetch);
    const a = await runTick(env, { now: slotTime(p, 'threads', DAY0), deps, products: [p] });
    expect(a[0].action).toBe('failed');
    expect(f.calls).toHaveLength(1); // 再試行なし
    const all = JSON.stringify([rows(env), env.DB.raw.prepare('SELECT * FROM event_log').all(), env.DB.raw.prepare('SELECT * FROM settings WHERE key LIKE ?').all('halt:%')]);
    expect(all).not.toContain('LONGLIVEDTOKEN-secret-0123456789');
    expect(env.DB.raw.prepare("SELECT value FROM settings WHERE key='halt:threads'").get()).toBeTruthy();
    // 次の日も、停止が解除されるまで何もしない
    const b = await runTick(env, { now: slotTime(p, 'threads', dayN(1)), deps, products: [p] });
    expect(b[0].action).toBe('noop');
    expect(f.calls).toHaveLength(1);
  });
  it('同時に2回起動しても、1つの枠で二重投稿しない', async () => {
    const p = await makeProduct([{ text: GOOD(1) }, { text: GOOD(2) }]);
    const env = await liveEnv();
    const f = okThreads();
    const t = slotTime(p, 'threads', DAY0);
    await Promise.all([runTick(env, { now: t, deps: makeDeps(f.fetch), products: [p] }), runTick(env, { now: t, deps: makeDeps(f.fetch), products: [p] })]);
    expect(f.calls.filter((c) => c.url.endsWith('/threads_publish'))).toHaveLength(1);
    expect(rows(env, "status='posted'")).toHaveLength(1);
  });
  it('X は既定で DRYRUN_PLATFORMS に入っている: 全体が実投稿でも、手動投稿用の文面を記録するだけで外に出ない', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env = await liveEnv({ PLATFORMS: 'threads,x', X_CONSUMER_KEY: 'a'.repeat(10), X_CONSUMER_SECRET: 'b'.repeat(10), X_ACCESS_TOKEN: 'c'.repeat(10), X_ACCESS_SECRET: 'd'.repeat(10) });
    delete (env as any).DRYRUN_PLATFORMS; // 未設定でも既定は x
    const f = okThreads();
    const a = await runTick(env, { now: slotTime(p, 'x', DAY0), deps: makeDeps(f.fetch), products: [p] });
    const x = a.find((v) => v.platform === 'x');
    expect(x?.action).toBe('planned');
    expect(f.calls.some((c) => c.url.includes('api.x.com'))).toBe(false);
    expect(rows(env, "platform='x'")[0]).toMatchObject({ mode: 'dry_run', status: 'planned' });
  });
  it('X: 認証情報がなければ、停止して記録する。あれば OAuth 署名つきで1回だけ投稿', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    const env1 = await liveEnv({ PLATFORMS: 'x', DRYRUN_PLATFORMS: '' });
    const a = await runTick(env1, { now: slotTime(p, 'x', DAY0), deps: makeDeps(noNetwork.fetch), products: [p] });
    expect(a[0]).toMatchObject({ action: 'failed', detail: 'x_credentials_missing' });

    const env2 = await liveEnv({ PLATFORMS: 'x', DRYRUN_PLATFORMS: '', X_CONSUMER_KEY: 'CKEY-aaaaaaaa', X_CONSUMER_SECRET: 'CSEC-bbbbbbbb', X_ACCESS_TOKEN: 'ATOK-cccccccc', X_ACCESS_SECRET: 'ASEC-dddddddd' });
    let auth = '';
    const f = makeFetch((c) => ({ status: 201, body: { data: { id: 'TWEET9', text: 'x' } } }));
    const wrapped = (async (u: any, init: any) => { auth = init.headers.authorization; return f.fetch(u, init); }) as typeof fetch;
    const b = await runTick(env2, { now: slotTime(p, 'x', DAY0), deps: makeDeps(wrapped), products: [p] });
    expect(b[0].action).toBe('posted');
    expect(f.calls[0].url).toBe('https://api.x.com/2/tweets');
    expect(JSON.parse(f.calls[0].body).text).toMatch(/^【PR】/);
    expect(auth).toMatch(/^OAuth /);
    expect(auth).toContain('oauth_signature=');
    expect(auth).not.toContain('CSEC-bbbbbbbb'); // 秘密鍵そのものは送らない
    expect(auth).not.toContain('ASEC-dddddddd');
  });
});

describe('本番の設定(Threads: 日中に2時間おき)', () => {
  const real = PRODUCTS[0];
  it('Threads は日本時間の8〜21時台に、1日7回。間隔は1.5時間以上。Xは1日1回のまま', () => {
    for (let d = 0; d < 30; d++) {
      const s = planDay(real.id, 'threads', dayN(d), real.platforms.threads!);
      expect(s).toHaveLength(7);
      for (const x of s) { const h = ((x.atMs + 9 * 3600_000) / 3600_000) % 24; expect(h).toBeGreaterThanOrEqual(8); expect(h).toBeLessThan(22.5); }
      for (let i = 1; i < s.length; i++) expect(s[i].atMs - s[i - 1].atMs).toBeGreaterThanOrEqual(1.5 * 3600_000);
      expect(planDay(real.id, 'x', dayN(d), real.platforms.x!)).toHaveLength(1);
    }
  });
  it('15分ごとの Cron で10日回すと、毎日7回ずつ記録され、同じ文面は2日以内に出ず、見送りも出ない(ドライラン)', async () => {
    const env = baseEnv({ PREVIEW_UNAPPROVED: 'true' });
    const deps = makeDeps(noNetwork.fetch, 11);
    const start = jstMidnightUtcMs(DAY0);
    for (let q = 0; q < 10 * 96; q++) await runTick(env, { now: new Date(start + q * 15 * 60_000), deps, products: [real] });
    const r = rows(env, "platform='threads'");
    expect(r.filter((x) => x.status === 'planned')).toHaveLength(70);
    expect(r.filter((x) => x.status === 'skipped')).toHaveLength(0);
    const lastAt = new Map<string, number>();
    for (const x of r) {
      const t = Date.parse(x.created_at);
      if (lastAt.has(x.bank_id)) expect(t - lastAt.get(x.bank_id)!, x.bank_id).toBeGreaterThanOrEqual(2 * 86400_000);
      lastAt.set(x.bank_id, t);
    }
    const gaps = r.slice(1).map((x, i) => Date.parse(x.created_at) - Date.parse(r[i].created_at));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(1.5 * 3600_000);
    expect(noNetwork.calls).toHaveLength(0);
  }, 60000);
});

describe('配信できる日(availability)と、季節の文面', () => {
  const D = (d: string) => new Date(jstMidnightUtcMs(d) + 3600_000);
  const run = async (p: Awaited<ReturnType<typeof makeProduct>>, dates: string[]) => {
    const env = baseEnv();
    const out: string[] = [];
    for (const d of dates) {
      const acts = await runTick(env, { now: slotTime(p, 'threads', d), deps: makeDeps(noNetwork.fetch, 5), products: [p] });
      out.push(acts[0].action === 'planned' ? rows(env, `slot_key LIKE '${d}%' AND status='planned'`)[0].bank_id : 'skip');
    }
    return out;
  };
  it('季節の文面(until あり)は、期間内なら通年の文面より先に出て、期限の翌日からは出ない。from の前は出ない', async () => {
    const p = await makeProduct([
      { id: 'xmas1', text: GOOD(1), availability: { threads: { until: '2026-12-06' } } },
      { id: 'xmas2', text: GOOD(2), availability: { threads: { until: '2026-12-06' } } },
      { id: 'all1', text: GOOD(3) },
      { id: 'all2', text: GOOD(4) },
      { id: 'later', text: GOOD(5), availability: { threads: { from: '2026-12-07' } } },
    ]);
    const seq = await run(p, ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09']);
    expect(seq.slice(0, 2).sort()).toEqual(['xmas1', 'xmas2']);     // 期間内は、季節の文面が先
    expect(seq.slice(2)).not.toContain('xmas1');                      // 期限の翌日から出ない
    expect(seq.slice(2)).not.toContain('xmas2');
    expect(seq.slice(0, 3)).not.toContain('later');                   // from の前は出ない
    expect(seq[2]).toMatch(/^all/);                                    // 季節の文面が尽きたら、通年の文面
    expect(seq.slice(3)).toContain('later');                           // from の日から、補充で使える
  });
  it('別のプラットフォームの availability は影響しない', async () => {
    const p = await makeProduct([{ id: 'a', text: GOOD(1), availability: { x: { until: '2026-12-01' } } }]);
    expect(await run(p, ['2026-12-04'])).toEqual(['a']);
  });
});

describe('Threads のトピックタグ(topic_tag)', () => {
  const liveEnv = async () => {
    const env = baseEnv({ DRY_RUN: 'false', THREADS_TOKEN: 'LONGLIVEDTOKEN-secret-0123456789', THREADS_USER_ID: '1234' });
    await setSetting(env.DB, 'live_ack', 'yes', new Date().toISOString());
    return env;
  };
  const withTag = async (tag?: string) => { const p = await makeProduct([{ text: GOOD(1) }]); if (tag !== undefined) p.platforms.threads!.topicTag = tag; return p; };
  const last = (c: { url: string }[]) => c.map((x) => x.url.split('/').slice(-1)[0]);

  it('設定があれば、コンテナ作成に topic_tag を付ける(日本語もそのまま)。1回で公開できる', async () => {
    const p = await withTag('メロジョイ');
    const f = makeFetch((c) => (c.url.endsWith('/threads_publish') ? { body: { id: 'POST1' } } : { body: { id: 'C1' } }));
    const a = await runTick(await liveEnv(), { now: slotTime(p, 'threads', DAY0), deps: makeDeps(f.fetch), products: [p] });
    expect(a[0].action).toBe('posted');
    expect(last(f.calls)).toEqual(['threads', 'threads_publish']);
    expect(new URLSearchParams(f.calls[0].body).get('topic_tag')).toBe('メロジョイ');
    expect(new URLSearchParams(f.calls[1].body).get('topic_tag')).toBeNull();
  });
  it('文面ごとの topicTag が、プラットフォームの設定より優先される', async () => {
    const p = await makeProduct([{ text: GOOD(1) }]);
    p.platforms.threads!.topicTag = 'メロジョイ';
    p.bank[0].topicTag = 'クリスマスプレゼント';
    const f = makeFetch((c) => (c.url.endsWith('/threads_publish') ? { body: { id: 'P' } } : { body: { id: 'C' } }));
    const a = await runTick(await liveEnv(), { now: slotTime(p, 'threads', DAY0), deps: makeDeps(f.fetch), products: [p] });
    expect(a[0].action).toBe('posted');
    expect(new URLSearchParams(f.calls[0].body).get('topic_tag')).toBe('クリスマスプレゼント');
  });
  it('設定がなければ、topic_tag を付けない。使えないタグ(ピリオド・&・51文字)も付けない', async () => {
    for (const tag of [undefined, 'a.b', 'a&b', 'あ'.repeat(51)]) {
      const p = await withTag(tag);
      const f = makeFetch((c) => (c.url.endsWith('/threads_publish') ? { body: { id: 'P' } } : { body: { id: 'C' } }));
      const a = await runTick(await liveEnv(), { now: slotTime(p, 'threads', DAY0), deps: makeDeps(f.fetch), products: [p] });
      expect(a[0].action).toBe('posted');
      expect(f.calls[0].body).not.toContain('topic_tag');
    }
  });
  it('タグが原因でコンテナの作成が断られたら、タグなしでつくり直して投稿する。記録を残し、停止しない。公開は1回だけ', async () => {
    const p = await withTag('メロジョイ');
    const env = await liveEnv();
    const f = makeFetch((c) => {
      if (c.url.endsWith('/threads_publish')) return { body: { id: 'POST1' } };
      if (c.body.includes('topic_tag')) return { status: 400, body: { error: { message: 'Invalid topic_tag', code: 100 } } };
      return { body: { id: 'C1' } };
    });
    const a = await runTick(env, { now: slotTime(p, 'threads', DAY0), deps: makeDeps(f.fetch), products: [p] });
    expect(a[0].action).toBe('posted');
    expect(last(f.calls)).toEqual(['threads', 'threads', 'threads_publish']);
    expect(f.calls[1].body).not.toContain('topic_tag');
    expect(f.calls.filter((x) => x.url.endsWith('/threads_publish'))).toHaveLength(1);
    const row = (env as any).DB.raw.prepare("SELECT status, detail FROM post_log WHERE platform='threads' AND status='posted'").get();
    expect(row.detail).toContain('topic_tag_rejected');
    const ev = (env as any).DB.raw.prepare("SELECT kind FROM event_log WHERE kind='topic_tag_rejected'").all();
    expect(ev).toHaveLength(1);
  });
  it('タグなしでも断られる(トークン切れなど)なら、これまでどおり失敗して停止する。ネットワーク失敗では、つくり直さない', async () => {
    const p = await withTag('メロジョイ');
    const env = await liveEnv();
    const f = makeFetch(() => ({ status: 400, body: { error: { message: 'bad', code: 190 } } }));
    const a = await runTick(env, { now: slotTime(p, 'threads', DAY0), deps: makeDeps(f.fetch), products: [p] });
    expect(a[0].action).toBe('failed');
    expect(f.calls.filter((x) => x.url.endsWith('/threads_publish'))).toHaveLength(0);
    const p2 = await withTag('メロジョイ');
    const f2 = makeFetch(() => { throw new Error('boom'); });
    const a2 = await runTick(await liveEnv(), { now: slotTime(p2, 'threads', DAY0), deps: makeDeps(f2.fetch), products: [p2] });
    expect(a2[0].action).toBe('failed');
    expect(f2.calls).toHaveLength(1);
  });
});
