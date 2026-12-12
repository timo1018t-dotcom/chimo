// Buffer の GraphQL API(https://api.buffer.com)経由で X に投稿する。X を直接叩く adapters/x.ts の代わりに使う(排他)。
// 公式: https://developers.buffer.com/ (reference.html / guides/error-handling.html / examples/create-text-post.html)。確認日 2026-12-12。
//
// 設計の要点:
//  - 認証は Authorization: Bearer <API キー>(Buffer の Settings → API で作る。Secret に入れる)。
//  - 送るのは createPost だけ。mode は shareNow(投稿の時刻は、この BOT の枠が決める)。再送・自動の作り直しはしない。
//  - 結果が不明(通信の失敗・タイムアウト・5xx・解釈できない応答)のときは ResultUnknownError を投げる。
//    呼び出し側は、その枠を「投稿中」のまま残して停止する(同じ枠・同じ文面を、絶対に送り直さない)。
//  - Buffer には冪等キーが無い(公式の資料で確認できず)ので、「送ったかもしれない」ものは、人が Buffer の画面で確かめる。
import type { Deps } from '../types.ts';
import { PlatformError, scrub } from './threads.ts';

export const BUFFER_ENDPOINT = 'https://api.buffer.com';
export const BUFFER_TIMEOUT_MS = 20_000;

/** 送ったかどうか分からない。再送してはいけない。 */
export class ResultUnknownError extends Error {
  constructor(message: string) { super(message); this.name = 'ResultUnknownError'; }
}

export const CREATE_POST_MUTATION = `mutation CreatePost($input: CreatePostInput!) {
  createPost(input: $input) {
    __typename
    ... on PostActionSuccess { post { id status } }
    ... on MutationError { message }
  }
}`;

export interface BufferCreds { token: string; channelId: string }

// 注: 最上位の errors の code。リクエストが受け付けられなかったと言えるもの(投稿は作られていない)。
const DEFINITE_CODES = new Set(['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'RATE_LIMIT_EXCEEDED', 'BAD_USER_INPUT', 'GRAPHQL_VALIDATION_FAILED']);
// 型付きのエラー。リクエストが拒否された(投稿は作られていない)と言えるもの。
const DEFINITE_TYPES = new Set(['InvalidInputError', 'NotFoundError', 'UnauthorizedError', 'LimitReachedError']);

/** 投稿する。戻り値は Buffer の投稿ID と、その時点の status。成功の確定ではなく「Buffer が受け付けた」こと。 */
export async function publishBuffer(a: { creds: BufferCreds; text: string }, deps: Deps): Promise<{ id: string; status: string }> {
  const secrets = [a.creds.token];
  const payload = {
    query: CREATE_POST_MUTATION,
    variables: {
      input: {
        text: a.text,
        channelId: a.creds.channelId,
        schedulingType: 'automatic',
        mode: 'shareNow',
        needsApproval: false,
        assets: [],
      },
    },
  };
  let res: Response;
  try {
    res = await deps.fetch(BUFFER_ENDPOINT, {
      method: 'POST',
      headers: { authorization: `Bearer ${a.creds.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(BUFFER_TIMEOUT_MS),
    });
  } catch (e) {
    // 送信前に失敗したのか、送ったあとに切れたのか、区別できない
    throw new ResultUnknownError(scrub(`buffer_network: ${(e as Error).message}`, secrets));
  }

  if (res.status === 429) throw new PlatformError('buffer_rate_limited');
  if (res.status === 401 || res.status === 403) throw new PlatformError(`buffer_http_${res.status}`);
  if (res.status >= 500) throw new ResultUnknownError(`buffer_http_${res.status}`);

  let body: any;
  try { body = await res.json(); } catch { throw new ResultUnknownError(`buffer_unreadable_response (http ${res.status})`); }
  if (res.status >= 400) throw new PlatformError(scrub(`buffer_http_${res.status}: ${body?.errors?.[0]?.message ?? ''}`.trim(), secrets));

  const errors: any[] = Array.isArray(body?.errors) ? body.errors : [];
  const created = body?.data?.createPost;
  if (!created && errors.length) {
    const code = String(errors[0]?.extensions?.code ?? '');
    const msg = scrub(`buffer_error ${code}: ${errors[0]?.message ?? ''}`.trim(), secrets);
    if (DEFINITE_CODES.has(code)) throw new PlatformError(msg);
    throw new ResultUnknownError(msg);
  }
  if (!created || typeof created.__typename !== 'string') throw new ResultUnknownError('buffer_unexpected_shape');

  if (created.__typename === 'PostActionSuccess') {
    const id = created.post?.id;
    const status = String(created.post?.status ?? 'unknown');
    if (!id) throw new ResultUnknownError('buffer_success_without_id');
    // sending / sent / scheduled は、Buffer が受け付けた。error 等は、投稿は作られたが公開されていない(再送はしない)。
    if (!['sending', 'sent', 'scheduled'].includes(status)) throw new PlatformError(scrub(`buffer_post_status_${status} (post ${id})`, secrets));
    return { id: String(id), status };
  }
  const message = scrub(String(created.message ?? ''), secrets).slice(0, 200);
  if (DEFINITE_TYPES.has(created.__typename)) throw new PlatformError(`buffer_${created.__typename}: ${message}`);
  // UnexpectedError / RestProxyError など: 内部で何が起きたか分からない
  throw new ResultUnknownError(`buffer_${created.__typename}: ${message}`);
}
