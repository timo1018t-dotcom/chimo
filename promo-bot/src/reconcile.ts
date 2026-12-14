// Buffer のタイムアウト(結果不明)の自動照合。投稿中のまま残った X の枠を、Buffer の投稿一覧と照らす。
//  - 同じ本文の投稿が見つかれば「送信済み」と記録する(再送しない)。
//  - 見つからないまま3時間たったら「確認できなかった」と記録する(文面は使ったことにして、続けて出さない。再送しない)。
//  - 結果が決まったら、その枠が原因の停止(result_unknown)だけを解除する。Buffer の API が答えないときは、何も変えない。
// 公式: https://developers.buffer.com/reference.html の posts クエリ(organizationId 必須・channelIds で絞る)。
import type { Deps, Env } from './types.ts';
import { BUFFER_ENDPOINT } from './adapters/buffer.ts';
import { deleteSetting, finishSlot, getSetting, logEvent, type SlotRef } from './store.ts';

export const RECONCILE_MIN_AGE_MS = 5 * 60_000;
export const RECONCILE_GIVE_UP_MS = 3 * 3600_000;

export interface BufferPostNode { id: string; text: string; status?: string; createdAt?: string; sentAt?: string; externalLink?: string | null; metrics?: { type?: string; name?: string; value?: number | null; unit?: string }[] | null }

async function gql(deps: Deps, token: string, query: string, variables: Record<string, unknown>): Promise<any> {
  const res = await deps.fetch(BUFFER_ENDPOINT, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(15_000) });
  const text = (await res.text()).split(token).join('***');
  let body: any; try { body = JSON.parse(text); } catch { throw new Error(`buffer_unreadable_${res.status}`); }
  if (!res.ok || body.errors) throw new Error(`buffer_query_failed_${res.status}: ${JSON.stringify(body.errors ?? '').slice(0, 200)}`);
  return body.data;
}

export async function bufferOrganizationId(deps: Deps, token: string): Promise<string> {
  const d = await gql(deps, token, 'query GetOrganizations { account { organizations { id } } }', {});
  const id = d?.account?.organizations?.[0]?.id;
  if (!id) throw new Error('buffer_no_organization');
  return String(id);
}

const POSTS_QUERY = (withMetrics: boolean) => `query GetPosts($input: PostsInput!, $first: Int) { posts(first: $first, input: $input) { edges { node { id text status createdAt sentAt externalLink${withMetrics ? ' metrics { type name value unit }' : ''} } } } }`;

/** チャンネルの、新しい順の投稿。sort の向きの書き方(desc / DESC)が分からないので、順に試す。 */
export async function listBufferPosts(deps: Deps, token: string, channelId: string, opts: { withMetrics?: boolean; first?: number } = {}): Promise<BufferPostNode[]> {
  const orgId = await bufferOrganizationId(deps, token);
  let lastErr: Error | null = null;
  for (const dir of ['desc', 'DESC']) {
    try {
      const d = await gql(deps, token, POSTS_QUERY(!!opts.withMetrics), { first: opts.first ?? 30, input: { organizationId: orgId, filter: { channelIds: [channelId] }, sort: [{ field: 'createdAt', direction: dir }] } });
      return (d?.posts?.edges ?? []).map((e: any) => e.node as BufferPostNode).filter(Boolean);
    } catch (e) { lastErr = e as Error; }
  }
  throw lastErr ?? new Error('buffer_posts_failed');
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

export async function reconcileBuffer(env: Env, now: Date, deps: Deps): Promise<{ resolved: number; pending: number } | null> {
  if (env.X_BACKEND !== 'buffer' || !env.BUFFER_API_TOKEN || !env.BUFFER_CHANNEL_ID) return null;
  const rows = (await env.DB.prepare("SELECT product_id, slot_key, bank_id, text, created_at FROM post_log WHERE platform = 'x' AND mode = 'live' AND status = 'posting'").all<{ product_id: string; slot_key: string; bank_id: string; text: string | null; created_at: string }>()).results ?? [];
  const due = rows.filter((r) => now.getTime() - Date.parse(r.created_at) >= RECONCILE_MIN_AGE_MS && r.text);
  if (!due.length) return null;
  const nowIso = now.toISOString();
  let nodes: BufferPostNode[];
  try { nodes = await listBufferPosts(deps, env.BUFFER_API_TOKEN, env.BUFFER_CHANNEL_ID); } catch (e) {
    await logEvent(env.DB, 'warn', 'reconcile_error', String((e as Error)?.message ?? e).slice(0, 300), nowIso);
    return { resolved: 0, pending: due.length };
  }
  let resolved = 0;
  for (const r of due) {
    const ref: SlotRef = { productId: r.product_id, platform: 'x', slotKey: r.slot_key, mode: 'live' };
    const since = Date.parse(r.created_at) - 10 * 60_000;
    const m = nodes.find((n) => norm(n.text ?? '') === norm(r.text!) && (!n.createdAt || Date.parse(n.createdAt) >= since));
    if (m) {
      const st = (m.status ?? '').toLowerCase();
      if (st === 'error') { await finishSlot(env.DB, ref, 'failed', null, `reconciled_buffer: status=error (投稿されていない) id=${m.id}`); }
      else { await finishSlot(env.DB, ref, 'posted', m.externalLink?.split('/').filter(Boolean).pop() ?? m.id, `reconciled_buffer id=${m.id} status=${st || '-'}`); }
      await logEvent(env.DB, 'info', 'reconciled', `x ${r.slot_key} ${r.bank_id}: Buffer で見つかった (id=${m.id}, status=${st || '-'})`, nowIso);
      resolved++;
    } else if (now.getTime() - Date.parse(r.created_at) >= RECONCILE_GIVE_UP_MS) {
      await finishSlot(env.DB, ref, 'failed', null, 'unconfirmed: Buffer の投稿一覧に3時間たっても見つからない(再送していない。文面は使ったことにして続けて出さない)');
      await logEvent(env.DB, 'warn', 'reconciled', `x ${r.slot_key} ${r.bank_id}: Buffer に見つからない(3時間)。再送せず、記録した`, nowIso);
      resolved++;
    }
  }
  if (resolved) {
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM post_log WHERE platform = 'x' AND mode = 'live' AND status = 'posting'").first<{ n: number }>();
    const halt = await getSetting(env.DB, 'halt:x');
    if (halt && halt.includes('result_unknown') && !(left?.n)) {
      await deleteSetting(env.DB, 'halt:x');
      await logEvent(env.DB, 'info', 'resumed', 'x (結果不明の照合が完了したため)', nowIso);
    }
  }
  return { resolved, pending: due.length - resolved };
}
