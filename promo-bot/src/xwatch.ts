// X 監視(@mimi_mello_ だけ)→ 新着をきっかけに、独自の「購入攻略の一言」を Threads に出す。
// 公式API(X API v2・読み取り)で約2分ごとに確認する。読み取り用の Bearer トークン(X_BEARER_TOKEN)が無いうちは「接続待ち」で、何もしない(費用・権限は足さない)。
// 決まり(送信の直前に、毎回、再判定する):
//  - 初回は「基準」を記録するだけ(過去分のバックフィル禁止)。
//  - 元の投稿から15分以内だけ。古いものは捨てる(古い速報は出さない)。
//  - 同じ投稿IDは1回だけ(DBの一意制約)。
//  - 販売(日本時間12時)の前後の時間帯が、元の投稿の時刻・今の時刻・文面の想定の3つで一致しているときだけ。
//  - 文面は、事前に作った速報用の文面だけ(転載・言い換え・他人の体験の流用はしない。元の本文は、近すぎないかの検査にだけ使い、投稿には一切使わない)。
//  - 通常のリンクなし投稿の1日の上限(速報を含む)、直前の投稿との間隔、安全検査・承認を満たすこと。
import { checkCandidate, pickPost, textSimilarity, hasLink } from './bank.ts';
import { haltReason, modeOf } from './engine.ts';
import { publishThreads } from './adapters/threads.ts';
import { claimSlot, finishSlot, getHistory, bankIdsOnDate, getSetting, lastUsedAtMs, logEvent, recentTexts, setSetting, deleteSetting } from './store.ts';
import { PRODUCTS } from './products.ts';
import { loadThreadsToken } from './threadsToken.ts';
import { jstDateString, JST_OFFSET_MS } from './text.ts';
import { SIMILAR_LOOKBACK, SIMILAR_THRESHOLD } from './engine.ts';
import type { Deps, Env, ProductConfig } from './types.ts';

export const XWATCH_CRON = '*/2 * * * *';
export const WATCH_USERNAME = 'mimi_mello_';
export const MAX_SOURCE_AGE_MS = 15 * 60_000;
export const MIN_GAP_MS = 30 * 60_000;
export const SOURCE_SIMILARITY_MAX = 0.3;
const X_API = 'https://api.x.com/2';

export type Phase = 'before' | 'after' | 'other';
/** 販売(毎日12時・日本時間)の前後。前: 11:00〜11:59 / 後: 12:00〜13:29 / それ以外: other。 */
export function salePhase(ms: number): Phase {
  const j = new Date(ms + JST_OFFSET_MS);
  const m = j.getUTCHours() * 60 + j.getUTCMinutes();
  if (m >= 11 * 60 && m < 12 * 60) return 'before';
  if (m >= 12 * 60 && m < 13 * 60 + 30) return 'after';
  return 'other';
}

export interface WatchTweet { id: string; text: string; createdMs: number }
export interface WatchResult { status: 'awaiting_connection' | 'halted' | 'paused' | 'baseline' | 'idle' | 'error' | 'processed'; detail?: string; decisions?: Record<string, string> }

const gt = (a: string, b: string) => { try { return BigInt(a) > BigInt(b); } catch { return a > b; } };

async function xGet(env: Env, deps: Deps, path: string): Promise<{ http: number; body: any }> {
  try {
    const res = await deps.fetch(`${X_API}${path}`, { method: 'GET', headers: { authorization: `Bearer ${env.X_BEARER_TOKEN}` }, signal: AbortSignal.timeout(10_000) });
    return { http: res.status, body: await res.json().catch(() => null) };
  } catch (e) { return { http: 0, body: { detail: String((e as Error)?.message ?? e).split(env.X_BEARER_TOKEN ?? '\u0000').join('***').slice(0, 120) } }; }
}

export async function runXWatchTick(env: Env, now: Date, deps?: Deps, products: ProductConfig[] = PRODUCTS, opts: { nowAtSend?: () => Date } = {}): Promise<WatchResult> {
  const d: Deps = deps ?? { fetch: (i, init) => fetch(i, init), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), rng: Math.random };
  return runXWatch(env, now, d, products, opts);
}

export async function runXWatch(env: Env, now: Date, deps: Deps, products: ProductConfig[], opts: { nowAtSend?: () => Date } = {}): Promise<WatchResult> {
  if (!env.X_BEARER_TOKEN) return { status: 'awaiting_connection', detail: 'X_BEARER_TOKEN 未設定(X の読み取り用の接続がない)' }; // DB も外部も触らない
  const nowIso = now.toISOString();
  if (env.FORCE_HALT === 'true' || (await getSetting(env.DB, 'halt:*')) || (await getSetting(env.DB, 'halt:threads')) || (await getSetting(env.DB, 'halt:xwatch'))) return { status: 'halted' };
  const pause = await getSetting(env.DB, 'xwatch_pause_until');
  if (pause && Date.parse(pause) > now.getTime()) return { status: 'paused' };
  const pauseFor = async (ms: number, why: string) => { await setSetting(env.DB, 'xwatch_pause_until', new Date(now.getTime() + ms).toISOString(), nowIso); await logEvent(env.DB, 'warn', 'xwatch_error', why.slice(0, 300), nowIso); return { status: 'error' as const, detail: why }; };

  let uid = await getSetting(env.DB, 'xwatch_user_id');
  if (!uid) {
    const r = await xGet(env, deps, `/users/by/username/${WATCH_USERNAME}`);
    if (r.http === 429) return pauseFor(15 * 60_000, 'x_rate_limited(user lookup)');
    if (r.http === 401 || r.http === 403) return pauseFor(6 * 3600_000, `x_unauthorized_${r.http}: 読み取りの権限がない(接続待ち)`);
    if (r.http !== 200 || !r.body?.data?.id) return pauseFor(5 * 60_000, `x_user_lookup_http_${r.http}`);
    uid = String(r.body.data.id);
    await setSetting(env.DB, 'xwatch_user_id', uid, nowIso);
  }
  const last = await getSetting(env.DB, 'xwatch_last_id');
  const q = `/users/${uid}/tweets?max_results=5&tweet.fields=created_at&exclude=retweets,replies${last && last !== '0' ? `&since_id=${last}` : ''}`;
  const r = await xGet(env, deps, q);
  if (r.http === 429) return pauseFor(15 * 60_000, 'x_rate_limited');
  if (r.http === 401 || r.http === 403) return pauseFor(6 * 3600_000, `x_unauthorized_${r.http}: 読み取りの権限がない(接続待ち)`);
  if (r.http !== 200) return pauseFor(5 * 60_000, `x_timeline_http_${r.http}`);
  const tweets: WatchTweet[] = ((r.body?.data ?? []) as any[])
    .filter((t) => t?.id && typeof t.text === 'string')
    .map((t) => ({ id: String(t.id), text: String(t.text), createdMs: Date.parse(t.created_at) }))
    .sort((a, b) => (gt(a.id, b.id) ? 1 : -1));
  if (last === null) { // 初回: 基準だけ記録する(バックフィル禁止)
    const newest = tweets.length ? tweets[tweets.length - 1].id : '0';
    await setSetting(env.DB, 'xwatch_last_id', newest, nowIso);
    await logEvent(env.DB, 'info', 'xwatch_baseline', `基準を記録(過去分は出さない) newest=${newest}`, nowIso);
    return { status: 'baseline' };
  }
  if (!tweets.length) return { status: 'idle' };
  const decisions: Record<string, string> = {};
  let newest = last;
  for (const t of tweets) {
    if (gt(t.id, newest)) newest = t.id;
    const ins = await env.DB.prepare('INSERT OR IGNORE INTO xwatch_log (tweet_id, seen_at, created_at, decision) VALUES (?, ?, ?, ?)').bind(t.id, nowIso, Number.isFinite(t.createdMs) ? new Date(t.createdMs).toISOString() : null, 'pending').run();
    if (!ins.meta?.changes) { decisions[t.id] = 'duplicate'; continue; }
    const dec = await reactTo(env, now, deps, products, t, opts.nowAtSend);
    await env.DB.prepare('UPDATE xwatch_log SET decision = ?, bank_id = ?, detail = ? WHERE tweet_id = ?').bind(dec.decision, dec.bankId ?? null, dec.detail ?? null, t.id).run();
    decisions[t.id] = dec.decision;
  }
  await setSetting(env.DB, 'xwatch_last_id', newest, nowIso);
  return { status: 'processed', decisions };
}

/** 1件の新着に対する判断と、(通れば)投稿。送信の直前に、鮮度・時間帯・上限・間隔を、もう一度判定する。 */
async function reactTo(env: Env, now: Date, deps: Deps, products: ProductConfig[], t: WatchTweet, nowAtSend?: () => Date): Promise<{ decision: string; bankId?: string; detail?: string }> {
  const discard = (why: string, detail?: string) => ({ decision: `discarded:${why}`, detail });
  const product = products.find((p) => p.platforms.threads && p.bank.some((b) => b.kind === 'react'));
  const policy = product?.platforms.threads;
  if (!product || !policy) return discard('no_reaction_bank');
  if (!Number.isFinite(t.createdMs)) return discard('no_timestamp');
  const age = now.getTime() - t.createdMs;
  if (age < 0 || age > MAX_SOURCE_AGE_MS) return discard('stale', `age_ms=${age}`);
  const phaseNow = salePhase(now.getTime());
  const phaseSrc = salePhase(t.createdMs);
  if (phaseNow !== phaseSrc) return discard('phase_mismatch', `src=${phaseSrc} now=${phaseNow}`);
  const mode = await modeOf(env);
  const date = jstDateString(now);
  const todays = (await bankIdsOnDate(env.DB, 'threads', mode, date)).map((id) => product.bank.find((b) => b.id === id)).filter((b): b is NonNullable<typeof b> => !!b);
  if (policy.maxNormalPostsPerDay !== undefined && todays.filter((b) => !hasLink(b)).length >= policy.maxNormalPostsPerDay) return discard('normal_cap');
  const lastAt = await lastUsedAtMs(env.DB, 'threads', mode);
  if (lastAt !== null && now.getTime() - lastAt < MIN_GAP_MS) return discard('too_soon');

  const hist = await getHistory(env.DB, product.id, 'threads', mode);
  const recent = await recentTexts(env.DB, 'threads', mode, SIMILAR_LOOKBACK);
  let pool = product.bank.filter((b) => b.kind === 'react' && b.platforms.includes('threads') && !b.disabled && (b.phase === 'any' || b.phase === phaseNow)).map((post) => ({ post }));
  let picked: { id: string; text: string } | null = null;
  while (pool.length) {
    const cand = pickPost(pool, hist.map, undefined, now.getTime(), 2, deps.rng);
    if (!cand) break;
    const c = await checkCandidate(cand.post, 'threads', product, { allowUnapproved: false, allowPlaceholderLink: false });
    if (c.ok && textSimilarity(c.text!, t.text) < SOURCE_SIMILARITY_MAX && !recent.some((x) => textSimilarity(x, c.text!) >= SIMILAR_THRESHOLD)) { picked = { id: cand.post.id, text: c.text! }; break; }
    pool = pool.filter((x) => x !== cand);
  }
  if (!picked) return discard('no_candidate');

  const slotRef = { productId: product.id, platform: 'threads' as const, slotKey: `${date}#r:${t.id}`, mode };
  if (mode === 'dry_run') {
    await claimSlot(env.DB, slotRef, { createdAt: now.toISOString(), bankId: picked.id, status: 'planned', text: picked.text, detail: 'xwatch' });
    return { decision: 'planned', bankId: picked.id };
  }
  const tok = await loadThreadsToken(env, now, deps);
  const userId = env.THREADS_USER_ID ?? (await getSetting(env.DB, 'threads_user_id'));
  if (tok.status !== 'ok' || !tok.token || !userId) return discard('threads_not_ready', tok.status);
  // 送信の直前の再判定(時刻は、このときの本当の時刻)
  const sendNow = (nowAtSend ?? (() => new Date()))();
  if (sendNow.getTime() - t.createdMs > MAX_SOURCE_AGE_MS) return discard('stale_at_send');
  if (salePhase(sendNow.getTime()) !== phaseSrc) return discard('phase_mismatch_at_send');
  if (await haltReason(env, 'threads')) return discard('halted_at_send');
  if (!(await claimSlot(env.DB, slotRef, { createdAt: sendNow.toISOString(), bankId: picked.id, status: 'posting', text: picked.text, detail: 'xwatch' }))) return discard('already_claimed');
  try {
    const remote = await publishThreads({ token: tok.token, userId, text: picked.text, topicTag: policy.topicTag }, deps);
    await finishSlot(env.DB, slotRef, 'posted', remote, 'xwatch');
    return { decision: 'posted', bankId: picked.id };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).split(tok.token).join('***').slice(0, 300);
    await finishSlot(env.DB, slotRef, 'failed', null, msg);
    await setSetting(env.DB, 'halt:xwatch', `${sendNow.toISOString()} ${msg}`, sendNow.toISOString()); // この機能だけ止める(通常の投稿は続ける)
    await logEvent(env.DB, 'error', 'xwatch_halted', msg, sendNow.toISOString());
    return { decision: 'failed', bankId: picked.id, detail: msg };
  }
}

export async function xwatchStatus(env: Env): Promise<Record<string, unknown>> {
  return {
    connected: !!env.X_BEARER_TOKEN,
    status: env.X_BEARER_TOKEN ? 'configured' : 'awaiting_connection',
    watch: `@${WATCH_USERNAME}`,
    halted: await getSetting(env.DB, 'halt:xwatch'),
    pause_until: await getSetting(env.DB, 'xwatch_pause_until'),
    last_id: await getSetting(env.DB, 'xwatch_last_id'),
    recent: (await env.DB.prepare('SELECT tweet_id, seen_at, decision, bank_id FROM xwatch_log ORDER BY rowid DESC LIMIT 10').all()).results,
  };
}
