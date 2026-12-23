import { describe, expect, it } from 'vitest';
import { applyItems, draftToItem, itemToDraft, moveItem, productItems } from '../../src/core/itemdraft';
import type { Product } from '../../src/types';

const legacy: Product = {
  id: 'p1', name: '大福', url: 'https://www.mellojoyjapan.com/', quantity: 3, maxPrice: 2500, enabled: true,
  titleKeyword: '大福\nムース', optionKeywords: ['グアバ', 'ブルーベリー'],
};

describe('商品行の共通化(先頭も追加行も同じ変換)', () => {
  it('旧設定(単品)は、1行として読める。種類の順番・数量・価格上限は変わらない', () => {
    const items = productItems(legacy);
    expect(items).toEqual([{ keyword: '大福\nムース', detail: ['グアバ', 'ブルーベリー'], quantity: 3 }]);
    expect(applyItems(legacy, items)).toEqual(legacy);
  });
  it('単品 → 複数 → 単品の往復で、先頭の設定と価格上限が保たれる', () => {
    const extra = draftToItem({ keyword: 'ラバスト', detail: 'ハチワレ、ちいかわ\nうさぎ', quantity: '2', url: '' });
    expect(extra.detail).toEqual(['ハチワレ', 'ちいかわ', 'うさぎ']);
    const multi = applyItems(legacy, [...productItems(legacy), extra]);
    expect(multi.items).toHaveLength(2);
    expect(multi).toMatchObject({ quantity: 3, maxPrice: 2500, titleKeyword: '大福\nムース', optionKeywords: ['グアバ', 'ブルーベリー'] });
    // 複数 → 単品(2つ目を消す)
    const back = applyItems(multi, productItems(multi).slice(0, 1));
    expect(back).toEqual(legacy);
    expect(back.items).toBeUndefined();
  });
  it('複数のとき、先頭を入れ替えると、先頭の項目(titleKeyword・数量)も入れ替わる', () => {
    const a = { keyword: 'A', detail: ['a1'], quantity: 1 };
    const b = { keyword: 'B', detail: ['b2', 'b1'], quantity: 5 };
    const p = applyItems(legacy, moveItem([a, b], 0, 1));
    expect(p).toMatchObject({ titleKeyword: 'B', optionKeywords: ['b2', 'b1'], quantity: 5, maxPrice: 2500 });
    expect(p.items?.map((i) => i.keyword)).toEqual(['B', 'A']);
  });
  it('入力 ⇄ 行の往復(種類の順番を保つ)', () => {
    const d = { keyword: 'X', detail: 'c、a\nb', quantity: '4', url: '' };
    expect(itemToDraft(draftToItem(d))).toEqual({ ...d, detail: 'c、a、b' });
  });
  it('moveItem: 上下に動かす。端では動かず、元の配列は変えない', () => {
    const src = [1, 2, 3];
    expect(moveItem(src, 1, -1)).toEqual([2, 1, 3]);
    expect(moveItem(src, 1, 1)).toEqual([1, 3, 2]);
    expect(moveItem(src, 0, -1)).toEqual([1, 2, 3]);
    expect(moveItem(src, 2, 1)).toEqual([1, 2, 3]);
    expect(src).toEqual([1, 2, 3]);
  });
});
