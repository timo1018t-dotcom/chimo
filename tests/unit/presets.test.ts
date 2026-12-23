import { describe, expect, it } from 'vitest';
import { applyPreset, deletePreset, MAX_PRESETS, savePreset, validPresets, type Preset } from '../../src/core/presets';
import { productItems } from '../../src/core/itemdraft';
import type { Product, Settings } from '../../src/types';

const multi: Product = {
  id: 'p1', name: 'A ほか2件', url: 'https://www.mellojoyjapan.com/', quantity: 2, maxPrice: 3000, enabled: true,
  titleKeyword: 'A', optionKeywords: ['赤', '青'],
  items: [
    { keyword: 'A', detail: ['赤', '青'], quantity: 2 },
    { keyword: 'B', detail: [], quantity: 1 },
    { keyword: 'C', detail: ['緑'], quantity: 3, backup: true },
  ],
};
const settings: Settings = { saleTime: '20:00', days: [1], autoPurchase: false };

describe('プリセット', () => {
  it('保存→読込で、商品・数量・価格上限・本命予備・順序・時刻が保たれる', () => {
    const r = savePreset([], '夜の販売', multi, settings, '2026-12-23T00:00:00Z');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = applyPreset(r.presets[0]!, { product: null, settings: { ...settings, saleTime: '10:00' } }, false);
    expect(out.settings.saleTime).toBe('20:00');
    expect(out.product?.maxPrice).toBe(3000);
    expect(productItems(out.product!)).toEqual(multi.items);
  });
  it('自動購入は読み込んでも変わらない(ONにならない・OFFにもしない)', () => {
    const r = savePreset([], 'x', multi, { ...settings, autoPurchase: true } as Settings, 't');
    if (!r.ok) throw new Error();
    expect(JSON.stringify(r.presets)).not.toMatch(/autoPurchase|notify|sound|license|"key"|token|secret/i);
    expect(applyPreset(r.presets[0]!, { product: null, settings: { ...settings, autoPurchase: false } }, false).settings.autoPurchase).toBe(false);
    expect(applyPreset(r.presets[0]!, { product: null, settings: { ...settings, autoPurchase: true } }, false).settings.autoPurchase).toBe(true);
  });
  it('単品も往復できる(旧設定の形)', () => {
    const single: Product = { id: 'p1', name: 'S', url: 'https://x/products/s', quantity: 4, maxPrice: null, enabled: true, titleKeyword: 'S', optionKeywords: ['M'] };
    const r = savePreset([], 's', single, settings, 't');
    if (!r.ok) throw new Error();
    const p = applyPreset(r.presets[0]!, { product: null, settings }, false).product!;
    expect(p.items).toBeUndefined();
    expect(p.quantity).toBe(4);
    expect(p.optionKeywords).toEqual(['M']);
    expect(p.maxPrice).toBeNull();
  });
  it('同じ名前は上書き・上限件数・削除・空名と商品なしは拒否', () => {
    let list = (savePreset([], 'a', multi, settings, '1') as { ok: true; presets: Preset[] }).presets;
    list = (savePreset(list, 'a', multi, { saleTime: '09:00' }, '2') as { presets: typeof list }).presets;
    expect(list).toHaveLength(1);
    expect(list[0]!.saleTime).toBe('09:00');
    expect(savePreset(list, ' ', multi, settings, 't').ok).toBe(false);
    expect(savePreset(list, 'n', null, settings, 't').ok).toBe(false);
    for (let i = 1; i < MAX_PRESETS; i++) list = (savePreset(list, `n${i}`, multi, settings, 't') as { presets: typeof list }).presets;
    expect(list).toHaveLength(MAX_PRESETS);
    expect(savePreset(list, 'もう1件', multi, settings, 't').ok).toBe(false);
    expect(deletePreset(list, 'a').some((p) => p.name === 'a')).toBe(false);
  });
  it('無料版: 価格上限と時刻だけ当てはめ、URL・商品・数量は変えない', () => {
    const r = savePreset([], 'f', multi, settings, 't');
    if (!r.ok) throw new Error();
    const cur: Product = { id: 'p1', name: '無料', url: 'https://free/', quantity: 1, maxPrice: 100, enabled: true };
    const out = applyPreset(r.presets[0]!, { product: cur, settings: { ...settings, saleTime: '01:00' } }, true);
    expect(out.product).toEqual({ ...cur, maxPrice: 3000 });
    expect(out.settings.saleTime).toBe('20:00');
  });
  it('壊れた保存内容は捨て、知らない項目(秘密など)は落とす', () => {
    const v = validPresets([{ name: 'ok', url: 'u', maxPrice: null, saleTime: '10:00', items: [{ keyword: 'k', detail: [], quantity: 1, secret: 'x' }], token: 'T' }, { name: '', items: [] }, 5, null]);
    expect(v).toHaveLength(1);
    expect(JSON.stringify(v)).not.toMatch(/secret|token/);
  });
});
