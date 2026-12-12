// Threads 長期トークン(約60日)の保管と更新。Worker は secret を書き換えられないため、D1 の settings に保管する。
// secret THREADS_TOKEN は「初期値」: 値が変わったとき(所有者が再認可したとき)だけ D1 に取り込む。
import type { Deps, Env } from './types.ts';
import { getSetting, logEvent, setSetting } from './store.ts';
import { refreshThreadsToken } from './adapters/threads.ts';
import { sha256Hex } from './text.ts';

export const REFRESH_EVERY_MS = 10 * 86400_000;
export const MIN_TOKEN_AGE_MS = 24 * 3600_000;
const DEFAULT_LIFETIME_MS = 60 * 86400_000;

export type TokenStatus = 'ok' | 'missing' | 'expired';
export interface TokenState { status: TokenStatus; token?: string; expiresAtMs?: number; refreshedAtMs?: number }

export async function loadThreadsToken(env: Env, now: Date, deps: Deps): Promise<TokenState> {
  const db = env.DB;
  const nowIso = now.toISOString();
  if (env.THREADS_TOKEN) {
    const h = await sha256Hex(env.THREADS_TOKEN);
    if (h !== (await getSetting(db, 'threads_token_boot'))) {
      await setSetting(db, 'threads_token', env.THREADS_TOKEN, nowIso);
      await setSetting(db, 'threads_token_boot', h, nowIso);
      await setSetting(db, 'threads_token_refreshed_at', nowIso, nowIso);
      // 取得した日が分からないので、取り込んだ日から60日(最長)と仮定。10日ごとの更新で必ず延びる。
      await setSetting(db, 'threads_token_expires_at', new Date(now.getTime() + DEFAULT_LIFETIME_MS).toISOString(), nowIso);
      await logEvent(db, 'info', 'token_bootstrapped', 'THREADS_TOKEN を D1 に取り込んだ', nowIso);
    }
  }
  let token = await getSetting(db, 'threads_token');
  if (!token) return { status: 'missing' };
  const refreshedAtMs = Date.parse((await getSetting(db, 'threads_token_refreshed_at')) ?? nowIso);
  let expiresAtMs = Date.parse((await getSetting(db, 'threads_token_expires_at')) ?? nowIso);
  if (now.getTime() >= expiresAtMs) return { status: 'expired', expiresAtMs, refreshedAtMs };

  const age = now.getTime() - refreshedAtMs;
  if (age >= REFRESH_EVERY_MS && age >= MIN_TOKEN_AGE_MS) {
    try {
      const r = await refreshThreadsToken(token, deps);
      token = r.token;
      expiresAtMs = now.getTime() + r.expiresInSec * 1000;
      await setSetting(db, 'threads_token', token, nowIso);
      await setSetting(db, 'threads_token_refreshed_at', nowIso, nowIso);
      await setSetting(db, 'threads_token_expires_at', new Date(expiresAtMs).toISOString(), nowIso);
      await logEvent(db, 'info', 'token_refreshed', `期限: ${new Date(expiresAtMs).toISOString()}`, nowIso);
      return { status: 'ok', token, expiresAtMs, refreshedAtMs: now.getTime() };
    } catch (e) {
      // 更新に失敗しても、期限内なら今回は使う。失敗は記録する(次の Cron で再び試す。投稿の再試行ではない)。
      await logEvent(db, 'error', 'token_refresh_failed', (e as Error).message, nowIso);
    }
  }
  return { status: 'ok', token, expiresAtMs, refreshedAtMs };
}
