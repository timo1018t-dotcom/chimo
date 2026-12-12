/**
 * 認証サーバーとの通信。
 * 第一候補: GM.xmlHttpRequest(CORS の制約を受けない。Userscripts が提供する場合)
 * 代替: fetch(CORS が必要。サーバーは認証APIにだけ CORS を許可している)
 * どちらも失敗(通信できない)したときは、ネットワーク障害として扱う(HTTP のエラー応答とは区別する)。
 */
export interface Transport {
  readonly kind: 'GM.xmlHttpRequest' | 'GM_xmlhttpRequest' | 'fetch';
  post(url: string, body: unknown, timeoutMs?: number): Promise<{ status: number; body: Record<string, unknown> }>;
}

export class NetworkError extends Error {}

export interface TransportEnv {
  gmXhr?: (opts: Record<string, unknown>) => unknown;
  gmXhrLegacy?: (opts: Record<string, unknown>) => unknown;
  fetch?: typeof fetch;
}

function parse(text: string): Record<string, unknown> {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function createTransport(env: TransportEnv): Transport {
  const gm = env.gmXhr ?? env.gmXhrLegacy;
  if (gm) {
    return {
      kind: env.gmXhr ? 'GM.xmlHttpRequest' : 'GM_xmlhttpRequest',
      post: (url, body, timeoutMs = 10_000) =>
        new Promise((resolve, reject) => {
          try {
            const r = gm({
              method: 'POST',
              url,
              data: JSON.stringify(body),
              headers: { 'Content-Type': 'application/json' },
              timeout: timeoutMs,
              onload: (res: { status: number; responseText: string }) => resolve({ status: res.status, body: parse(res.responseText) }),
              onerror: () => reject(new NetworkError('network')),
              ontimeout: () => reject(new NetworkError('timeout')),
            });
            // GM.xmlHttpRequest が Promise を返す実装にも対応する
            if (r && typeof (r as Promise<unknown>).then === 'function')
              (r as Promise<{ status: number; responseText: string }>).then((res) => resolve({ status: res.status, body: parse(res.responseText) }), () => reject(new NetworkError('network')));
          } catch {
            reject(new NetworkError('network'));
          }
        }),
    };
  }
  const f = env.fetch ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
  return {
    kind: 'fetch',
    async post(url, body, timeoutMs = 10_000) {
      if (!f) throw new NetworkError('no fetch');
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
      try {
        const res = await f(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          credentials: 'omit', // Cookie は送らない
          referrerPolicy: 'no-referrer',
          ...(ctl ? { signal: ctl.signal } : {}),
        });
        return { status: res.status, body: parse(await res.text()) };
      } catch {
        throw new NetworkError('network');
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}
