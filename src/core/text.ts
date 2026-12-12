/** 全角・半角、大文字・小文字、空白の違いを無視して比べるための正規化 */
export const normText = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

/** キーワード(1行に1つ)を、空行を除いて配列にする */
export function parseKeywordLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10);
}

/**
 * 画面には「商品名」の入力欄が無い(商品名は、キーワードの欄だけ)。内部の表示用の名前(ログ・通知)は、ここで作る。
 * キーワードがあれば、その1行目(複数なら「・」でつなぐ)。無ければ、商品ページのURLの末尾から。
 */
export function deriveProductName(url: string, keywordRaw: string): string {
  const kws = parseKeywordLines(keywordRaw);
  if (kws.length > 0) return kws.join('・').slice(0, 80);
  try {
    const u = new URL(url);
    const seg = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
    return (seg || u.hostname).slice(0, 80);
  } catch {
    return '商品';
  }
}
