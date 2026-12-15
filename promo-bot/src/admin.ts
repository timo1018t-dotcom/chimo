// 管理用の HTTP。すべて Authorization: Bearer <ADMIN_KEY> が必須。ADMIN_KEY が未登録なら 503(安全側)。
//   GET  /status          状態(モード・停止・トークンの期限・最近のログ・今日の枠)。秘密の値は出さない
//   GET  /bank            バンクの全文面(承認・リンターの結果つき)
//   POST /halt            {"platform":"threads|x|*","reason":"..."} 即停止
//   POST /resume          {"platform":"threads|x|*"} 停止の解除
//   POST /live            {"confirm":"I_APPROVE_LIVE_POSTING"} 実投稿の許可(所有者が「実投稿してよい」と言ったあとだけ)
//   POST /live/off        実投稿の許可を取り消す(ドライランに戻る)
//   POST /run[?at=ISO8601] Cron と同じ処理を、今すぐ1回(枠の時刻が来ていなければ何も起きない)。at はドライラン限定
import type { Deps, Env, Platform } from './types.ts';
import { defaultDeps, enabledPlatforms, haltReason, haltPlatform, hasDirectXCreds, LIVE_CONFIRM_PHRASE, modeOf, runTick, xBackend } from './engine.ts';
import { PRODUCTS } from './products.ts';
import { checkCandidate, isApproved } from './bank.ts';
import { engageHalt, isEngageApproved } from './engage.ts';
import { lintPost } from './lint.ts';
import { deleteSetting, getSetting, logEvent, setSetting } from './store.ts';
import { planDay } from './planner.ts';
import { jstDateString, sha256Hex } from './text.ts';
import { probeMetrics, whoami } from './metrics.ts';
import { xwatchStatus } from './xwatch.ts';

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o, null, 2), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

async function authorized(req: Request, env: Env): Promise<boolean> {
  if (!env.ADMIN_KEY) return false;
  const h = req.headers.get('authorization') ?? '';
  const given = h.startsWith('Bearer ') ? h.slice(7) : '';
  const [a, b] = await Promise.all([sha256Hex(given), sha256Hex(env.ADMIN_KEY)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function handleRequest(req: Request, env: Env, deps: Deps = defaultDeps(), now: Date = new Date()): Promise<Response> {
  const url = new URL(req.url);
  if (!env.ADMIN_KEY) return json({ error: 'admin_disabled: ADMIN_KEY が未登録です' }, 503);
  if (!(await authorized(req, env))) return json({ error: 'unauthorized' }, 401);
  const nowIso = now.toISOString();
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const body = async () => { try { return (await req.json()) as Record<string, unknown>; } catch { return {}; } };
  const platformOf = (v: unknown): Platform | '*' | null => (v === 'threads' || v === 'x' || v === '*' ? v : null);

  if (req.method === 'GET' && path === '/status') {
    const db = env.DB;
    const mode = await modeOf(env);
    const dateStr = jstDateString(now);
    const recent = await db.prepare('SELECT created_at, product_id, platform, bank_id, slot_key, mode, status, remote_id, detail FROM post_log ORDER BY id DESC LIMIT 15').all();
    const events = await db.prepare('SELECT created_at, level, kind, detail FROM event_log ORDER BY id DESC LIMIT 10').all();
    const stale = await db.prepare("SELECT slot_key, platform, created_at FROM post_log WHERE status = 'posting' AND created_at < ?").bind(new Date(now.getTime() - 10 * 60_000).toISOString()).all();
    const halts: Record<string, string | null> = { '*': await getSetting(db, 'halt:*'), threads: await getSetting(db, 'halt:threads'), x: await getSetting(db, 'halt:x') };
    const today = PRODUCTS.flatMap((p) => enabledPlatforms(env).flatMap((pl) => {
      const pol = p.platforms[pl];
      return pol ? planDay(p.id, pl, dateStr, pol).map((s) => ({ product: p.id, platform: pl, slot: s.key, at: new Date(s.atMs).toISOString() })) : [];
    }));
    return json({
      mode, dry_run_var: env.DRY_RUN ?? '(unset=dry-run)', live_ack: (await getSetting(db, 'live_ack')) === 'yes',
      force_halt: env.FORCE_HALT === 'true', halts, platforms: enabledPlatforms(env),
      threads_token: { present: !!(await getSetting(db, 'threads_token')), expires_at: await getSetting(db, 'threads_token_expires_at'), refreshed_at: await getSetting(db, 'threads_token_refreshed_at') },
      x_credentials_present: !!(env.X_CONSUMER_KEY && env.X_CONSUMER_SECRET && env.X_ACCESS_TOKEN && env.X_ACCESS_SECRET),
      x_backend: xBackend(env),
      buffer_credentials_present: !!(env.BUFFER_API_TOKEN && env.BUFFER_CHANNEL_ID),
      x_backend_conflict: xBackend(env) === 'buffer' && hasDirectXCreds(env),
      stuck_posting_rows: stale.results, today_slots_jst: today, recent_posts: recent.results, recent_events: events.results,
    });
  }

  if (req.method === 'GET' && path === '/bank') {
    const out = [];
    for (const p of PRODUCTS) for (const post of p.bank) {
      const per: Record<string, unknown> = {};
      for (const pl of post.platforms) {
        const c = await checkCandidate(post, pl, p, { allowUnapproved: true, allowPlaceholderLink: true });
        per[pl] = c.ok ? 'lint_ok' : { reason: c.reason, issues: c.lint?.issues };
      }
      out.push({ product: p.id, id: post.id, angle: post.angle, approved: await isApproved(post), availability: post.availability ?? null, disabled: post.disabled ?? null, platforms: per });
    }
    return json(out);
  }

  // 引用・返信(engage)の状態と、停止・再開。通常の投稿とは別に止められる。
  if (req.method === 'GET' && path === '/engage') {
    const out: unknown[] = [];
    for (const p of PRODUCTS) {
      const cfg = p.engage;
      const texts = cfg ? await Promise.all([...cfg.library.tips, ...cfg.library.acks].map(async (t) => ({ id: t.id, approved: await isEngageApproved(t) }))) : [];
      const recent = await env.DB.prepare('SELECT created_at, mode, kind, target_id, target_author, text_id, status, detail FROM engage_log WHERE product_id = ? ORDER BY id DESC LIMIT 15').bind(p.id).all();
      out.push({ product: p.id, enabled: !!cfg?.enabled, live_switch: env.ENGAGE_LIVE === 'true', halted: await engageHalt(env), last_run: { quote_reply: await getSetting(env.DB, 'engage_last:quote_reply'), quote: await getSetting(env.DB, 'engage_last:quote'), reply: await getSetting(env.DB, 'engage_last:reply') }, quote_reply_halt: await getSetting(env.DB, 'halt:engage_qreply'), quote_halt: await getSetting(env.DB, 'halt:engage_quote'), reply_halt: await getSetting(env.DB, 'halt:engage_reply'), config: cfg ? { queries: cfg.queries, maxPerDay: cfg.maxPerDay, minIntervalHours: cfg.minIntervalHours, windows: cfg.windows } : null, texts, recent: recent.results });
    }
    return json(out);
  }
  if (req.method === 'POST' && path === '/engage/halt') { await setSetting(env.DB, 'halt:engage', `${nowIso} 手動停止`, nowIso); await logEvent(env.DB, 'warn', 'engage_halted', '手動停止', nowIso); return json({ ok: true, halted: 'engage' }); }
  if (req.method === 'POST' && path === '/engage/resume') { for (const k of ['halt:engage', 'halt:engage_quote', 'halt:engage_reply', 'halt:engage_qreply', 'engage_quote_retry_at', 'engage_reply_retry_at', 'engage_qreply_retry_at']) await deleteSetting(env.DB, k); await logEvent(env.DB, 'info', 'resumed', 'engage', nowIso); return json({ ok: true, resumed: 'engage' }); }
  // 読み取り専用: 現行の Threads トークンが、期待するアカウント(mewmewcaat)のものかだけを確かめる(公式 /me?fields=id,username)。トークン・ID・ユーザー名そのものは返さない。
  if (req.method === 'GET' && path === '/whoami') return json(await whoami(env, deps));
  // 読み取り専用の実API確認: 直近の送信済み(投稿済み)の各1件について、成果の数字が取れるかだけを調べる。投稿・保存・設定の変更はしない。トークンは返さない。
  if (req.method === 'GET' && path === '/probe') return json(await probeMetrics(env, deps));
  // X 監視(@mimi_mello_)の状態と、停止・再開。
  if (req.method === 'GET' && path === '/xwatch') return json(await xwatchStatus(env));
  if (req.method === 'POST' && path === '/xwatch/halt') { await setSetting(env.DB, 'halt:xwatch', `${nowIso} 手動停止`, nowIso); return json({ ok: true, halted: 'xwatch' }); }
  if (req.method === 'POST' && path === '/xwatch/resume') { await deleteSetting(env.DB, 'halt:xwatch'); await deleteSetting(env.DB, 'xwatch_pause_until'); await logEvent(env.DB, 'info', 'resumed', 'xwatch', nowIso); return json({ ok: true, resumed: 'xwatch' }); }
  // 成果の集計と、週次の訴求配分。測れないものは「欠測」。売上の推測はしない。
  if (req.method === 'GET' && path === '/metrics') {
    const summary = await getSetting(env.DB, 'metrics_summary');
    const counts = await env.DB.prepare('SELECT platform, source, COUNT(*) AS posts, SUM(views IS NOT NULL) AS with_views FROM post_metrics GROUP BY platform, source').all();
    return json({ weights_week: await getSetting(env.DB, 'weights_week'), weights: { threads: await getSetting(env.DB, 'angle_weights:threads'), x: await getSetting(env.DB, 'angle_weights:x') }, last_review: summary ? JSON.parse(summary) : null, stored: counts.results });
  }
  if (req.method === 'POST' && path === '/halt') {
    const b = await body();
    const pl = platformOf(b.platform ?? '*');
    if (!pl) return json({ error: 'platform は threads / x / * のどれか' }, 400);
    await haltPlatform(env, pl, String(b.reason ?? '手動停止'), nowIso);
    return json({ ok: true, halted: pl });
  }
  if (req.method === 'POST' && path === '/resume') {
    const b = await body();
    const pl = platformOf(b.platform ?? '*');
    if (!pl) return json({ error: 'platform は threads / x / * のどれか' }, 400);
    await deleteSetting(env.DB, `halt:${pl}`);
    await logEvent(env.DB, 'info', 'resumed', pl, nowIso);
    return json({ ok: true, resumed: pl, still_halted: await haltReason(env, pl === '*' ? 'threads' : pl) });
  }
  if (req.method === 'POST' && path === '/live') {
    const b = await body();
    if (b.confirm !== LIVE_CONFIRM_PHRASE) return json({ error: `confirm に "${LIVE_CONFIRM_PHRASE}" が必要です(所有者の「実投稿してよい」を受けたあとだけ)` }, 400);
    await setSetting(env.DB, 'live_ack', 'yes', nowIso);
    await logEvent(env.DB, 'warn', 'live_ack_on', '実投稿の許可が入った', nowIso);
    return json({ ok: true, note: env.DRY_RUN === 'false' ? '実投稿モード' : 'DRY_RUN が "false" ではないため、まだドライランのまま', mode: await modeOf(env) });
  }
  if (req.method === 'POST' && path === '/live/off') {
    await deleteSetting(env.DB, 'live_ack');
    await logEvent(env.DB, 'warn', 'live_ack_off', '実投稿の許可を取り消した', nowIso);
    return json({ ok: true, mode: await modeOf(env) });
  }
  if (req.method === 'POST' && path === '/run') {
    // ?at=ISO8601 はドライランのときだけ有効(時刻を進めた動作確認用)。実投稿モードでは無視する。
    const mode = await modeOf(env);
    const at = url.searchParams.get('at');
    const when = mode === 'dry_run' && at && !Number.isNaN(Date.parse(at)) ? new Date(at) : now;
    return json({ mode, now: when.toISOString(), actions: await runTick(env, { now: when, deps }) });
  }
  return json({ error: 'not_found' }, 404);
}
