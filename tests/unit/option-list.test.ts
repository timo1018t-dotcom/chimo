import { describe, expect, it } from 'vitest';
import { parseOptionList } from '../../src/core/text';

describe('parseOptionList(種類欄)', () => {
  it('改行・読点・全角/半角カンマで区切り、記載順を保つ', () => {
    expect(parseOptionList('A、B\nC,D，E')).toEqual(['A', 'B', 'C', 'D', 'E']);
  });
  it('空と重複(全角半角・大小の違い)は除き、最初のものを残す', () => {
    expect(parseOptionList(' A \n\nａ、B、、b ')).toEqual(['A', 'B']);
  });
  it('型番は文字をそのまま保つ', () => {
    expect(parseOptionList('MJ-100X、MJ-100')).toEqual(['MJ-100X', 'MJ-100']);
  });
  it('10件まで', () => {
    expect(parseOptionList(Array.from({ length: 15 }, (_, i) => `x${i}`).join('、'))).toHaveLength(10);
  });
});
