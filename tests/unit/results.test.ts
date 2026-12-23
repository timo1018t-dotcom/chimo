import { describe, expect, it } from 'vitest';
import { addRecord, scoreboard, validRecords, type PurchaseRecord } from '../../src/core/results';
import { canonName } from '../../src/core/text';
import type { LogEntry } from '../../src/types';

const log = (product: string, state: string, durationMs?: number): LogEntry => ({ ts: 't', date: '2026-12-18', time: '12:00:01.000', product, event: 'e', state, ...(durationMs !== undefined ? { durationMs } : {}) });
const rec = (product: string, ok: boolean): PurchaseRecord => ({ ts: 't', date: '2026-12-18', time: '12:10:00', product, ok });

describe('名称の表記ゆれ(型番と種類は守る)', () => {
  it('全角半角・空白・括弧・大小文字の違いはそろえる', () => {
    expect(canonName('ハロウィン マスコット（うさぎ）')).toBe(canonName('ハロウィン　マスコット うさぎ'));
    expect(canonName('Mascot【Pink】')).toBe(canonName('mascot pink'));
  });
  it('型番は厳密: 違う型番・大小文字・ハイフンは、まとまらない', () => {
    expect(canonName('うさぎ MJ-001')).not.toBe(canonName('うさぎ MJ-002'));
    expect(canonName('うさぎ MJ-001')).not.toBe(canonName('うさぎ mj-001'));
    expect(canonName('うさぎ MJ-001')).not.toBe(canonName('うさぎ MJ001'));
    expect(canonName('うさぎ ＭＪ-001')).toBe(canonName('うさぎ MJ-001')); // 全角→半角だけはそろえる
  });
  it('種類・キャラクターの言葉は消さない', () => {
    expect(canonName('マスコット うさぎ')).not.toBe(canonName('マスコット ハチワレ'));
    expect(canonName('マスコット(ピンク)')).not.toBe(canonName('マスコット(ブルー)'));
  });
});

describe('成績の集計(既存ログの所要時間・手で記録した結果)', () => {
  const logs = [log('ハロウィン マスコット', 'in_stock', 800), log('ハロウィン　マスコット', 'in_stock', 1200), log('別の商品', 'in_stock', 500), log('別の商品', 'error'), log('x', 'visibility', 9999)];
  it('見つけるまでの時間は in_stock の所要時間だけ。ほかの所要時間(画面復帰など)は入れない', () => {
    const b = scoreboard(logs, []);
    expect(b.detect.count).toBe(3);
    expect(b.detect.median).toBe(800);
    expect(b.detect.max).toBe(1200);
    expect(b.stops).toBe(1);
  });
  it('表記ゆれの違う同じ商品は1つにまとめ、手で記録した結果も同じ商品に入る', () => {
    const b = scoreboard(logs, [rec('ハロウィン マスコット', true), rec('別の商品', false)]);
    expect(b.products).toHaveLength(2);
    const h = b.products.find((p) => p.found === 2)!;
    expect(h).toMatchObject({ bought: 1, missed: 0 });
    expect(b.bought).toBe(1);
    expect(b.missed).toBe(1);
  });
  it('ログが無ければ、空(NaN の統計)で、購入完了は自動では増えない', () => {
    const b = scoreboard([], []);
    expect(b.detect.count).toBe(0);
    expect(b.bought).toBe(0);
  });
  it('記録は200件まで。壊れた保存データは捨てる', () => {
    let r: PurchaseRecord[] = [];
    for (let i = 0; i < 250; i++) r = addRecord(r, rec(`p${i}`, true));
    expect(r).toHaveLength(200);
    expect(r[0]!.product).toBe('p50');
    expect(validRecords([{ ts: 1 }, rec('a', true), null])).toHaveLength(1);
    expect(validRecords('x')).toEqual([]);
  });
});
