import { b64urlDecode, fromUtf8 } from '../shared/encoding';

/**
 * Cloudflare Access が付ける JWT(Cf-Access-Jwt-Assertion)を検証する。
 * 管理画面と管理APIはこの検証に通った人だけが使える。設定が無い場合は常に拒否する(安全側)。
 * 署名は RS256。公開鍵は https://<チーム名>.cloudflareaccess.com/cdn-cgi/access/certs から取得する。
 */
export interface AccessConfig {
  teamDomain: string; // 例: yourteam.cloudflareaccess.com
  aud: string; // Access アプリケーションの AUD タグ
}

export interface AdminIdentity {
  email: string;
}

export type AdminVerifier = (req: Request) => Promise<AdminIdentity | null>;

interface Jwks {
  keys: (JsonWebKey & { kid?: string })[];
}

export function cloudflareAccessVerifier(
  cfg: Partial<AccessConfig>,
  deps: { fetchJwks?: (url: string) => Promise<Jwks>; now?: () => number } = {},
): AdminVerifier {
  let cache: { at: number; jwks: Jwks } | null = null;
  const now = deps.now ?? (() => Date.now());
  const fetchJwks = deps.fetchJwks ?? (async (u: string) => (await (await fetch(u)).json()) as Jwks);

  return async (req) => {
    if (!cfg.teamDomain || !cfg.aud) return null; // 未設定なら誰も入れない
    const token = req.headers.get('Cf-Access-Jwt-Assertion');
    if (!token) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    try {
      const header = JSON.parse(fromUtf8(b64urlDecode(parts[0]!))) as { alg?: string; kid?: string };
      if (header.alg !== 'RS256') return null;
      const payload = JSON.parse(fromUtf8(b64urlDecode(parts[1]!))) as { aud?: string | string[]; exp?: number; nbf?: number; iss?: string; email?: string };
      const t = Math.floor(now() / 1000);
      if (typeof payload.exp !== 'number' || payload.exp < t) return null;
      if (typeof payload.nbf === 'number' && payload.nbf > t + 60) return null;
      const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
      if (!aud.includes(cfg.aud)) return null;
      if (payload.iss !== `https://${cfg.teamDomain}`) return null;

      if (!cache || now() - cache.at > 3_600_000) cache = { at: now(), jwks: await fetchJwks(`https://${cfg.teamDomain}/cdn-cgi/access/certs`) };
      const jwk = cache.jwks.keys.find((k) => k.kid === header.kid);
      if (!jwk) return null;
      const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
      const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlDecode(parts[2]!) as BufferSource, new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
      if (!ok) return null;
      return { email: payload.email ?? 'unknown' };
    } catch {
      return null;
    }
  };
}
