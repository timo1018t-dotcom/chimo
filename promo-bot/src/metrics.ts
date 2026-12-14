// 成果の集計と、週次の「訴求配分」の見直し。
// 決まり:
//  - 測れるものだけを測る(Threads の投稿ごとの insights / Buffer の投稿ごとの metrics)。権限や形式の都合で測れないときは「欠測」とし、配分は均等のまま。
//  - 少ないデータ(切り口ごとに測れた投稿が MIN_POSTS_PER_ANGLE 本未満、または全体で MIN_TOTAL_POSTS 本未満)では、均等。
//  - 売上・購入数の推測はしない(測れない。note の売上や、クリックの先の行動は、この BOT からは見えない)。
//  - 配分(weight)は、切り口ごとの「反応率」(反応 ÷ 表示)を、全体の平均と比べ、半分だけ反映する(0.5〜1.5倍)。
import type { Deps, Env, Platform, ProductConfig } from './types.ts';
import { THREADS_BASE } from './adapters/threads.ts';
import { listBufferPosts } from './reconcile.ts';
import { getSetting, logEvent, setSetting, deleteSetting } from './store.ts';
import { jstDateString, JST_OFFSET_MS } from './text.ts';

export const MIN_POSTS_PER_ANGLE = 3;
export const MIN_TOTAL_POSTS = 15;
export const METRICS_WINDOW_DAYS = 28;
export const SETTLE_HOURS = 3;
const MAX_THREADS_FETCH = 25; // 無料枠の「1回の実行で外に出す回数」の上限(50)に収める

export async function angleWeights(db: Env['DB'], platform: Platform): Promise<Record<string, number> | undefined> {
  const v = await getSetting(db, `angle_weights:${platform}`);
  if (!v) return undefined;
  try { const o = JSON.parse(v) as Record<string, number>; return o && typeof o === 'object' ? o : undefined; } catch { return undefined; }
}

/** 日本時間の、その週の月曜日の日付(週の区切り)。 */
export function weekKey(now: Date): string {
  const jst = new Date(now.getTime() + JST_OFFSET_MS);
  const dow = (jst.getUTCDay() + 6) % 7; // 月曜=0
  return jstDateString(new Date(now.getTime() - dow * 86400_000));
}

export interface MetricRow { angle: string; views: number | null; likes: number | null; replies: number | null; reposts: number | null; quotes: number | null; clicks: number | null }

/** 反応率(反応 ÷ 表示)。表示が測れていない投稿は、含めない。 */
export function engagementRate(r: MetricRow): number | null {
  if (r.views === null || r.views <= 0) return null;
  const e = (r.likes ?? 0) + (r.replies ?? 0) + (r.reposts ?? 0) + (r.quotes ?? 0) + (r.clicks ?? 0);
  return e / r.views;
}

/** 切り口ごとの重み。データが足りなければ undefined(= 均等)。 */
export function computeWeights(rows: MetricRow[]): { weights?: Record<string, number>; reason: string; perAngle: Record<string, { n: number; rate: number }> } {
  const by: Record<string, number[]> = {};
  for (const r of rows) { const x = engagementRate(r); if (x !== null) (by[r.angle] ??= []).push(x); }
  const perAngle: Record<string, { n: number; rate: number }> = {};
  let total = 0, sumRate = 0;
  for (const [a, xs] of Object.entries(by)) { total += xs.length; const m = xs.reduce((s, x) => s + x, 0) / xs.length; perAngle[a] = { n: xs.length, rate: m }; sumRate += xs.reduce((s, x) => s + x, 0); }
  if (total < MIN_TOTAL_POSTS) return { reason: `insufficient_total: 測れた投稿が${total}本(必要${MIN_TOTAL_POSTS}本)。均等`, perAngle };
  const eligible = Object.entries(perAngle).filter(([, v]) => v.n >= MIN_POSTS_PER_ANGLE);
  if (eligible.length < 2) return { reason: `insufficient_angles: 切り口ごとに${MIN_POSTS_PER_ANGLE}本以上測れたものが${eligible.length}個。均等`, perAngle };
  const mean = sumRate / total;
  if (!(mean > 0)) return { reason: 'zero_engagement: 反応がほぼ測れない。均等', perAngle };
  const weights: Record<string, number> = {};
  for (const [a, v] of eligible) weights[a] = Math.round(Math.min(1.5, Math.max(0.5, 1 + 0.5 * (v.rate / mean - 1))) * 100) / 100;
  return { weights, reason: 'ok', perAngle };
}

async function collectThreads(env: Env, product: ProductConfig, token: string, now: Date, deps: Deps): Promise<{ saved: number; unavailable?: string }> {
  const since = new Date(now.getTime() - METRICS_WINDOW_DAYS * 86400_000).toISOString();
  const settled = new Date(now.getTime() - SETTLE_HOURS * 3600_000).toISOString(); // 出したばかりの投稿は、まだ数字が育っていない
  const rows = (await env.DB.prepare("SELECT remote_id, bank_id FROM post_log WHERE platform = 'threads' AND mode = 'live' AND status = 'posted' AND remote_id IS NOT NULL AND created_at >= ? AND created_at <= ? ORDER BY id DESC LIMIT ?").bind(since, settled, MAX_THREADS_FETCH).all<{ remote_id: string; bank_id: string }>()).results ?? [];
  let saved = 0;
  for (const r of rows) {
    const post = product.bank.find((b) => b.id === r.bank_id);
    if (!post) continue;
    let body: any;
    try {
      const res = await deps.fetch(`${THREADS_BASE}/${r.remote_id}/insights?metric=views,likes,replies,reposts,quotes&access_token=${encodeURIComponent(token)}`, { method: 'GET', signal: AbortSignal.timeout(10_000) });
      body = await res.json().catch(() => null);
      if (!res.ok || body?.error) return { saved, unavailable: `threads_insights_http_${res.status}: ${String(body?.error?.message ?? 'unknown').slice(0, 160)}` };
    } catch (e) { return { saved, unavailable: `threads_insights_network: ${String((e as Error)?.message ?? e).slice(0, 100)}` }; }
    const m: Record<string, number> = {};
    for (const d of body?.data ?? []) { const v = d?.values?.[0]?.value ?? d?.total_value?.value; if (typeof v === 'number') m[String(d.name)] = v; }
    await env.DB.prepare("INSERT INTO post_metrics (fetched_at, platform, remote_id, bank_id, angle, views, likes, replies, reposts, quotes, clicks, source) VALUES (?, 'threads', ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'threads_insights') ON CONFLICT (platform, remote_id, source) DO UPDATE SET fetched_at = excluded.fetched_at, views = excluded.views, likes = excluded.likes, replies = excluded.replies, reposts = excluded.reposts, quotes = excluded.quotes")
      .bind(now.toISOString(), r.remote_id, r.bank_id, post.angle, m.views ?? null, m.likes ?? null, m.replies ?? null, m.reposts ?? null, m.quotes ?? null).run();
    saved++;
  }
  return { saved };
}

async function collectBuffer(env: Env, product: ProductConfig, now: Date, deps: Deps): Promise<{ saved: number; unavailable?: string }> {
  if (env.X_BACKEND !== 'buffer' || !env.BUFFER_API_TOKEN || !env.BUFFER_CHANNEL_ID) return { saved: 0, unavailable: 'buffer_not_configured' };
  const since = new Date(now.getTime() - METRICS_WINDOW_DAYS * 86400_000).toISOString();
  const settled = new Date(now.getTime() - SETTLE_HOURS * 3600_000).toISOString(); // 出したばかりの投稿は、まだ数字が育っていない
  const rows = (await env.DB.prepare("SELECT remote_id, bank_id, text FROM post_log WHERE platform = 'x' AND mode = 'live' AND status = 'posted' AND remote_id IS NOT NULL AND text IS NOT NULL AND created_at >= ? AND created_at <= ?").bind(since, settled).all<{ remote_id: string; bank_id: string; text: string }>()).results ?? [];
  if (!rows.length) return { saved: 0 };
  let nodes;
  try { nodes = await listBufferPosts(deps, env.BUFFER_API_TOKEN, env.BUFFER_CHANNEL_ID, { withMetrics: true, first: 50 }); } catch (e) { return { saved: 0, unavailable: `buffer_metrics: ${String((e as Error)?.message ?? e).slice(0, 160)}` }; }
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  let saved = 0;
  for (const r of rows) {
    const post = product.bank.find((b) => b.id === r.bank_id);
    const n = nodes.find((x) => norm(x.text ?? '') === norm(r.text));
    if (!post || !n || !Array.isArray(n.metrics) || !n.metrics.length) continue;
    const m: Record<string, number> = {};
    for (const x of n.metrics) { const k = `${x.type ?? ''} ${x.name ?? ''}`.toLowerCase(); const v = typeof x.value === 'number' ? x.value : null; if (v === null) continue;
      if (/impression|view/.test(k)) m.views = Math.max(m.views ?? 0, v); else if (/reaction|like/.test(k)) m.likes = v; else if (/comment|repl/.test(k)) m.replies = v; else if (/repost|retweet/.test(k)) m.reposts = v; else if (/quote/.test(k)) m.quotes = v; else if (/click/.test(k)) m.clicks = v; }
    await env.DB.prepare("INSERT INTO post_metrics (fetched_at, platform, remote_id, bank_id, angle, views, likes, replies, reposts, quotes, clicks, source) VALUES (?, 'x', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'buffer_metrics') ON CONFLICT (platform, remote_id, source) DO UPDATE SET fetched_at = excluded.fetched_at, views = excluded.views, likes = excluded.likes, replies = excluded.replies, reposts = excluded.reposts, quotes = excluded.quotes, clicks = excluded.clicks")
      .bind(now.toISOString(), r.remote_id, r.bank_id, post.angle, m.views ?? null, m.likes ?? null, m.replies ?? null, m.reposts ?? null, m.quotes ?? null, m.clicks ?? null).run();
    saved++;
  }
  return { saved };
}

/** 週に1回(月曜以降の最初の実行)。成果を集め、媒体ごとに配分を見直す。実投稿モードのときだけ。 */
export async function weeklyReview(env: Env, now: Date, deps: Deps, products: ProductConfig[], threadsToken: string | undefined): Promise<boolean> {
  const key = weekKey(now);
  if ((await getSetting(env.DB, 'weights_week')) === key) return false;
  const nowIso = now.toISOString();
  await setSetting(env.DB, 'weights_week', key, nowIso); // 先に印をつける(失敗しても、同じ週に何度も外に出ない)
  const summary: Record<string, unknown> = { week: key };
  for (const product of products) {
    for (const platform of ['threads', 'x'] as const) {
      if (!product.platforms[platform]) continue;
      const res = platform === 'threads'
        ? (threadsToken ? await collectThreads(env, product, threadsToken, now, deps) : { saved: 0, unavailable: 'threads_token_missing' })
        : await collectBuffer(env, product, now, deps);
      const since = new Date(now.getTime() - METRICS_WINDOW_DAYS * 86400_000).toISOString();
      const rows = (await env.DB.prepare('SELECT angle, views, likes, replies, reposts, quotes, clicks FROM post_metrics WHERE platform = ? AND fetched_at >= ?').bind(platform, since).all<MetricRow>()).results ?? [];
      const w = computeWeights(rows);
      if (w.weights) await setSetting(env.DB, `angle_weights:${platform}`, JSON.stringify(w.weights), nowIso); else await deleteSetting(env.DB, `angle_weights:${platform}`);
      summary[platform] = { collected: res.saved, unavailable: res.unavailable ?? null, weights: w.weights ?? 'equal', reason: w.reason, perAngle: w.perAngle };
    }
  }
  await setSetting(env.DB, 'metrics_summary', JSON.stringify(summary), nowIso);
  await logEvent(env.DB, 'info', 'weekly_review', JSON.stringify(summary).slice(0, 900), nowIso);
  return true;
}
