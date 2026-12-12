// X API v2 (POST /2/tweets)。OAuth 1.0a のユーザー認証(トークンが期限切れにならないので、更新の仕組みが要らない)。
// 注意: X API は従量課金で、無料枠はない(docs/RESEARCH_PLATFORMS.md)。既定では無効。
import type { Deps } from '../types.ts';
import { PlatformError, scrub } from './threads.ts';

export const X_ENDPOINT = 'https://api.x.com/2/tweets';

export interface XCreds { consumerKey: string; consumerSecret: string; accessToken: string; accessSecret: string }

const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

export async function oauth1Signature(method: string, url: string, params: Record<string, string>, consumerSecret: string, tokenSecret: string): Promise<string> {
  const norm = Object.entries(params)
    .map(([k, v]) => [enc(k), enc(v)] as const)
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`).join('&');
  const base = `${method.toUpperCase()}&${enc(url)}&${enc(norm)}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(`${enc(consumerSecret)}&${enc(tokenSecret)}`), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(base)));
  let bin = '';
  for (const b of sig) bin += String.fromCharCode(b);
  return btoa(bin);
}

export async function oauth1Header(method: string, url: string, c: XCreds, nowMs: number, nonce: string): Promise<string> {
  const oauth: Record<string, string> = {
    oauth_consumer_key: c.consumerKey, oauth_nonce: nonce, oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(nowMs / 1000)), oauth_token: c.accessToken, oauth_version: '1.0',
  };
  // JSON 本文は署名の対象に含めない
  oauth.oauth_signature = await oauth1Signature(method, url, oauth, c.consumerSecret, c.accessSecret);
  return 'OAuth ' + Object.entries(oauth).map(([k, v]) => `${enc(k)}="${enc(v)}"`).join(', ');
}

export async function publishX(a: { creds: XCreds; text: string; nowMs: number }, deps: Deps): Promise<string> {
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const nonce = [...nonceBytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const auth = await oauth1Header('POST', X_ENDPOINT, a.creds, a.nowMs, nonce);
  const secrets = [a.creds.consumerKey, a.creds.consumerSecret, a.creds.accessToken, a.creds.accessSecret];
  let res: Response;
  try {
    res = await deps.fetch(X_ENDPOINT, { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify({ text: a.text }) });
  } catch (e) { throw new PlatformError(scrub(`network: ${(e as Error).message}`, secrets)); }
  let body: any = null;
  try { body = await res.json(); } catch { /* 本文なし */ }
  if (!res.ok) throw new PlatformError(scrub(`x_http_${res.status}: ${body?.title ?? ''} ${body?.detail ?? ''}`.trim(), secrets));
  const id = body?.data?.id;
  if (!id) throw new PlatformError('x_no_id');
  return String(id);
}
