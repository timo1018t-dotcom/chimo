import { randomBytes } from './encoding';

/**
 * ライセンスキー: SAM-XXXX-XXXX-XXXX-XXXX
 * 16文字 × 5ビット = 80ビットの乱数(暗号学的乱数)。連番・推測可能な値は使わない。
 * 文字は読み間違えにくい Crockford Base32(I, L, O, U を使わない)。
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const KEY_PREFIX = 'SAM';
const KEY_CHARS = 16;

export function generateLicenseKey(random: (n: number) => Uint8Array = randomBytes): string {
  const bytes = random(10); // 80 bit
  let bits = 0;
  let acc = 0;
  let out = '';
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  return formatKey(out);
}

function formatKey(chars: string): string {
  return `${KEY_PREFIX}-${chars.match(/.{4}/g)!.join('-')}`;
}

/**
 * 入力されたキーを正規化する。大文字小文字・ハイフン・空白の違いを吸収し、
 * 読み間違えやすい文字(O→0, I/L→1)を補正する。形式が違えば null。
 */
export function normalizeKey(input: string): string | null {
  const cleaned = input
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[\s\-_]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (!cleaned.startsWith(KEY_PREFIX)) return null;
  const body = cleaned.slice(KEY_PREFIX.length);
  if (body.length !== KEY_CHARS) return null;
  for (const c of body) if (!ALPHABET.includes(c)) return null;
  return formatKey(body);
}

/** 画面・ログに出す用のマスク表示(末尾4文字のみ) */
export function maskKey(key: string): string {
  const n = normalizeKey(key);
  const tail = n ? n.slice(-4) : '????';
  return `${KEY_PREFIX}-****-****-****-${tail}`;
}

export const keyHint = (key: string): string => (normalizeKey(key) ?? '').slice(-4);
