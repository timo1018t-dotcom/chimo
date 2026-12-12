// Threads API(Meta)。手順: 1) メディアコンテナ作成 → 約30秒待つ → 2) 公開。
// 失敗しても再試行しない(呼び出し側が停止する)。トークンをエラー文に含めない。
import type { Deps } from '../types.ts';

export const THREADS_BASE = 'https://graph.threads.com/v1.0';
export const THREADS_PUBLISH_WAIT_MS = 30_000;

export class PlatformError extends Error {}

export function scrub(msg: string, secrets: (string | undefined)[]): string {
  let m = msg;
  for (const s of secrets) if (s && s.length >= 8) m = m.split(s).join('***');
  return m.slice(0, 500);
}

async function graph(deps: Deps, url: string, init: RequestInit, token: string): Promise<Record<string, any>> {
  let res: Response;
  try { res = await deps.fetch(url, init); } catch (e) { throw new PlatformError(scrub(`network: ${(e as Error).message}`, [token])); }
  let body: any = null;
  try { body = await res.json(); } catch { /* 本文なし */ }
  if (!res.ok || body?.error) {
    const err = body?.error;
    throw new PlatformError(scrub(`threads_http_${res.status}: ${err?.message ?? 'unknown'} (code ${err?.code ?? '-'}, subcode ${err?.error_subcode ?? '-'})`, [token]));
  }
  return body ?? {};
}

export async function fetchThreadsUserId(token: string, deps: Deps): Promise<string> {
  const body = await graph(deps, `${THREADS_BASE}/me?fields=id&access_token=${encodeURIComponent(token)}`, { method: 'GET' }, token);
  if (!body.id) throw new PlatformError('threads_me_no_id');
  return String(body.id);
}

export async function publishThreads(a: { token: string; userId: string; text: string }, deps: Deps): Promise<string> {
  const form = (o: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });
  const c = await graph(deps, `${THREADS_BASE}/${a.userId}/threads`, form({ media_type: 'TEXT', text: a.text, access_token: a.token }), a.token);
  if (!c.id) throw new PlatformError('threads_container_no_id');
  await deps.sleep(THREADS_PUBLISH_WAIT_MS);
  const p = await graph(deps, `${THREADS_BASE}/${a.userId}/threads_publish`, form({ creation_id: String(c.id), access_token: a.token }), a.token);
  if (!p.id) throw new PlatformError('threads_publish_no_id');
  return String(p.id);
}

/** 長期トークンの更新。取得から24時間以上たち、期限内であること。新しいトークンと有効秒数を返す。 */
export async function refreshThreadsToken(token: string, deps: Deps): Promise<{ token: string; expiresInSec: number }> {
  const body = await graph(deps, `https://graph.threads.com/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(token)}`, { method: 'GET' }, token);
  if (!body.access_token) throw new PlatformError('threads_refresh_no_token');
  return { token: String(body.access_token), expiresInSec: Number(body.expires_in) || 60 * 86400 };
}
