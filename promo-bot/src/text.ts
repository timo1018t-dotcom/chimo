export const JST_OFFSET_MS = 9 * 3600 * 1000;

/** 日本時間の日付(YYYY-MM-DD) */
export function jstDateString(d: Date): string {
  return new Date(d.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}
/** 日本時間のその日の 0:00 の UTC ミリ秒 */
export function jstMidnightUtcMs(dateStr: string): number {
  return Date.parse(`${dateStr}T00:00:00Z`) - JST_OFFSET_MS;
}

export function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const URL_RE = /https?:\/\/[^\s]+/g;

/** X の文字数(重み付き)。全角(日本語)は2、URLは一律23。上限は280。 */
export function xWeightedLength(text: string): number {
  const t = text.replace(URL_RE, 'x'.repeat(23));
  let n = 0;
  for (const ch of t) {
    const c = ch.codePointAt(0)!;
    const light = c <= 0x10ff || (c >= 0x2000 && c <= 0x200d) || (c >= 0x2010 && c <= 0x201f) || (c >= 0x2032 && c <= 0x2037);
    n += light ? 1 : 2;
  }
  return n;
}
/** Threads の文字数。上限は500。絵文字は UTF-8 バイト数で数えられるため、BMP外は4として安全側に数える。 */
export function threadsLength(text: string): number {
  let n = 0;
  for (const ch of text) n += ch.codePointAt(0)! > 0xffff ? 4 : 1;
  return n;
}
export const X_MAX = 280;
export const THREADS_MAX = 500;
