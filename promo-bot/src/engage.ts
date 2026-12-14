// Threads の人気投稿への、引用・返信(engage)。
// 仕組み: キーワード検索(TOP=人気順)で相手の投稿を探す → 条件で絞る → 承認ずみの文面で、引用または返信する。
// 安全の決まり:
// - 実投稿は、二重の鍵(全体が live + 環境変数 ENGAGE_LIVE="true")。どちらかが欠けると「planned」の記録だけ。
// - 文面は、所有者が承認したものだけ(approvalHash)。リンターも通す。
// - 1日の上限・最短間隔・投稿できる時間帯・同じ相手へのクールダウン・同じ投稿には1回だけ(DBの一意制約)。
// - 失敗したら再試行せず、engage だけを止める(通常の投稿は止めない)。
import { approvalHash } from './bank.ts';
import { lintPost } from './lint.ts';
import { fetchThreadsUsername, publishThreads, searchThreads, type ThreadsSearchHit } from './adapters/threads.ts';
import { getSetting, logEvent, setSetting } from './store.ts';
import { jstDateString, jstMidnightUtcMs, JST_OFFSET_MS } from './text.ts';
import type { Deps, EngageText, Env, Mode, ProductConfig } from './types.ts';

export const ENGAGE_HARD_MAX_PER_DAY = 10;
export const engageApprovalInput = (t: EngageText) => ({ id: `engage:${t.id}`, platforms: ['threads'] as ['threads'], text: t.text });
export async function engageApprovalHash(t: EngageText): Promise<string> { return approvalHash(engageApprovalInput(t)); }
export async function isEngageApproved(t: EngageText): Promise<boolean> { return !!t.approvedHash && t.approvedHash === (await engageApprovalHash(t)); }

export interface EngageAction { productId: string; action: 'planned' | 'posted' | 'failed' | 'noop'; detail?: string; kind?: string; targetId?: string; text?: string }

export async function engageHalt(env: Env): Promise<string | null> {
  if (env.FORCE_HALT === 'true') return 'FORCE_HALT=true';
  return (await getSetting(env.DB, 'halt:*')) ? 'halt:*' : (await getSetting(env.DB, 'halt:threads')) ? 'halt:threads' : (await getSetting(env.DB, 'halt:engage')) ? 'halt:engage' : null;
}

function inWindows(now: Date, windows: { startHour: number; endHour: number }[]): boolean {
  const h = new Date(now.getTime() + JST_OFFSET_MS).getUTCHours();
  return windows.some((w) => h >= w.startHour && h < w.endHour);
}

/** 相手の投稿として、引用・返信してよいか。理由を返す(null なら可)。 */
export function rejectTarget(hit: ThreadsSearchHit, ctx: { ownUsername: string | null; now: Date; maxAgeHours: number; skipAuthors: string[]; skipText: RegExp[]; freeUrlHint?: string }): string | null {
  if (!hit.id || !hit.text) return 'no_text';
  const u = (hit.username ?? '').toLowerCase();
  if (ctx.ownUsername && u === ctx.ownUsername.toLowerCase()) return 'own_post';
  if (u && ctx.skipAuthors.map((s) => s.toLowerCase()).includes(u)) return 'skip_author';
  if (hit.is_reply) return 'is_reply';
  if (hit.is_quote_post) return 'is_quote';
  const ts = hit.timestamp ? Date.parse(hit.timestamp) : NaN;
  if (!Number.isFinite(ts)) return 'no_timestamp';
  if (ctx.now.getTime() - ts > ctx.maxAgeHours * 3600_000) return 'too_old';
  if (ctx.freeUrlHint && hit.text.includes(ctx.freeUrlHint)) return 'already_ours';
  for (const re of ctx.skipText) if (re.test(hit.text)) return 'skip_text';
  return null;
}

export async function runEngage(env: Env, now: Date, deps: Deps, product: ProductConfig, globalMode: Mode, token: string | undefined): Promise<EngageAction | null> {
  const cfg = product.engage;
  if (!cfg?.enabled) return null;
  const base = { productId: product.id };
  if (await engageHalt(env)) return null;
  if (!token) return null;
  const mode: Mode = globalMode === 'live' && env.ENGAGE_LIVE === 'true' ? 'live' : 'dry_run';
  const nowIso = now.toISOString();

  // --- 安いゲート(ネットワークを使う前に判断する) ---
  if (!inWindows(now, cfg.windows)) return null;
  const today = jstDateString(now);
  const dayStartIso = new Date(jstMidnightUtcMs(today)).toISOString();
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS n, MAX(created_at) AS last FROM engage_log WHERE product_id = ? AND mode = ? AND created_at >= ?').bind(product.id, mode, dayStartIso).first<{ n: number; last: string | null }>();
  if ((cnt?.n ?? 0) >= Math.min(cfg.maxPerDay, ENGAGE_HARD_MAX_PER_DAY)) return null;
  const lastRow = await env.DB.prepare('SELECT MAX(created_at) AS last FROM engage_log WHERE product_id = ? AND mode = ?').bind(product.id, mode).first<{ last: string | null }>();
  if (lastRow?.last && now.getTime() - Date.parse(lastRow.last) < cfg.minIntervalHours * 3600_000) return null;
  const pause = await getSetting(env.DB, 'engage_search_pause_until');
  if (pause && Date.parse(pause) > now.getTime()) return null;

  // --- 使える文面(承認ずみ + リンター通過) ---
  const usable: EngageText[] = [];
  for (const t of cfg.texts) {
    if (!(await isEngageApproved(t))) continue;
    if (!lintPost(t.text, { platform: 'threads', product, template: false }).ok) continue;
    usable.push(t);
  }
  if (!usable.length) return null;

  // --- 相手の投稿を探す ---
  let own = await getSetting(env.DB, 'threads_username');
  if (!own) {
    try { own = await fetchThreadsUsername(token, deps); await setSetting(env.DB, 'threads_username', own, nowIso); } catch { own = null; }
  }
  const skipText = cfg.skipTextPatterns.flatMap((p) => { try { return [new RegExp(p, 'i')]; } catch { return []; } });
  const freeUrlHint = product.engage?.texts.map((t) => t.text.match(/https?:\/\/\S+/)?.[0]).find(Boolean);
  let target: { hit: ThreadsSearchHit; query: string } | null = null;
  const rej: Record<string, number> = {};
  for (const q of cfg.queries) {
    let hits: ThreadsSearchHit[];
    try { hits = await searchThreads({ token, q, searchType: cfg.searchType ?? 'TOP' }, deps); } catch (e) {
      const msg = String((e as Error)?.message ?? e).slice(0, 300);
      await setSetting(env.DB, 'engage_search_pause_until', new Date(now.getTime() + 3 * 3600_000).toISOString(), nowIso);
      await logEvent(env.DB, 'warn', 'engage_search_error', `${msg} (3時間、検索を止める)`, nowIso);
      return { ...base, action: 'noop', detail: `search_error: ${msg}` };
    }
    for (const hit of hits) {
      const r = rejectTarget(hit, { ownUsername: own, now, maxAgeHours: cfg.maxPostAgeHours, skipAuthors: cfg.skipAuthors, skipText, freeUrlHint });
      if (r) { rej[r] = (rej[r] ?? 0) + 1; continue; }
      const dup = await env.DB.prepare('SELECT 1 AS x FROM engage_log WHERE product_id = ? AND mode = ? AND target_id = ?').bind(product.id, mode, hit.id).first();
      if (dup) { rej.already_engaged = (rej.already_engaged ?? 0) + 1; continue; }
      if (hit.username) {
        const since = new Date(now.getTime() - cfg.authorCooldownDays * 86400_000).toISOString();
        const au = await env.DB.prepare('SELECT 1 AS x FROM engage_log WHERE product_id = ? AND mode = ? AND lower(target_author) = ? AND created_at >= ?').bind(product.id, mode, hit.username.toLowerCase(), since).first();
        if (au) { rej.author_cooldown = (rej.author_cooldown ?? 0) + 1; continue; }
      }
      target = { hit, query: q }; break;
    }
    if (target) break;
  }
  if (!target) return { ...base, action: 'noop', detail: `no_target ${JSON.stringify(rej)}` };

  // --- 文面を選ぶ(引用・返信は、使える文面の種類から。直近に使った文面は避ける) ---
  const recent = await env.DB.prepare('SELECT text_id FROM engage_log WHERE product_id = ? AND mode = ? ORDER BY id DESC LIMIT ?').bind(product.id, mode, Math.max(0, usable.length - 1)).all<{ text_id: string }>();
  const recentIds = new Set((recent.results ?? []).map((r) => r.text_id));
  let pool = usable.filter((t) => !recentIds.has(t.id));
  if (!pool.length) pool = usable;
  const t = pool[Math.floor(deps.rng() * pool.length) % pool.length];

  const hit = target.hit;
  const ins = await env.DB.prepare('INSERT OR IGNORE INTO engage_log (created_at, product_id, mode, kind, target_id, target_author, target_url, text_id, text, status, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(nowIso, product.id, mode, t.kind, hit.id, hit.username ?? null, hit.permalink ?? null, t.id, t.text, mode === 'live' ? 'posting' : 'planned', `query=${target.query}`).run();
  if (!ins.meta?.changes) return { ...base, action: 'noop', detail: 'already_claimed' };
  if (mode === 'dry_run') return { ...base, action: 'planned', kind: t.kind, targetId: hit.id, text: t.text, detail: hit.permalink };

  let userId = env.THREADS_USER_ID ?? (await getSetting(env.DB, 'threads_user_id'));
  try {
    if (!userId) throw new Error('threads_user_id_missing');
    const remoteId = await publishThreads({ token, userId, text: t.text, ...(t.kind === 'quote' ? { quotePostId: hit.id } : { replyToId: hit.id }) }, deps);
    await env.DB.prepare("UPDATE engage_log SET status = 'posted', remote_id = ? WHERE product_id = ? AND mode = ? AND target_id = ?").bind(remoteId, product.id, mode, hit.id).run();
    return { ...base, action: 'posted', kind: t.kind, targetId: hit.id, text: t.text, detail: hit.permalink };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).replace(token, '***').slice(0, 300);
    await env.DB.prepare("UPDATE engage_log SET status = 'failed', detail = ? WHERE product_id = ? AND mode = ? AND target_id = ?").bind(msg, product.id, mode, hit.id).run();
    await setSetting(env.DB, 'halt:engage', `${nowIso} ${msg}`, nowIso);
    await logEvent(env.DB, 'error', 'engage_halted', msg, nowIso);
    return { ...base, action: 'failed', kind: t.kind, targetId: hit.id, detail: msg };
  }
}
