// 実行の中心。Cron(15分ごと)から呼ばれ、「その日の投稿枠」が来ていれば、承認済みの文面を1つ選んで投稿する(ドライランなら記録だけ)。
//
// 安全策(順に効く):
//  1. 停止スイッチ: FORCE_HALT / D1 の halt:* / halt:<platform>。失敗時は自動で halt:<platform> が入る。
//  2. 二重の鍵: 実投稿は DRY_RUN="false" かつ D1 の live_ack="yes" のときだけ。
//  3. 1日の上限(HARD_MAX_POSTS_PER_DAY=12)と最短間隔。
//  4. 承認済み(ハッシュ一致)の文面だけ。投稿直前にもリンターをもう一度かける。
//  5. 同じ文面はクールダウン中は再投稿しない。尽きたら投稿しない(再投稿で埋めない)。
//  6. 失敗しても再試行しない。停止して記録する。枠は DB の一意制約で1回だけ。
import type { Deps, Env, Mode, Platform, ProductConfig, PlatformPolicy } from './types.ts';
import { checkCandidate, hasLink, isAvailableOn, isSeasonal, pickPost, textSimilarity } from './bank.ts';
import { runEngage } from './engage.ts';
import { angleWeights, weeklyReview } from './metrics.ts';
import { reconcileBuffer } from './reconcile.ts';
import { CATCHUP_MS, HARD_MAX_POSTS_PER_DAY, planDay, type Slot } from './planner.ts';
import { PRODUCTS } from './products.ts';
import { bankIdsOnDate, recentTexts, claimSlot, countOnDate, finishSlot, getHistory, getSetting, lastUsedAtMs, logEvent, setSetting, slotExists, type SlotRef } from './store.ts';
import { jstDateString } from './text.ts';
import { fetchThreadsUserId, publishThreads, PlatformError, scrub } from './adapters/threads.ts';
import { publishX } from './adapters/x.ts';
import { publishBuffer, ResultUnknownError } from './adapters/buffer.ts';
import { loadThreadsToken, type TokenState } from './threadsToken.ts';

export type ActionKind = 'noop' | 'planned' | 'posted' | 'skipped' | 'failed';
export interface TickAction { productId: string; platform: Platform; slotKey?: string; action: ActionKind; detail?: string; text?: string }

/** 季節の文面(期間つき)を、1日に出してよい本数(日本時間・プラットフォームごと)。 */
export const SEASONAL_MAX_PER_DAY = 1;
/** 類似の連投を避ける: 直近 N 本の本文と、2文字組の重なりがこの値以上の文面は、選ばない。 */
export const SIMILAR_LOOKBACK = 8;
export const SIMILAR_THRESHOLD = 0.5;

export const LIVE_CONFIRM_PHRASE = 'I_APPROVE_LIVE_POSTING';

export function defaultDeps(): Deps {
  return { fetch: (i, init) => fetch(i, init), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), rng: Math.random };
}

export function enabledPlatforms(env: Env): Platform[] {
  const list = (env.PLATFORMS ?? 'threads').split(',').map((s) => s.trim().toLowerCase());
  return (['threads', 'x'] as Platform[]).filter((p) => list.includes(p));
}

/** X の投稿経路。"buffer" と書いたときだけ Buffer。それ以外は直接API(これまでの動作)。 */
export function xBackend(env: Env): 'buffer' | 'direct' {
  return (env.X_BACKEND ?? '').trim().toLowerCase() === 'buffer' ? 'buffer' : 'direct';
}
export function hasDirectXCreds(env: Env): boolean {
  return !!(env.X_CONSUMER_KEY || env.X_CONSUMER_SECRET || env.X_ACCESS_TOKEN || env.X_ACCESS_SECRET);
}

export async function modeOf(env: Env): Promise<Mode> {
  if (env.DRY_RUN === 'false' && (await getSetting(env.DB, 'live_ack')) === 'yes') return 'live';
  return 'dry_run';
}

export async function haltReason(env: Env, platform: Platform): Promise<string | null> {
  if (env.FORCE_HALT === 'true') return 'FORCE_HALT=true';
  const all = await getSetting(env.DB, 'halt:*');
  if (all) return `halt:* ${all}`;
  const p = await getSetting(env.DB, `halt:${platform}`);
  if (p) return `halt:${platform} ${p}`;
  return null;
}

export async function haltPlatform(env: Env, platform: Platform | '*', reason: string, nowIso: string): Promise<void> {
  await setSetting(env.DB, `halt:${platform}`, `${nowIso} ${reason}`.slice(0, 300), nowIso);
  await logEvent(env.DB, 'error', 'halted', `${platform}: ${reason}`, nowIso);
}

export async function runTick(env: Env, opts: { now?: Date; deps?: Deps; products?: ProductConfig[] } = {}): Promise<TickAction[]> {
  const now = opts.now ?? new Date();
  const deps = opts.deps ?? defaultDeps();
  const products = opts.products ?? PRODUCTS;
  const globalMode = await modeOf(env);
  const dryOnly = (env.DRYRUN_PLATFORMS ?? 'x').split(',').map((v) => v.trim().toLowerCase());
  const dateStr = jstDateString(now);
  const out: TickAction[] = [];

  // Buffer のタイムアウト(結果不明)の自動照合。停止中でも行う。失敗しても、通常の処理は続ける。
  if (enabledPlatforms(env).includes('x')) {
    try { await reconcileBuffer(env, now, deps); } catch (e) { await logEvent(env.DB, 'warn', 'reconcile_error', String((e as Error)?.message ?? e).slice(0, 300), now.toISOString()); }
  }

  // Threads のトークンの取り込み・更新は、ドライランでも毎回行う(投稿ではなく保守。失敗は event_log に記録)。
  let tokenState: TokenState | undefined;
  if (enabledPlatforms(env).includes('threads') && !(await haltReason(env, 'threads'))) {
    try { tokenState = await loadThreadsToken(env, now, deps); } catch (e) { await logEvent(env.DB, 'error', 'token_maintenance_error', String((e as Error)?.message ?? e).slice(0, 300), now.toISOString()); }
  }

  for (const platform of enabledPlatforms(env)) {
    const halt = await haltReason(env, platform);
    // DRYRUN_PLATFORMS に入っているプラットフォームは、全体が実投稿でも、常にドライラン(= 手動投稿用の「今日の文面」を記録するだけ)。
    const mode: Mode = globalMode === 'live' && dryOnly.includes(platform) ? 'dry_run' : globalMode;
    for (const product of products) {
      const policy = product.platforms[platform];
      if (!policy) continue;
      if (halt) { out.push({ productId: product.id, platform, action: 'noop', detail: `halted: ${halt}` }); continue; }
      const slots = planDay(product.id, platform, dateStr, policy);
      for (const slot of slots) {
        const ref: SlotRef = { productId: product.id, platform, slotKey: slot.key, mode };
        if (await slotExists(env.DB, ref)) continue;
        if (now.getTime() < slot.atMs) break;
        if (now.getTime() - slot.atMs > CATCHUP_MS) {
          await claimSlot(env.DB, ref, { createdAt: now.toISOString(), bankId: '-', status: 'skipped', detail: 'missed: 枠の時刻から3時間以上過ぎた' });
          out.push({ productId: product.id, platform, slotKey: slot.key, action: 'skipped', detail: 'missed' });
          continue;
        }
        out.push(await handleSlot(env, now, deps, product, platform, policy, slot, ref, tokenState));
        break; // 1回の起動で、1プラットフォームにつき1投稿まで
      }
    }
  }
  // 週に1回、成果を集めて、訴求の配分を見直す(実投稿モードのときだけ。失敗しても、通常の処理には影響しない)。
  if (globalMode === 'live') {
    try { await weeklyReview(env, now, deps, products, tokenState?.status === 'ok' ? tokenState.token : undefined); } catch (e) { await logEvent(env.DB, 'warn', 'weekly_review_error', String((e as Error)?.message ?? e).slice(0, 300), now.toISOString()); }
  }

  // 引用・返信(engage): Threads が有効で、止まっていないときだけ。失敗しても、通常の投稿には影響させない(engage だけが止まる)。
  if (enabledPlatforms(env).includes('threads')) {
    for (const product of products) {
      if (!product.engage?.enabled) continue;
      try {
        const r = await runEngage(env, now, deps, product, globalMode, tokenState?.status === 'ok' ? tokenState.token : undefined);
        if (r && r.action !== 'noop') out.push({ productId: product.id, platform: 'threads', slotKey: `engage:${r.targetId}`, action: r.action as ActionKind, detail: `${r.kind} ${r.detail ?? ''}`.trim(), text: r.text });
      } catch (e) { await logEvent(env.DB, 'error', 'engage_error', String((e as Error)?.message ?? e).slice(0, 300), now.toISOString()); }
    }
  }
  return out;
}

async function skip(env: Env, now: Date, ref: SlotRef, reason: string): Promise<TickAction> {
  await claimSlot(env.DB, ref, { createdAt: now.toISOString(), bankId: '-', status: 'skipped', detail: reason });
  return { productId: ref.productId, platform: ref.platform, slotKey: ref.slotKey, action: 'skipped', detail: reason };
}

async function handleSlot(env: Env, now: Date, deps: Deps, product: ProductConfig, platform: Platform, policy: PlatformPolicy, slot: Slot, ref: SlotRef, tokenState?: TokenState): Promise<TickAction> {
  const mode = ref.mode;
  const nowIso = now.toISOString();
  const dateStr = slot.key.slice(0, 10);
  const base = { productId: product.id, platform, slotKey: slot.key };

  if ((await countOnDate(env.DB, platform, mode, dateStr)) >= HARD_MAX_POSTS_PER_DAY) return skip(env, now, ref, 'daily_cap');
  const last = await lastUsedAtMs(env.DB, platform, mode);
  if (last !== null && now.getTime() - last < policy.minIntervalHours * 3600_000) {
    return { ...base, action: 'noop', detail: 'min_interval: まだ間隔があいていない(枠は消費しない)' };
  }

  // 選び方: 対象のプラットフォームの文面から、クールダウン・切り口・ゆらぎで1つ選ぶ → その1本だけ、承認とリンター(雛形と置き換え後)を確認する。
  // 落ちたら外して選び直す。(無料枠の CPU 上限 10ms に収めるため、全文面を毎回検査しない)
  const allowUnapproved = mode === 'dry_run' && env.PREVIEW_UNAPPROVED === 'true';
  const hist = await getHistory(env.DB, product.id, platform, mode);
  const lastAngle = hist.lastBankId ? product.bank.find((b) => b.id === hist.lastBankId)?.angle : undefined;
  const reasons: Record<string, number> = {};
  // 配信できる日(availability)の外の文面は、選ばない。季節の文面は、期間内なら通年の文面より先に選ぶ。
  const today = jstDateString(now);
  let pool = product.bank.filter((b) => !b.kind && b.platforms.includes(platform) && isAvailableOn(b, platform, today)).map((post) => ({ post }));
  // 1日の上限: 季節の文面は1本まで。リンクつきの宣伝は、設定の本数まで(超えたら、リンクなしの文面だけ)。
  const todays = (await bankIdsOnDate(env.DB, platform, mode, dateStr)).map((id) => product.bank.find((b) => b.id === id)).filter((b): b is (typeof product.bank)[number] => !!b);
  if (todays.filter((b) => isSeasonal(b, platform)).length >= SEASONAL_MAX_PER_DAY) pool = pool.filter((x) => !isSeasonal(x.post, platform));
  if (policy.maxLinkPostsPerDay !== undefined && todays.filter((b) => hasLink(b)).length >= policy.maxLinkPostsPerDay) pool = pool.filter((x) => !hasLink(x.post));
  // リンクなしの通常投稿(速報を含む)は、設定の本数まで。超えたら、リンクつきの宣伝だけ(それも上限まで)。
  if (policy.maxNormalPostsPerDay !== undefined && todays.filter((b) => !hasLink(b)).length >= policy.maxNormalPostsPerDay) pool = pool.filter((x) => hasLink(x.post));
  const recent = await recentTexts(env.DB, platform, mode, SIMILAR_LOOKBACK);
  // 質問で終わる投稿を続けない(毎回質問や解説で終えない)
  const lastEndsQ = recent[0] ? /[?？]\s*$/.test(recent[0].trim()) : false;
  const weights = await angleWeights(env.DB, platform);
  let picked: { post: (typeof product.bank)[number]; text: string; linkIsPlaceholder: boolean } | null = null;
  while (pool.length) {
    const coolDays = policy.cooldownDays ?? product.cooldownDays;
    const seasonal = pool.filter((x) => isSeasonal(x.post, platform));
    const cand = (seasonal.length ? pickPost(seasonal, hist.map, lastAngle, now.getTime(), coolDays, deps.rng, weights) : null)
      ?? pickPost(pool, hist.map, lastAngle, now.getTime(), coolDays, deps.rng, weights);
    if (!cand) break;
    const c = await checkCandidate(cand.post, platform, product, { allowUnapproved, allowPlaceholderLink: mode === 'dry_run' });
    if (c.ok && lastEndsQ && /[?？]\s*$/.test(c.text!.trim())) { reasons.question_streak = (reasons.question_streak ?? 0) + 1; pool = pool.filter((x) => x !== cand); continue; }
    if (c.ok && recent.some((t) => textSimilarity(t, c.text!) >= SIMILAR_THRESHOLD)) { reasons.similar = (reasons.similar ?? 0) + 1; pool = pool.filter((x) => x !== cand); continue; }
    if (c.ok) { picked = { post: cand.post, text: c.text!, linkIsPlaceholder: !!c.linkIsPlaceholder }; break; }
    reasons[c.reason!] = (reasons[c.reason!] ?? 0) + 1;
    pool = pool.filter((x) => x !== cand);
  }
  if (!picked) {
    if (Object.keys(reasons).length) return skip(env, now, ref, `no_candidates: ${JSON.stringify(reasons)}`);
    return skip(env, now, ref, `bank_exhausted: 使える文面がない(クールダウン${policy.cooldownDays ?? product.cooldownDays}日)。文面を足してください`);
  }

  const notes = [picked.linkIsPlaceholder ? 'link_placeholder' : '', allowUnapproved ? 'preview_unapproved' : ''].filter(Boolean).join(',');

  // ---- ドライラン: 記録だけ。外部には何も送らない ----
  if (mode === 'dry_run') {
    const ok = await claimSlot(env.DB, ref, { createdAt: nowIso, bankId: picked.post.id, status: 'planned', text: picked.text, detail: notes || undefined });
    return ok ? { ...base, action: 'planned', detail: picked.post.id + (notes ? ` (${notes})` : ''), text: picked.text } : { ...base, action: 'noop', detail: 'already_claimed' };
  }

  // ---- 実投稿 ----
  const fail = async (detail: string, haltIt: boolean): Promise<TickAction> => {
    await claimSlot(env.DB, ref, { createdAt: nowIso, bankId: picked.post.id, status: 'failed', text: picked.text, detail });
    if (haltIt) await haltPlatform(env, platform, detail, nowIso);
    return { ...base, action: 'failed', detail };
  };

  let bufferStatus: string | null = null;
  let publish: () => Promise<string>;
  let tagNote: string | null = null; // Threads: トピックタグが断られて、タグなしで投稿したときの記録
  if (platform === 'threads') {
    const tok = tokenState ?? (await loadThreadsToken(env, now, deps));
    if (tok.status !== 'ok' || !tok.token) return fail(`threads_token_${tok.status}`, true);
    let userId = env.THREADS_USER_ID ?? (await getSetting(env.DB, 'threads_user_id'));
    if (!userId) {
      try {
        userId = await fetchThreadsUserId(tok.token, deps);
        await setSetting(env.DB, 'threads_user_id', userId, nowIso);
      } catch (e) { return fail(scrub((e as Error).message, [tok.token]), true); }
    }
    const token = tok.token;
    const uid = userId;
    publish = () => publishThreads({ token, userId: uid, text: picked.text, topicTag: picked.post.topicTag ?? policy.topicTag, onTagRejected: (m) => { tagNote = `topic_tag_rejected: ${m}`.slice(0, 300); } }, deps);
  } else if (xBackend(env) === 'buffer') {
    // Buffer 経由。X の直接API の資格情報が1つでも入っていたら、どちらを使うか分からないので、投稿しない(排他)。
    if (hasDirectXCreds(env)) return fail('x_backend_conflict: Buffer と X の直接API の両方が設定されている', true);
    const { BUFFER_API_TOKEN: token, BUFFER_CHANNEL_ID: channelId } = env;
    if (!token || !channelId) return fail('buffer_credentials_missing', true);
    publish = async () => {
      const r = await publishBuffer({ creds: { token, channelId }, text: picked.text }, deps);
      bufferStatus = r.status;
      return r.id;
    };
  } else {
    const { X_CONSUMER_KEY: ck, X_CONSUMER_SECRET: cs, X_ACCESS_TOKEN: at, X_ACCESS_SECRET: as } = env;
    if (!ck || !cs || !at || !as) return fail('x_credentials_missing', true);
    publish = () => publishX({ creds: { consumerKey: ck, consumerSecret: cs, accessToken: at, accessSecret: as }, text: picked.text, nowMs: now.getTime() }, deps);
  }

  // 枠を先に「投稿中」で確保する(落ちても二重投稿にならない。再試行もしない)
  const claimed = await claimSlot(env.DB, ref, { createdAt: nowIso, bankId: picked.post.id, status: 'posting', text: picked.text });
  if (!claimed) return { ...base, action: 'noop', detail: 'already_claimed' };
  try {
    const remoteId = await publish();
    if (tagNote) await logEvent(env.DB, 'warn', 'topic_tag_rejected', `${platform}: ${tagNote}`, nowIso);
    await finishSlot(env.DB, ref, 'posted', remoteId, bufferStatus ? `buffer_status=${bufferStatus}` : tagNote);
    return { ...base, action: 'posted', detail: picked.post.id, text: picked.text };
  } catch (e) {
    if (e instanceof ResultUnknownError) {
      // 送ったかどうか分からない。枠は「投稿中」のまま残す(再送しない。/status の stuck_posting_rows に出る)。停止して、人が Buffer の画面で確かめる。
      const um = `result_unknown: ${e.message}`.slice(0, 500);
      await logEvent(env.DB, 'error', 'result_unknown', `${platform} ${ref.slotKey}: ${um}`, nowIso);
      await haltPlatform(env, platform, um, nowIso);
      return { ...base, action: 'failed', detail: um };
    }
    const msg = (e instanceof PlatformError ? e.message : scrub(String((e as Error)?.message ?? e), [])).slice(0, 500);
    await finishSlot(env.DB, ref, 'failed', null, msg);
    await haltPlatform(env, platform, msg, nowIso);
    return { ...base, action: 'failed', detail: msg };
  }
}
