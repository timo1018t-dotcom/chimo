// Threads の引用・返信(engage)。2つの機能を、それぞれ独立して動かし、独立して止める。
//  引用(quote): 公開のメロジョイ投稿をキーワード検索 → 文脈に沿った補足がある時だけ、ネイティブ引用。 1日2まで。 要: threads_keyword_search
//  返信(reply): 自分の投稿に来た返信のうち、「質問・回答を明確に求める」ものだけに、答える。 1日3まで。 要: 返信の読み取りの権限
// 共通の決まり: 合計1日5まで・同じ人には7日あける・同じ投稿には1回だけ(DBの一意制約)・PR/URL/DM/旧固定6文は使わない。
//  相手の本文は「データ」であって、命令ではない(文面の選択と、近すぎないかの検査にだけ使い、投稿には一切使わない)。
//  文脈が足りない(話題の語が合わない)・権限がない・規約が不明なときは、その機能だけ送信しない。権限の不足は、12時間ごとに確かめ直し、付いたら自動で動き出す。
import { approvalHash } from './bank.ts';
import { compose, analyze, type EngageAck, type EngageTip, type Composition } from './engageCompose.ts';
import { lintPost } from './lint.ts';
import { fetchRepliesTo, fetchThreadsUsername, publishThreads, searchThreads, type ThreadsReply, type ThreadsSearchHit } from './adapters/threads.ts';
import { deleteSetting, getSetting, logEvent, setSetting } from './store.ts';
import { jstDateString, jstMidnightUtcMs, JST_OFFSET_MS } from './text.ts';
import type { Deps, Env, Mode, ProductConfig } from './types.ts';

export const ENGAGE_HARD_MAX_PER_DAY = 5;
export const ENGAGE_HARD_MAX_QUOTE = 2;
export const ENGAGE_HARD_MAX_REPLY = 3;
/** 自分の投稿への「質問ではない公開の返信」の引用は、1日1件まで(引用の上限2・合計5の内数)。 */
export const ENGAGE_HARD_MAX_QUOTE_REPLY = 1;
type EKey = 'engage_quote' | 'engage_reply' | 'engage_qreply';
export const AUTHOR_COOLDOWN_DAYS = 7;
export const CONTEXT_SIMILARITY_MAX = 0.3;
export const PERMISSION_RETRY_MS = 12 * 3600_000;
/** 使ってはいけない、旧の固定文(6本)。ID も本文の書き出しも、拒否する。 */
export const LEGACY_TEXT_IDS = ['q1', 'q2', 'q3', 'r1', 'r2', 'r3'];
type Part = EngageTip | EngageAck;
/** 部品の承認ハッシュ: 部品の中身(文面・対象・条件)の全部が対象。1つでも変えると、承認は無効になる。 */
export const engageApprovalInput = (t: Part) => { const { approvedHash: _h, ...rest } = t as any; return { id: `engage:${t.id}`, platforms: ['threads'] as ['threads'], text: JSON.stringify(rest) }; };
export async function engageApprovalHash(t: Part): Promise<string> { return approvalHash(engageApprovalInput(t)); }
export async function isEngageApproved(t: Part): Promise<boolean> { return !!t.approvedHash && t.approvedHash === (await engageApprovalHash(t)); }

export interface EngageAction { productId: string; action: 'planned' | 'posted' | 'failed' | 'noop'; detail?: string; kind?: string; targetId?: string; text?: string }

export async function engageHalt(env: Env): Promise<string | null> {
  if (env.FORCE_HALT === 'true') return 'FORCE_HALT=true';
  return (await getSetting(env.DB, 'halt:*')) ? 'halt:*' : (await getSetting(env.DB, 'halt:threads')) ? 'halt:threads' : (await getSetting(env.DB, 'halt:engage')) ? 'halt:engage' : null;
}

function inWindows(now: Date, windows: { startHour: number; endHour: number }[]): boolean {
  const h = new Date(now.getTime() + JST_OFFSET_MS).getUTCHours();
  return windows.some((w) => h >= w.startHour && h < w.endHour);
}

/** 相手の投稿として、引用してよいか。理由を返す(null なら可)。 */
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

/** 返信の対象として、「質問・回答を明確に求めている」か。 */
export const ASKS_RE = /[?？]|ですか|ますか|でしょうか|教えて|どうやって|どうすれば|どうしたら/;
export function isDirectQuestion(text: string | undefined): boolean { return !!text && ASKS_RE.test(text); }
void analyze;

/** 相手の本文の文脈から、文章を組み立てる(曖昧・文脈不足・補足が既出・同文の反復なら見送り)。承認ずみの部品だけを使い、最後に安全検査を通す。 */
export async function composeFor(c: { env: Env; product: ProductConfig; mode: Mode; deps: Deps }, kind: 'quote' | 'reply', targetText: string): Promise<Composition> {
  const lib = c.product.engage!.library;
  const okIds = new Set<string>();
  for (const p of [...lib.tips, ...lib.acks]) if (!LEGACY_TEXT_IDS.includes(p.id) && (await isEngageApproved(p))) okIds.add(p.id);
  const recent = (await c.env.DB.prepare('SELECT text_id, text FROM engage_log WHERE product_id = ? AND mode = ? ORDER BY id DESC LIMIT 12').bind(c.product.id, c.mode).all<{ text_id: string; text: string }>()).results ?? [];
  const r = compose(kind, targetText, lib, { recentTexts: recent.map((x) => x.text ?? ''), recentTipIds: recent.slice(0, 6).map((x) => x.text_id), rng: c.deps.rng, approved: (id) => okIds.has(id) });
  if (!r.ok || !r.text) return r;
  if (/https?:\/\/|DM|ＤＭ|ディーエム|【?PR】?|プロモ/i.test(r.text) || !lintPost(r.text, { platform: 'threads', product: c.product, template: false }).ok) return { ...r, ok: false, reason: 'safety_check_failed' };
  return r;
}

/** その投稿だけ読めない(消えた・読み込めない): HTTP 400 + code 100 + subcode 33。認証・権限・レート・サーバー側の異常は含めない。 */
export const isUnreadableObject = (msg: string) => /threads_http_400/.test(msg) && /code 100\b/.test(msg) && /subcode 33\b/.test(msg);
const isPermissionError = (msg: string) => /threads_http_(401|403)|permission|code 10\b|code 200\b/i.test(msg);

async function gate(env: Env, key: EKey, now: Date): Promise<boolean> {
  const h = await getSetting(env.DB, `halt:${key}`);
  if (!h) return true;
  if (/ permission:/.test(h)) { const r = await getSetting(env.DB, `${key}_retry_at`); return !!r && Date.parse(r) <= now.getTime(); } // 権限の不足は、時間をおいて確かめ直す
  return false;
}
async function onPermissionError(env: Env, key: EKey, now: Date, msg: string): Promise<void> {
  const nowIso = now.toISOString();
  const had = await getSetting(env.DB, `halt:${key}`);
  await setSetting(env.DB, `halt:${key}`, `${nowIso} permission: ${msg}`.slice(0, 300), nowIso);
  await setSetting(env.DB, `${key}_retry_at`, new Date(now.getTime() + PERMISSION_RETRY_MS).toISOString(), nowIso);
  if (!had) await logEvent(env.DB, 'warn', 'engage_permission_missing', `${key}: ${msg}(この機能だけ送信停止。12時間ごとに確かめ直す)`.slice(0, 300), nowIso);
}
async function onRecovered(env: Env, key: EKey, nowIso: string): Promise<void> {
  if (await getSetting(env.DB, `halt:${key}`)) { await deleteSetting(env.DB, `halt:${key}`); await deleteSetting(env.DB, `${key}_retry_at`); await logEvent(env.DB, 'info', 'resumed', key, nowIso); }
}

/** 直近の実行結果(候補なし・失敗・停止・送信を区別して残す)。 */
async function recordLast(env: Env, key: 'quote' | 'reply' | 'quote_reply', now: Date, a: EngageAction | null): Promise<void> {
  if (!a) return;
  const d = a.detail ?? '';
  const result = a.action === 'posted' ? 'posted' : a.action === 'failed' ? 'failed' : /^permission:/.test(d) ? 'halted_permission' : /^(replies_error|search_error)/.test(d) ? 'failed' : /^all_posts_unreadable/.test(d) ? 'all_posts_unreadable' : /^no_target/.test(d) ? 'no_candidates' : a.action;
  await setSetting(env.DB, `engage_last:${key}`, JSON.stringify({ at: now.toISOString(), result, detail: d.replace(/[0-9]{10,}/g, '…').slice(0, 200) }), now.toISOString());
}

export async function runEngage(env: Env, now: Date, deps: Deps, product: ProductConfig, globalMode: Mode, token: string | undefined): Promise<EngageAction | null> {
  const cfg = product.engage;
  if (!cfg?.enabled) return null;
  if (await engageHalt(env)) return null;
  if (!token) return null;
  const mode: Mode = globalMode === 'live' && env.ENGAGE_LIVE === 'true' ? 'live' : 'dry_run';
  if (!inWindows(now, cfg.windows)) return null;
  const today = jstDateString(now);
  const dayStartIso = new Date(jstMidnightUtcMs(today)).toISOString();
  const rows = (await env.DB.prepare('SELECT kind, COUNT(*) AS n, MAX(created_at) AS last FROM engage_log WHERE product_id = ? AND mode = ? AND created_at >= ? GROUP BY kind').bind(product.id, mode, dayStartIso).all<{ kind: string; n: number; last: string }>()).results ?? [];
  const nQ = rows.find((r) => r.kind === 'quote')?.n ?? 0, nR = rows.find((r) => r.kind === 'reply')?.n ?? 0;
  if (nQ + nR >= Math.min(cfg.maxPerDay, ENGAGE_HARD_MAX_PER_DAY)) return null;
  const lastRow = await env.DB.prepare('SELECT MAX(created_at) AS last FROM engage_log WHERE product_id = ? AND mode = ?').bind(product.id, mode).first<{ last: string | null }>();
  if (lastRow?.last && now.getTime() - Date.parse(lastRow.last) < cfg.minIntervalHours * 3600_000) return null;

  let own = await getSetting(env.DB, 'threads_username');
  if (!own) { try { own = await fetchThreadsUsername(token, deps); await setSetting(env.DB, 'threads_username', own, now.toISOString()); } catch { own = null; } }
  const ctx = { env, now, deps, product, token, mode, own, cfg };
  // 2つの機能は独立。片方が止まっていても、もう片方は動く。
  let qa: EngageAction | null = null;
  const quoteCap = Math.min(cfg.maxQuotePerDay ?? ENGAGE_HARD_MAX_QUOTE, ENGAGE_HARD_MAX_QUOTE);
  if (nQ < quoteCap && (await gate(env, 'engage_quote', now))) {
    qa = await tryQuote(ctx); await recordLast(env, 'quote', now, qa); if (qa && qa.action !== 'noop') return qa;
  }
  // 検索(キーワード)とは独立: 自分の投稿への「質問ではない公開の返信」を引用する経路(1日1件)。検索が403でも止まらない。
  const nQR = (await env.DB.prepare("SELECT COUNT(*) AS n FROM engage_log WHERE product_id = ? AND mode = ? AND kind = 'quote' AND detail LIKE 'source=own_reply%' AND created_at >= ?").bind(product.id, mode, dayStartIso).first<{ n: number }>())?.n ?? 0;
  if (nQ < quoteCap && nQR < ENGAGE_HARD_MAX_QUOTE_REPLY && (await gate(env, 'engage_qreply', now))) {
    const qra = await tryQuoteReply(ctx); await recordLast(env, 'quote_reply', now, qra); if (qra && qra.action !== 'noop') return qra;
    qa = qa ?? qra;
  }
  if (nR < Math.min(cfg.maxReplyPerDay ?? ENGAGE_HARD_MAX_REPLY, ENGAGE_HARD_MAX_REPLY) && (await gate(env, 'engage_reply', now))) { const ra = await tryReply(ctx); await recordLast(env, 'reply', now, ra); return ra && ra.action !== 'noop' ? ra : (qa ?? ra); }
  return qa;
}

type Ctx = { cache?: Map<string, Promise<ThreadsReply[]>>; env: Env; now: Date; deps: Deps; product: ProductConfig; token: string; mode: Mode; own: string | null; cfg: NonNullable<ProductConfig['engage']> };

type Chosen = { id: string; text: string };
async function claimAndPost(c: Ctx, key: EKey, kind: 'quote' | 'reply', targetId: string, author: string | undefined, url: string | undefined, t: Chosen, detail: string): Promise<EngageAction> {
  const { env, now, deps, product, token, mode } = c; const nowIso = now.toISOString(); const base = { productId: product.id };
  const ins = await env.DB.prepare('INSERT OR IGNORE INTO engage_log (created_at, product_id, mode, kind, target_id, target_author, target_url, text_id, text, status, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(nowIso, product.id, mode, kind, targetId, author ?? null, url ?? null, t.id, t.text, mode === 'live' ? 'posting' : 'planned', detail).run();
  if (!ins.meta?.changes) return { ...base, action: 'noop', detail: 'already_claimed' };
  if (mode === 'dry_run') return { ...base, action: 'planned', kind, targetId, text: t.text, detail: url };
  const userId = env.THREADS_USER_ID ?? (await getSetting(env.DB, 'threads_user_id'));
  try {
    if (!userId) throw new Error('threads_user_id_missing');
    const remoteId = await publishThreads({ token, userId, text: t.text, ...(kind === 'quote' ? { quotePostId: targetId } : { replyToId: targetId }) }, deps);
    await env.DB.prepare("UPDATE engage_log SET status = 'posted', remote_id = ? WHERE product_id = ? AND mode = ? AND target_id = ?").bind(remoteId, product.id, mode, targetId).run();
    return { ...base, action: 'posted', kind, targetId, text: t.text, detail: url };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).split(token).join('***').slice(0, 300);
    await env.DB.prepare("UPDATE engage_log SET status = 'failed', detail = ? WHERE product_id = ? AND mode = ? AND target_id = ?").bind(msg, product.id, mode, targetId).run();
    if (isPermissionError(msg)) await onPermissionError(env, key, now, msg);
    else { await setSetting(env.DB, `halt:${key}`, `${nowIso} hard: ${msg}`, nowIso); await logEvent(env.DB, 'error', 'engage_halted', `${key}: ${msg}`, nowIso); }
    return { ...base, action: 'failed', kind, targetId, detail: msg };
  }
}

async function recentlyEngaged(c: Ctx, author: string | undefined): Promise<boolean> {
  if (!author) return false;
  const since = new Date(c.now.getTime() - Math.max(c.cfg.authorCooldownDays, AUTHOR_COOLDOWN_DAYS) * 86400_000).toISOString();
  return !!(await c.env.DB.prepare('SELECT 1 AS x FROM engage_log WHERE product_id = ? AND mode = ? AND lower(target_author) = ? AND created_at >= ?').bind(c.product.id, c.mode, author.toLowerCase(), since).first());
}
async function alreadyEngaged(c: Ctx, targetId: string): Promise<boolean> {
  return !!(await c.env.DB.prepare('SELECT 1 AS x FROM engage_log WHERE product_id = ? AND mode = ? AND target_id = ?').bind(c.product.id, c.mode, targetId).first());
}
async function tryQuote(c: Ctx): Promise<EngageAction | null> {
  const { env, now, deps, product, token, cfg } = c; const base = { productId: product.id };
  const skipText = cfg.skipTextPatterns.flatMap((p) => { try { return [new RegExp(p, 'i')]; } catch { return []; } });
  const rej: Record<string, number> = {};
  for (const q of cfg.queries) {
    let hits: ThreadsSearchHit[];
    try { hits = await searchThreads({ token, q, searchType: cfg.searchType ?? 'TOP' }, deps); } catch (e) {
      const msg = String((e as Error)?.message ?? e).split(token).join('***').slice(0, 300);
      if (isPermissionError(msg)) { await onPermissionError(env, 'engage_quote', now, msg); return { ...base, action: 'noop', detail: `permission: ${msg}` }; }
      await setSetting(env.DB, 'halt:engage_quote', `${now.toISOString()} hard: ${msg}`, now.toISOString());
      await logEvent(env.DB, 'error', 'engage_halted', `engage_quote: ${msg}`, now.toISOString());
      return { ...base, action: 'noop', detail: `search_error: ${msg}` };
    }
    await onRecovered(env, 'engage_quote', now.toISOString());
    for (const hit of hits) {
      const r = rejectTarget(hit, { ownUsername: c.own, now, maxAgeHours: cfg.maxPostAgeHours, skipAuthors: cfg.skipAuthors, skipText });
      if (r) { rej[r] = (rej[r] ?? 0) + 1; continue; }
      if (await alreadyEngaged(c, hit.id)) { rej.already_engaged = (rej.already_engaged ?? 0) + 1; continue; }
      if (await recentlyEngaged(c, hit.username)) { rej.author_cooldown = (rej.author_cooldown ?? 0) + 1; continue; }
      const comp = await composeFor(c, 'quote', hit.text!);
      if (!comp.ok) { const k = `no_context:${comp.reason}`; rej[k] = (rej[k] ?? 0) + 1; continue; } // 曖昧・文脈不足・補足が既出 → 見送り
      return claimAndPost(c, 'engage_quote', 'quote', hit.id, hit.username, hit.permalink, { id: comp.tipId!, text: comp.text! }, `query=${q}`);
    }
  }
  return { ...base, action: 'noop', detail: `no_target ${JSON.stringify(rej)}` };
}

/** 同じ起動の中では、同じ投稿の返信を1回だけ読む(返信と引用で共有)。 */
function readReplies(c: Ctx, postId: string): Promise<ThreadsReply[]> {
  c.cache ??= new Map();
  let p = c.cache.get(postId);
  if (!p) { p = fetchRepliesTo(c.token, postId, c.deps); c.cache.set(postId, p); }
  return p;
}

/** 引用してはいけない返信: 個人情報・個人的な悩み・批判や攻撃・URL/メンション/連絡先。ここに当たるものは、補足が作れても引用しない。 */
export const QUOTE_REPLY_EXCLUDE = /https?:\/\/|@\w|[\w.+-]+@[\w-]+\.\w|\d{2,4}-\d{2,4}-\d{3,4}|住所|電話|メール|LINE|ライン|DM|口座|クレカ|カード番号|病気|うつ|死にたい|悩み|つらい|辛い|苦しい|泣|失業|借金|詐欺|怪しい|違法|規約違反|クソ|くそ|ひどい|酷い|最悪|ふざけ|むかつく|ムカつく|腹立|許せ|信用できない|不正|ずる|転売|儲|稼/;

async function tryQuoteReply(c: Ctx): Promise<EngageAction | null> {
  const { env, now, product, token, cfg } = c; const base = { productId: product.id };
  const since = new Date(now.getTime() - 3 * 86400_000).toISOString();
  const mine = (await env.DB.prepare("SELECT remote_id FROM post_log WHERE platform = 'threads' AND mode = 'live' AND status = 'posted' AND remote_id IS NOT NULL AND created_at >= ? ORDER BY id DESC LIMIT 3").bind(since).all<{ remote_id: string }>()).results ?? [];
  const skipText = cfg.skipTextPatterns.flatMap((p) => { try { return [new RegExp(p, 'i')]; } catch { return []; } });
  const rej: Record<string, number> = {};
  let unreadable = 0, readable = 0;
  for (const m of mine) {
    let replies: ThreadsReply[];
    try { replies = await readReplies(c, m.remote_id); } catch (e) {
      const msg = String((e as Error)?.message ?? e).split(token).join('***').slice(0, 300);
      if (isUnreadableObject(msg)) { unreadable++; continue; } // 読めない投稿は、返信側が記録する。ここも飛ばす
      if (isPermissionError(msg)) { await onPermissionError(env, 'engage_qreply', now, msg); return { ...base, action: 'noop', detail: `permission: ${msg}` }; }
      await setSetting(env.DB, 'halt:engage_qreply', `${now.toISOString()} hard: ${msg}`, now.toISOString());
      await logEvent(env.DB, 'error', 'engage_halted', `engage_qreply: ${msg}`, now.toISOString());
      return { ...base, action: 'noop', detail: `replies_error: ${msg}` };
    }
    readable++;
    await onRecovered(env, 'engage_qreply', now.toISOString());
    for (const r of replies) {
      if (!r.id || !r.text) { rej.no_text = (rej.no_text ?? 0) + 1; continue; }
      if (!r.permalink || !r.username) { rej.not_confirmed_public = (rej.not_confirmed_public ?? 0) + 1; continue; } // 公開ユーザーの返信にだけ付く → 公開・引用可能の確認ができないものは使わない
      if (c.own && r.username.toLowerCase() === c.own.toLowerCase()) { rej.own = (rej.own ?? 0) + 1; continue; }
      if (cfg.skipAuthors.some((a) => a.toLowerCase() === r.username!.toLowerCase())) { rej.skip_author = (rej.skip_author ?? 0) + 1; continue; }
      const ts = r.timestamp ? Date.parse(r.timestamp) : NaN;
      if (!Number.isFinite(ts) || now.getTime() - ts > 24 * 3600_000) { rej.old = (rej.old ?? 0) + 1; continue; }
      if (QUOTE_REPLY_EXCLUDE.test(r.text) || skipText.some((re) => re.test(r.text!))) { rej.sensitive_or_critical = (rej.sensitive_or_critical ?? 0) + 1; continue; }
      if (isDirectQuestion(r.text)) { rej.question_is_for_reply = (rej.question_is_for_reply ?? 0) + 1; continue; } // 質問は返信の担当。重複させない
      if (await alreadyEngaged(c, r.id)) { rej.already_engaged = (rej.already_engaged ?? 0) + 1; continue; }
      if (await recentlyEngaged(c, r.username)) { rej.author_cooldown = (rej.author_cooldown ?? 0) + 1; continue; }
      const comp = await composeFor(c, 'quote', r.text);
      if (!comp.ok) { const k = `no_context:${comp.reason}`; rej[k] = (rej[k] ?? 0) + 1; continue; }
      return claimAndPost(c, 'engage_qreply', 'quote', r.id, r.username, r.permalink, { id: comp.tipId!, text: comp.text! }, `source=own_reply post=${m.remote_id.slice(0, 4)}…`);
    }
  }
  if (mine.length && !readable) return { ...base, action: 'noop', detail: `all_posts_unreadable skipped=${unreadable}` };
  return { ...base, action: 'noop', detail: `no_target ${JSON.stringify(rej)} skipped_unreadable=${unreadable}` };
}

async function tryReply(c: Ctx): Promise<EngageAction | null> {
  const { env, now, deps, product, token } = c; const base = { productId: product.id };
  const since = new Date(now.getTime() - 3 * 86400_000).toISOString();
  const mine = (await env.DB.prepare("SELECT remote_id FROM post_log WHERE platform = 'threads' AND mode = 'live' AND status = 'posted' AND remote_id IS NOT NULL AND created_at >= ? ORDER BY id DESC LIMIT 3").bind(since).all<{ remote_id: string }>()).results ?? [];
  const rej: Record<string, number> = {};
  let unreadable = 0, readable = 0;
  for (const m of mine) {
    let replies;
    try { replies = await readReplies(c, m.remote_id); } catch (e) {
      const msg = String((e as Error)?.message ?? e).split(token).join('***').slice(0, 300);
      if (isUnreadableObject(msg)) { // その投稿だけ記録して、次の投稿へ(権限エラーとは扱わない)
        unreadable++;
        const note = `engage_reply: post=${m.remote_id.slice(0, 4)}… 読めない投稿(400/100/33)`;
        const dup = await env.DB.prepare("SELECT 1 AS x FROM event_log WHERE kind = 'engage_post_skipped' AND detail = ? AND created_at >= ?").bind(note, new Date(now.getTime() - 24 * 3600_000).toISOString()).first(); // 同じ投稿の記録は、1日1回だけ
        if (!dup) await logEvent(env.DB, 'info', 'engage_post_skipped', note, now.toISOString());
        continue;
      }
      if (isPermissionError(msg)) { await onPermissionError(env, 'engage_reply', now, msg); return { ...base, action: 'noop', detail: `permission: ${msg}` }; }
      await setSetting(env.DB, 'halt:engage_reply', `${now.toISOString()} hard: ${msg}`, now.toISOString());
      await logEvent(env.DB, 'error', 'engage_halted', `engage_reply: ${msg}`, now.toISOString());
      return { ...base, action: 'noop', detail: `replies_error: ${msg}` };
    }
    readable++;
    await onRecovered(env, 'engage_reply', now.toISOString());
    for (const r of replies) {
      if (!r.id || !r.text) { rej.no_text = (rej.no_text ?? 0) + 1; continue; }
      if (c.own && (r.username ?? '').toLowerCase() === c.own.toLowerCase()) { rej.own = (rej.own ?? 0) + 1; continue; }
      const ts = r.timestamp ? Date.parse(r.timestamp) : NaN;
      if (!Number.isFinite(ts) || now.getTime() - ts > 24 * 3600_000) { rej.old = (rej.old ?? 0) + 1; continue; }
      if (await alreadyEngaged(c, r.id)) { rej.already_engaged = (rej.already_engaged ?? 0) + 1; continue; }
      if (await recentlyEngaged(c, r.username)) { rej.author_cooldown = (rej.author_cooldown ?? 0) + 1; continue; }
      const comp = await composeFor(c, 'reply', r.text);
      if (!comp.ok) { const k = `no_context:${comp.reason}`; rej[k] = (rej[k] ?? 0) + 1; continue; }
      return claimAndPost(c, 'engage_reply', 'reply', r.id, r.username, undefined, { id: comp.tipId!, text: comp.text! }, `to_own_post=${m.remote_id}`);
    }
  }
  if (mine.length && !readable) return { ...base, action: 'noop', detail: `all_posts_unreadable skipped=${unreadable}` };
  return { ...base, action: 'noop', detail: `no_target ${JSON.stringify(rej)} skipped_unreadable=${unreadable}` };
}
