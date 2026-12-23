import type { Product, ProductItem } from '../types';
import { parseKeywordLines, parseOptionList } from './text';

/** 画面の1行ぶんの入力(すべて文字列)。先頭の商品も、2つ目以降も、同じ形で扱う */
export interface ItemDraft {
  keyword: string;
  /** 種類(改行・読点・カンマ区切り) */
  detail: string;
  quantity: string;
  url: string;
}

export const emptyDraft = (): ItemDraft => ({ keyword: '', detail: '', quantity: '1', url: '' });

/** 入力の1行 → 保存する形。商品名は1行1つ、種類は parseOptionList(記載順を保つ)で整える */
export function draftToItem(d: ItemDraft): ProductItem {
  const url = d.url.trim();
  return {
    keyword: parseKeywordLines(d.keyword).join('\n'),
    detail: parseOptionList(d.detail),
    quantity: Number(d.quantity || '1'),
    ...(url ? { url } : {}),
  };
}

export function itemToDraft(it: ProductItem): ItemDraft {
  return { keyword: it.keyword, detail: it.detail.join('、'), quantity: String(it.quantity), url: it.url ?? '' };
}

/** 保存してある商品の「買うもの」の一覧。複数(2つ以上)なら items、そうでなければ、旧設定の1つぶんを1行として読む(旧設定もそのまま読める) */
export function productItems(p: Product): ProductItem[] {
  if ((p.items?.length ?? 0) >= 2) return p.items!;
  return [
    {
      keyword: p.titleKeyword ?? '',
      detail: p.optionKeywords ?? [],
      quantity: p.quantity,
      ...(p.variantId ? { variantId: p.variantId } : {}),
    },
  ];
}

/**
 * 「買うもの」の一覧を、商品に書き戻す。1つ目は、これまでどおり titleKeyword・optionKeywords・quantity に入れる。
 * 1つだけなら items は付けない(単品に戻る)。2つ以上なら items に全部入れる。価格上限・URL・自動購入など、ほかの項目は変えない。
 */
export function applyItems(p: Product, items: ProductItem[]): Product {
  const { items: _drop, titleKeyword: _t, optionKeywords: _o, variantId: _v, ...rest } = p;
  void _drop; void _t; void _o; void _v;
  const first = items[0];
  if (!first) return { ...rest, quantity: p.quantity };
  const out: Product = {
    ...rest,
    quantity: first.quantity,
    ...(first.keyword ? { titleKeyword: first.keyword } : {}),
    ...(first.detail.length > 0 ? { optionKeywords: first.detail } : {}),
    ...(first.variantId ? { variantId: first.variantId } : {}),
  };
  if (items.length >= 2) out.items = items;
  return out;
}

/** 行を1つ上(-1)・下(+1)へ動かす。端では動かさない。元の配列は変えない */
export function moveItem<T>(rows: readonly T[], index: number, dir: -1 | 1): T[] {
  const to = index + dir;
  const out = [...rows];
  if (index < 0 || index >= rows.length || to < 0 || to >= rows.length) return out;
  [out[index], out[to]] = [out[to]!, out[index]!];
  return out;
}
