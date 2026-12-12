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

/** トピックタグとして使える文字列か(1〜50文字・ピリオドとアンパサンドは不可)。 */
export function validTopicTag(t: string | undefined): t is string {
  return !!t && [...t].length >= 1 && [...t].length <= 50 && !/[.&]/.test(t);
}

export async function publishThreads(a: { token: string; userId: string; text: string; topicTag?: string; onTagRejected?: (msg: string) => void }, deps: Deps): Promise<string> {
  const form = (o: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });
  const url = `${THREADS_BASE}/${a.userId}/threads`;
  const base = { media_type: 'TEXT', text: a.text, access_token: a.token };
  let c: Record<string, any>;
  if (validTopicTag(a.topicTag)) {
    try {
      c = await graph(deps, url, form({ ...base, topic_tag: a.topicTag }), a.token);
    } catch (e) {
      // タグが原因で、コンテナの作成が断られたときだけ、タグなしで1回つくり直す。コンテナの作成は、まだ公開ではない(何も投稿されていない)ので、二重投稿にならない。
      if (!(e instanceof PlatformError) || !/^threads_http_4\d\d:/.test(e.message)) throw e;
      a.onTagRejected?.(e.message);
      c = await graph(deps, url, form(base), a.token);
    }
  } else {
    c = await graph(deps, url, form(base), a.token);
  }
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
