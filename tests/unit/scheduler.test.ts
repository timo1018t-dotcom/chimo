import { describe, expect, it } from 'vitest';
import { formatCountdown, lateness, leadTime, nextSaleTime, parseTime, toJst } from '../../src/core/scheduler';

const jst = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h - 9, mi, s);
const ALL = [0, 1, 2, 3, 4, 5, 6];

describe('parseTime', () => {
  it('accepts valid times', () => {
    expect(parseTime('12:00')).toEqual({ h: 12, m: 0 });
    expect(parseTime('7:05')).toEqual({ h: 7, m: 5 });
    expect(parseTime('23:59')).toEqual({ h: 23, m: 59 });
  });
  it('rejects invalid times', () => {
    for (const t of ['', '24:00', '12:60', '12', 'ab:cd', '12:0']) expect(parseTime(t)).toBeNull();
  });
});

describe('nextSaleTime (JST)', () => {
  it('returns today when the time has not passed (2026-12-02 is Wednesday)', () => {
    expect(nextSaleTime(jst(2026, 12, 2, 11), '12:00', ALL)).toBe(jst(2026, 12, 2, 12));
  });
  it('returns tomorrow when the time has passed', () => {
    expect(nextSaleTime(jst(2026, 12, 2, 12, 0, 1), '12:00', ALL)).toBe(jst(2026, 12, 3, 12));
  });
  it('treats exactly the sale time as already past', () => {
    expect(nextSaleTime(jst(2026, 12, 2, 12), '12:00', ALL)).toBe(jst(2026, 12, 3, 12));
  });
  it('respects the day-of-week filter (Saturday only)', () => {
    expect(nextSaleTime(jst(2026, 12, 2, 11), '12:00', [6])).toBe(jst(2026, 12, 5, 12));
  });
  it('wraps across the week when today is the only allowed day and it has passed', () => {
    expect(nextSaleTime(jst(2026, 12, 2, 13), '12:00', [3])).toBe(jst(2026, 12, 9, 12));
  });
  it('handles the JST date boundary (UTC is still the previous day)', () => {
    // JST 2026-12-03 00:30 = UTC 2026-12-02 15:30
    expect(nextSaleTime(jst(2026, 12, 3, 0, 30), '12:00', ALL)).toBe(jst(2026, 12, 3, 12));
  });
  it('returns null for no days or invalid time', () => {
    expect(nextSaleTime(jst(2026, 12, 2, 11), '12:00', [])).toBeNull();
    expect(nextSaleTime(jst(2026, 12, 2, 11), '99:00', ALL)).toBeNull();
  });
});

describe('helpers', () => {
  it('formatCountdown', () => {
    expect(formatCountdown(0)).toBe('00:00:00');
    expect(formatCountdown(-5)).toBe('00:00:00');
    expect(formatCountdown(3_661_000)).toBe('01:01:01');
    expect(formatCountdown(90_000_000)).toBe('1日 01:00:00');
  });
  it('toJst', () => {
    expect(toJst(Date.UTC(2026, 11, 2, 3, 4, 5, 6))).toEqual({ date: '2026-12-02', time: '12:04:05.006' });
  });
  it('leadTime', () => {
    const sale = jst(2026, 12, 2, 12);
    expect(leadTime(sale, 5, jst(2026, 12, 2, 11))).toBe(sale - 300_000);
    expect(leadTime(sale, 5, jst(2026, 12, 2, 11, 58))).toBeNull(); // もう過ぎている
    expect(leadTime(sale, 0, jst(2026, 12, 2, 11))).toBeNull();
  });
  it('lateness is never negative', () => {
    expect(lateness(1000, 5000)).toBe(4000);
    expect(lateness(5000, 1000)).toBe(0);
  });
});
