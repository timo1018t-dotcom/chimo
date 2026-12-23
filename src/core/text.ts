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
 * 種類(詳細)の欄: 改行・読点(、)・全角/半角カンマのどれで区切ってもよい。記載順がそのまま優先順。
 * 重複と空は除く(最初に書いたものを残す)。10件まで。
 */
export function parseOptionList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\r\n、,，]+/)) {
    const t = part.trim();
    const key = normText(t);
    if (!t || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out.slice(0, 10);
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

/** 型番らしい文字列(英数字を - や _ でつないだもの、または英字+数字の並び)。表記ゆれの吸収の対象にしない */
const MODEL_CODE = /[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)+|[A-Za-z]+[0-9][A-Za-z0-9]*|[0-9]+[A-Za-z][A-Za-z0-9]*/g;

/**
 * 名前の表記ゆれをそろえた「比べる用」の文字列(集計で、同じ商品をまとめるために使う。買う商品を探す処理(normText)は変えない)。
 *  - 型番らしい部分は、全角→半角にするだけ。大文字・小文字も、ハイフンも、そのまま(厳密。違う型番は、まとまらない)
 *  - ほかの部分: 全角・半角、大文字・小文字、空白、括弧、中黒、ハイフンの種類の違いをそろえる
 *  - 言葉は消さない(種類・キャラクターの名前は、そのまま比べる)
 */
export function canonName(raw: string): string {
  const s = raw.normalize('NFKC').replace(/[‐‑–—−]/g, '-');
  let out = '';
  let last = 0;
  for (const m of s.matchAll(MODEL_CODE)) {
    out += canonPlain(s.slice(last, m.index));
    out += m[0];
    last = (m.index ?? 0) + m[0].length;
  }
  return out + canonPlain(s.slice(last));
}
const canonPlain = (t: string): string => t.toLowerCase().replace(/[\s【】「」『』()（）[\]［］{}<>・･,、，。.:：;；!！?？"'“”‘’~〜]+/g, '');
