// 成果の集計と、週次の「訴求配分」の見直し。
// 決まり:
//  - 測れるものだけを測る(Threads の投稿ごとの insights / Buffer の投稿ごとの metrics)。権限や形式の都合で測れないときは「欠測」とし、配分は均等のまま。
//  - 少ないデータ(切り口ごとに測れた投稿が MIN_POSTS_PER_ANGLE 本未満、または全体で MIN_TOTAL_POSTS 本未満)では、均等。
//  - 売上・購入数の推測はしない(測れない。note の売上や、クリックの先の行動は、この BOT からは見えない)。
//  - 配分(weight)は、切り口ごとの「反応率」(反応 ÷ 表示)を、全体の平均と比べ、半分だけ反映する(0.5〜1.5倍)。
import type { Deps, Env, Platform, ProductConfig } from './types.ts';
import { REPLY_FIELDS, THREADS_BASE } from './adapters/threads.ts';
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

/** その投稿だけの問題(消えた・読めない投稿)か。Graph API の「対象が存在しない/読み込めない」= HTTP 400 + code 100。認証の失効(190・102)、権限(10・403)、制限(429・4・17・32・613)、サーバー側(5xx)は、全体の問題なので含めない。 */
export function isPerPostInsightsError(status: number, body: any): boolean {
  const code = body?.error?.code;
  return status === 400 && code === 100;
}

async function collectThreads(env: Env, product: ProductConfig, token: string, now: Date, deps: Deps): Promise<{ saved: number; unavailable?: string; skipped?: number }> {
  const since = new Date(now.getTime() - METRICS_WINDOW_DAYS * 86400_000).toISOString();
  const settled = new Date(now.getTime() - SETTLE_HOURS * 3600_000).toISOString(); // 出したばかりの投稿は、まだ数字が育っていない
  const rows = (await env.DB.prepare("SELECT remote_id, bank_id FROM post_log WHERE platform = 'threads' AND mode = 'live' AND status = 'posted' AND remote_id IS NOT NULL AND created_at >= ? AND created_at <= ? ORDER BY id DESC LIMIT ?").bind(since, settled, MAX_THREADS_FETCH).all<{ remote_id: string; bank_id: string }>()).results ?? [];
  let saved = 0; let skipped = 0;
  for (const r of rows) {
    const post = product.bank.find((b) => b.id === r.bank_id);
    if (!post) continue;
    let body: any;
    try {
      const res = await deps.fetch(`${THREADS_BASE}/${r.remote_id}/insights?metric=views,likes,replies,reposts,quotes&access_token=${encodeURIComponent(token)}`, { method: 'GET', signal: AbortSignal.timeout(10_000) });
      body = await res.json().catch(() => null);
      if (isPerPostInsightsError(res.status, body)) { skipped++; await logEvent(env.DB, 'info', 'insights_post_skipped', `bank=${r.bank_id} http=${res.status} code=${body?.error?.code ?? ''} subcode=${body?.error?.error_subcode ?? ''}`, now.toISOString()); continue; } // その投稿だけ記録して、次へ
      if (!res.ok || body?.error) return { saved, skipped, unavailable: `threads_insights_http_${res.status}: ${String(body?.error?.message ?? 'unknown').slice(0, 160)}` };
    } catch (e) { return { saved, skipped, unavailable: `threads_insights_network: ${String((e as Error)?.message ?? e).slice(0, 100)}` }; }
    const m: Record<string, number> = {};
    for (const d of body?.data ?? []) { const v = d?.values?.[0]?.value ?? d?.total_value?.value; if (typeof v === 'number') m[String(d.name)] = v; }
    await env.DB.prepare("INSERT INTO post_metrics (fetched_at, platform, remote_id, bank_id, angle, views, likes, replies, reposts, quotes, clicks, source) VALUES (?, 'threads', ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'threads_insights') ON CONFLICT (platform, remote_id, source) DO UPDATE SET fetched_at = excluded.fetched_at, views = excluded.views, likes = excluded.likes, replies = excluded.replies, reposts = excluded.reposts, quotes = excluded.quotes")
      .bind(now.toISOString(), r.remote_id, r.bank_id, post.angle, m.views ?? null, m.likes ?? null, m.replies ?? null, m.reposts ?? null, m.quotes ?? null).run();
    saved++;
  }
  return { saved, skipped };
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
      summary[platform] = { collected: res.saved, skipped_posts: (res as { skipped?: number }).skipped ?? 0, unavailable: res.unavailable ?? null, weights: w.weights ?? 'equal', reason: w.reason, perAngle: w.perAngle };
    }
  }
  await setSetting(env.DB, 'metrics_summary', JSON.stringify(summary), nowIso);
  await logEvent(env.DB, 'info', 'weekly_review', JSON.stringify(summary).slice(0, 900), nowIso);
  return true;
}

/** 読み取り専用: 直近の投稿済み1件ずつで、成果の数字が実際に取れるかを調べる(書き込み・設定変更・投稿はしない)。 */
export async function probeMetrics(env: Env, deps: Deps): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { read_only: true };
  const last = async (platform: string) => env.DB.prepare("SELECT remote_id, bank_id, created_at FROM post_log WHERE platform = ? AND mode = 'live' AND status = 'posted' AND remote_id IS NOT NULL ORDER BY id DESC LIMIT 1").bind(platform).first<{ remote_id: string; bank_id: string; created_at: string }>();
  // Threads
  const t = await last('threads');
  const token = await getSetting(env.DB, 'threads_token'); // 読むだけ(更新しない)
  if (!t || !token) out.threads = { checked: false, reason: !t ? 'no_posted_row' : 'no_token' };
  else {
    const r: Record<string, unknown> = { checked: true, bank_id: t.bank_id, posted_at: t.created_at };
    const call = async (url: string) => {
      try {
        const res = await deps.fetch(url, { method: 'GET', signal: AbortSignal.timeout(10_000) });
        const body: any = await res.json().catch(() => null);
        return { http: res.status, body };
      } catch (e) { return { http: 0, body: { error: { message: String((e as Error)?.message ?? e).split(token).join('***').slice(0, 120) } } }; }
    };
    const own = await call(`${THREADS_BASE}/${t.remote_id}?fields=id,timestamp&access_token=${encodeURIComponent(token)}`);
    r.own_post_readable = own.http === 200;
    const ins = await call(`${THREADS_BASE}/${t.remote_id}/insights?metric=views,likes,replies,reposts,quotes&access_token=${encodeURIComponent(token)}`);
    r.insights_http = ins.http;
    if (ins.http === 200 && !ins.body?.error) {
      r.insights_available = true;
      r.metrics = Object.fromEntries((ins.body?.data ?? []).map((d: any) => [String(d.name), d?.values?.[0]?.value ?? d?.total_value?.value ?? null]));
    } else {
      r.insights_available = false;
      r.error = { code: ins.body?.error?.code ?? null, subcode: ins.body?.error?.error_subcode ?? null, message: String(ins.body?.error?.message ?? '').split(token).join('***').slice(0, 200) };
    }
    out.threads = r;
  }
  // 追加の権限の有無(読み取りの確認だけ。権限は足さない)
  if (token) {
    const me: any = await (async () => { try { const r = await deps.fetch(`${THREADS_BASE}/me?fields=id,username&access_token=${encodeURIComponent(token)}`, { method: 'GET', signal: AbortSignal.timeout(10_000) }); return { http: r.status, body: await r.json().catch(() => null) }; } catch { return { http: 0, body: null }; } })();
    const cap: Record<string, unknown> = { me_http: me.http };
    const probe = async (name: string, url: string) => { try { const r = await deps.fetch(url, { method: 'GET', signal: AbortSignal.timeout(10_000) }); const b: any = await r.json().catch(() => null); cap[name] = r.status === 200 && !b?.error ? { ok: true, http: 200 } : { ok: false, http: r.status, code: b?.error?.code ?? null, message: String(b?.error?.message ?? '').split(token).join('***').slice(0, 160) }; } catch (e) { cap[name] = { ok: false, http: 0, message: 'network' }; } };
    const enc = encodeURIComponent(token);
    if (t) await probe('replies_read_on_own_post', `${THREADS_BASE}/${t.remote_id}/replies?fields=${REPLY_FIELDS}&limit=1&access_token=${enc}`);
    // 検索: 他人の公開投稿が取れるか(件数と「自分以外の投稿の件数」だけ返す。本文・ユーザー名は返さない)
    try {
      const r = await deps.fetch(`${THREADS_BASE}/keyword_search?q=${encodeURIComponent('メロジョイ')}&search_type=RECENT&fields=id,username&limit=25&access_token=${enc}`, { method: 'GET', signal: AbortSignal.timeout(10_000) });
      const b: any = await r.json().catch(() => null);
      if (r.status === 200 && !b?.error) {
        const own = String((await getSetting(env.DB, 'threads_username')) ?? EXPECTED_THREADS_USERNAME).toLowerCase();
        const data: any[] = Array.isArray(b?.data) ? b.data : [];
        cap.keyword_search = { ok: true, http: 200, total: data.length, others_posts: data.filter((x) => String(x?.username ?? '').toLowerCase() !== own).length };
      } else cap.keyword_search = { ok: false, http: r.status, code: b?.error?.code ?? null, message: String(b?.error?.message ?? '').split(token).join('***').slice(0, 160) };
    } catch { cap.keyword_search = { ok: false, http: 0, message: 'network' }; }
    // 検索の失敗の切り分け(読み取りのみ・返すのはHTTPとエラー番号だけ): 呼び出しの形を変えても同じか。付与されている権限の一覧を返す窓口があるか。
    const variant = async (name: string, qs: string) => { try { const r = await deps.fetch(`${THREADS_BASE}/keyword_search?${qs}&access_token=${enc}`, { method: 'GET', signal: AbortSignal.timeout(10_000) }); const b: any = await r.json().catch(() => null); (cap.keyword_search_variants ??= {} as Record<string, unknown>); (cap.keyword_search_variants as Record<string, unknown>)[name] = { http: r.status, code: b?.error?.code ?? null, subcode: b?.error?.error_subcode ?? null, type: b?.error?.type ?? null, n: Array.isArray(b?.data) ? b.data.length : null }; } catch { /* 無視 */ } };
    await variant('top_id', 'q=' + encodeURIComponent('メロジョイ') + '&search_type=TOP&fields=id');
    await variant('production_form', 'q=' + encodeURIComponent('メロジョイ') + '&search_type=TOP&search_mode=KEYWORD&media_type=TEXT&fields=id,text,media_type,permalink,timestamp,username,is_reply,is_quote_post&limit=25'); // 本番(searchThreads)と同じ形
    await variant('english', 'q=test&fields=id');
    await probe('me_permissions', `${THREADS_BASE}/me/permissions?access_token=${enc}`);
    if (me.body?.id) await probe('publishing_limit', `${THREADS_BASE}/${me.body.id}/threads_publishing_limit?fields=quota_usage,config&access_token=${enc}`);
    out.threads_capabilities = cap;
  }
  out.x_read = { bearer_token_present: !!env.X_BEARER_TOKEN, x_direct_api_credentials_present: !!(env.X_CONSUMER_KEY && env.X_ACCESS_TOKEN), buffer_can_read_other_accounts: false };
  // X (Buffer 経由)
  const x = await last('x');
  if (env.X_BACKEND !== 'buffer' || !env.BUFFER_API_TOKEN || !env.BUFFER_CHANNEL_ID) out.x = { checked: false, reason: 'buffer_not_configured' };
  else if (!x) out.x = { checked: false, reason: 'no_posted_row' };
  else {
    const r: Record<string, unknown> = { checked: true, bank_id: x.bank_id, posted_at: x.created_at };
    const text = (await env.DB.prepare("SELECT text FROM post_log WHERE platform = 'x' AND remote_id = ? LIMIT 1").bind(x.remote_id).first<{ text: string | null }>())?.text ?? '';
    const norm = (v: string) => v.replace(/\s+/g, ' ').trim();
    for (const withMetrics of [true, false]) {
      try {
        const nodes = await listBufferPosts(deps, env.BUFFER_API_TOKEN, env.BUFFER_CHANNEL_ID, { withMetrics, first: 30 });
        const n = nodes.find((v) => norm(v.text ?? '') === norm(text));
        r[withMetrics ? 'posts_list_with_metrics' : 'posts_list_without_metrics'] = 'ok';
        if (n) {
          r.matched_in_buffer = true; r.buffer_status = n.status ?? null;
          if (withMetrics) { r.metrics_present = Array.isArray(n.metrics) && n.metrics.length > 0; r.metrics = (n.metrics ?? []).map((q) => ({ type: q.type, name: q.name, value: q.value ?? null })); }
        } else r.matched_in_buffer = r.matched_in_buffer ?? false;
        if (withMetrics) break;
      } catch (e) {
        r[withMetrics ? 'posts_list_with_metrics' : 'posts_list_without_metrics'] = String((e as Error)?.message ?? e).split(env.BUFFER_API_TOKEN).join('***').slice(0, 240);
      }
    }
    out.x = r;
  }
  return out;
}

export const EXPECTED_THREADS_USERNAME = 'mewmewcaat';
/** 読み取り専用: 現行トークンで /me?fields=id,username を呼び、期待するアカウントと一致するかだけを返す(値そのものは返さない)。 */
export async function whoami(env: Env, deps: Deps): Promise<Record<string, unknown>> {
  const token = await getSetting(env.DB, 'threads_token');
  if (!token) return { read_only: true, checked: false, reason: 'no_token' };
  let res: Response;
  try { res = await deps.fetch(`${THREADS_BASE}/me?fields=id,username&access_token=${encodeURIComponent(token)}`, { method: 'GET', signal: AbortSignal.timeout(10_000) }); } catch { return { read_only: true, checked: false, reason: 'network' }; }
  const body: any = await res.json().catch(() => null);
  if (!res.ok || body?.error) return { read_only: true, checked: false, reason: 'api_error', http: res.status, code: body?.error?.code ?? null };
  const storedId = env.THREADS_USER_ID ?? (await getSetting(env.DB, 'threads_user_id'));
  return {
    read_only: true, checked: true,
    expected_username: EXPECTED_THREADS_USERNAME,
    username_matches_expected: String(body?.username ?? '').toLowerCase() === EXPECTED_THREADS_USERNAME,
    id_matches_stored_user_id: storedId ? String(body?.id) === String(storedId) : null,
  };
}
