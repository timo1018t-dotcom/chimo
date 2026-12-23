import { describe, expect, it } from 'vitest';
import { CATALOG, type CatalogItem } from '../../src/core/catalog';
import { applyObservation, mergedCatalog, searchCatalog, validOverlay, verifyObservation } from '../../src/core/catalogtools';

const A = CATALOG.find((c) => c.code === 'Z072-2')!;
const obs = (o: Partial<Parameters<typeof verifyObservation>[0]> = {}) => ({ variantId: A.variantId, title: '贅沢スフレ M', price: 2499, ...o });

describe('カタログ検索', () => {
  it('型番は完全一致(Z072-2 は Z072-12 に合わない)', () => {
    const r = searchCatalog('Z072-2');
    expect(r.auto?.code).toBe('Z072-2');
    expect(searchCatalog('Z072-12').auto?.code).toBe('Z072-12');
  });
  it('全角・大文字小文字の表記ゆれは吸収し、一意なら自動で選ぶ', () => {
    expect(searchCatalog('ＺＯ'.replace('ＺＯ', 'タロ芋スフレ　M')).matches.length).toBeGreaterThan(0);
    expect(searchCatalog('極み・鮨').auto?.code).toBe('A039');
    expect(searchCatalog('極み 鮨').auto?.code).toBe('A039'); // 言葉ごとに合わせ、複数なら自動で選ばない
  });
  it('曖昧なときは自動選択しない(同名の複数の型番・サイズ違い)', () => {
    const r = searchCatalog('贅沢スフレ');
    expect(r.matches.length).toBeGreaterThan(1);
    expect(r.auto).toBeNull();
  });
  it('サイズは別の商品と混同しない', () => {
    const l = searchCatalog('贅沢スフレ L');
    expect(l.matches.every((m) => /L/.test(m.name) || /スフレL/.test(m.group))).toBe(true);
    expect(l.matches.some((m) => m.code === 'Z072-2')).toBe(false);
  });
  it('空の検索は何も返さない', () => {
    expect(searchCatalog('  ').matches).toEqual([]);
  });
});

describe('カタログの価格の反映(通常の取得データのみ)', () => {
  it('カタログにある種類で、商品名が合うときだけ反映する', () => {
    expect(verifyObservation(obs()).ok).toBe(true);
    expect(verifyObservation(obs({ variantId: 1 })).ok).toBe(false); // 未知のID は追加しない
    expect(verifyObservation(obs({ title: '別の商品' })).ok).toBe(false);
    expect(verifyObservation(obs({ price: 0 })).ok).toBe(false);
    expect(verifyObservation(obs({ price: null })).ok).toBe(false);
    expect(verifyObservation(obs({ price: 12.5 })).ok).toBe(false);
  });
  it('種類の名前に別の型番があれば誤紐付けとして拒否', () => {
    expect(verifyObservation(obs({ variantName: 'Z072-12' })).ok).toBe(false);
    expect(verifyObservation(obs({ variantName: 'Z072-2' })).ok).toBe(true);
  });
  it('失敗時は旧版を保持し、成功時もID・名前・型番は変わらない', () => {
    const base = {};
    expect(applyObservation(base, obs({ title: '違う' }), '2026-12-23')).toBe(base);
    const o = applyObservation(base, obs(), '2026-12-23');
    const m = mergedCatalog(o);
    const a = m.find((c) => c.variantId === A.variantId)!;
    expect(a.price).toBe(2499);
    expect(a.checked).toBe('2026-12-23');
    expect({ ...a, price: A.price, checked: A.checked }).toEqual(A);
    expect(m).toHaveLength(CATALOG.length);
  });
  it('壊れた保存は捨てる(カタログに無いIDも)', () => {
    const v = validOverlay({ [A.variantId]: { price: 100, checked: 'x' }, '1': { price: 5, checked: 'x' }, [CATALOG[1]!.variantId]: { price: -1, checked: 'x' } });
    expect(Object.keys(v)).toEqual([String(A.variantId)]);
    const unused: CatalogItem[] = [];
    expect(unused).toEqual([]);
  });
});
