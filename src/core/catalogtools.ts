import { CATALOG, catalogKeyword, type CatalogItem } from './catalog';
import { canonName } from './text';

/**
 * カタログの検索と、通常の取得データからの価格の更新(端末の中だけ)。
 * どちらも、型番・種類・サイズを混同しない。曖昧なときは、自動では選ばない。
 */

const nfkc = (s: string): string => s.normalize('NFKC').trim();
/** 型番らしい言葉(英字+数字、ハイフンでつないだ英数字)。厳密に比べる */
const isCodeToken = (t: string): boolean => /^[A-Za-z]+\d[A-Za-z0-9]*(?:-[A-Za-z0-9]+)*$/.test(t) || /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+$/.test(t);
/** サイズらしい言葉(S・M・L・LL・XL など、英字1〜2文字) */
const isSizeToken = (t: string): boolean => /^[A-Za-z]{1,2}$/.test(t);

const hasStandalone = (hay: string, ch: string): boolean => {
  for (let i = 0; i < hay.length; i++) {
    if (hay[i] !== ch[0] || hay.slice(i, i + ch.length) !== ch) continue;
    const before = hay[i - 1] ?? '';
    const after = hay[i + ch.length] ?? '';
    if (!/[A-Za-z0-9]/.test(before) && !/[A-Za-z0-9]/.test(after)) return true;
  }
  return false;
};

/** 1つの言葉が、商品に合うか。型番は完全一致(「Z072-2」は「Z072-12」に合わない)。サイズは、独立した文字として一致(大文字小文字も区別) */
function tokenMatches(token: string, item: CatalogItem): boolean {
  if (isCodeToken(token)) return token === item.code || (!token.includes('-') && item.code.split('-')[0] === token);
  const hay = nfkc(`${item.name} ${item.group}`);
  if (isSizeToken(token)) return hasStandalone(hay, token);
  const c = canonName(token);
  return c.length > 0 && canonName(`${item.name} ${item.group}`).includes(c);
}

export interface CatalogSearch {
  matches: CatalogItem[];
  /** 1件に決まったときだけ(それ以外は null。曖昧なときは、自動では選ばない) */
  auto: CatalogItem | null;
}

export function searchCatalog(query: string, catalog: readonly CatalogItem[] = CATALOG): CatalogSearch {
  const tokens = nfkc(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { matches: [], auto: null };
  const matches = catalog.filter((it) => tokens.every((t) => tokenMatches(t, it)));
  return { matches, auto: matches.length === 1 ? matches[0]! : null };
}

/** お店の商品データ(通常の取得で読めたもの)から見た、1つの種類 */
export interface Observation {
  variantId: number;
  /** 商品のタイトル */
  title: string;
  /** 種類の名前(あれば) */
  variantName?: string;
  /** 円 */
  price: number | null;
}

export type Overlay = Record<string, { price: number; checked: string }>;

export type Verified = { ok: true; item: CatalogItem; price: number } | { ok: false; reason: string };

/** 検証: カタログに既にある種類IDで、商品名が合い、(種類の名前に型番があれば)型番が合い、価格が正しい形のときだけ */
export function verifyObservation(o: Observation, catalog: readonly CatalogItem[] = CATALOG): Verified {
  const item = catalog.find((c) => c.variantId === o.variantId);
  if (!item) return { ok: false, reason: 'カタログに無い種類のため反映しません(追加はしません)' };
  if (typeof o.price !== 'number' || !Number.isInteger(o.price) || o.price < 1 || o.price > 10_000_000) return { ok: false, reason: '価格が読み取れません' };
  const kw = canonName(catalogKeyword(item));
  if (!kw || !canonName(o.title).includes(kw)) return { ok: false, reason: '商品名がカタログと合わないため反映しません' };
  const codes: string[] = nfkc(o.variantName ?? '').match(/[A-Za-z]+\d[A-Za-z0-9]*(?:-[A-Za-z0-9]+)*/g) ?? [];
  if (codes.length > 0 && !codes.includes(item.code)) return { ok: false, reason: '型番が合わないため反映しません' };
  return { ok: true, item, price: o.price };
}

/** 検証に通ったものだけ上書きした新しい記録を返す。通らなければ、元の記録をそのまま返す(旧版を保持) */
export function applyObservation(overlay: Overlay, o: Observation, today: string, catalog: readonly CatalogItem[] = CATALOG): Overlay {
  const v = verifyObservation(o, catalog);
  if (!v.ok) return overlay;
  const cur = overlay[String(v.item.variantId)];
  if (cur && cur.price === v.price && cur.checked === today) return overlay;
  return { ...overlay, [String(v.item.variantId)]: { price: v.price, checked: today } };
}

export function validOverlay(x: unknown, catalog: readonly CatalogItem[] = CATALOG): Overlay {
  const out: Overlay = {};
  if (!x || typeof x !== 'object' || Array.isArray(x)) return out;
  for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
    const r = v as { price?: unknown; checked?: unknown } | null;
    if (!catalog.some((c) => String(c.variantId) === k) || !r || typeof r.price !== 'number' || !Number.isInteger(r.price) || r.price < 1 || typeof r.checked !== 'string') continue;
    out[k] = { price: r.price, checked: r.checked };
  }
  return out;
}

/** 反映後のカタログ。ID・名前・型番・グループは変えない(価格と確認日だけ) */
export function mergedCatalog(overlay: Overlay, catalog: readonly CatalogItem[] = CATALOG): CatalogItem[] {
  return catalog.map((c) => {
    const o = overlay[String(c.variantId)];
    return o ? { ...c, price: o.price, checked: o.checked } : c;
  });
}
