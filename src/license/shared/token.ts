import { b64urlDecode, b64urlEncode, fromUtf8, utf8 } from './encoding';

/**
 * 署名付き認証トークン(JWT 形式・ES256 = ECDSA P-256 + SHA-256)。
 * 署名はサーバーの秘密鍵だけが作れる。クライアントは埋め込まれた公開鍵で検証するだけ。
 */
export interface TokenPayload {
  v: 1;
  /** ライセンスID */
  lid: string;
  /** 製品ID */
  pid: string;
  /** インストールID */
  iid: string;
  /** 発行(epoch 秒) */
  iat: number;
  /** 有効期限(epoch 秒) */
  exp: number;
  /** 利用可能機能 */
  feat: string[];
  /** トークン識別子 */
  jti: string;
}

const HEADER = b64urlEncode(utf8(JSON.stringify({ alg: 'ES256', typ: 'JWT' })));
const ECDSA = { name: 'ECDSA', hash: 'SHA-256' } as const;

export async function signToken(payload: TokenPayload, privateKey: CryptoKey): Promise<string> {
  const body = b64urlEncode(utf8(JSON.stringify(payload)));
  const input = `${HEADER}.${body}`;
  const sig = new Uint8Array(await crypto.subtle.sign(ECDSA, privateKey, utf8(input)));
  return `${input}.${b64urlEncode(sig)}`;
}

/** 署名が正しく、形式が妥当なら payload を返す。有効期限などの判定は呼び出し側で行う。 */
export async function verifyTokenSignature(token: string, publicKey: CryptoKey): Promise<TokenPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, b, s] = parts as [string, string, string];
  if (h !== HEADER) return null; // alg の差し替え(none 等)を拒否
  try {
    const ok = await crypto.subtle.verify(ECDSA, publicKey, b64urlDecode(s) as BufferSource, utf8(`${h}.${b}`));
    if (!ok) return null;
    const p = JSON.parse(fromUtf8(b64urlDecode(b))) as TokenPayload;
    if (p.v !== 1 || typeof p.lid !== 'string' || typeof p.pid !== 'string' || typeof p.iid !== 'string') return null;
    if (!Number.isFinite(p.iat) || !Number.isFinite(p.exp) || !Array.isArray(p.feat) || typeof p.jti !== 'string') return null;
    return p;
  } catch {
    return null;
  }
}

export async function importPublicJwk(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
}

export async function importPrivateJwk(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

/** 公開鍵 JWK からの余計な項目を落として、署名検証に必要な最小の形にする */
export function minimalPublicJwk(jwk: JsonWebKey): JsonWebKey {
  return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
}
