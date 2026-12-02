import type { MetricRecord, Timestamps } from '../types';

export interface Stats {
  count: number;
  mean: number;
  median: number;
  p95: number;
  max: number;
  min: number;
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  // nearest-rank 法
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))] as number;
}

export function stats(values: number[]): Stats {
  const v = [...values].sort((a, b) => a - b);
  const n = v.length;
  if (n === 0) return { count: 0, mean: NaN, median: NaN, p95: NaN, max: NaN, min: NaN };
  const mean = v.reduce((a, b) => a + b, 0) / n;
  const median = n % 2 ? (v[(n - 1) / 2] as number) : ((v[n / 2 - 1] as number) + (v[n / 2] as number)) / 2;
  return { count: n, mean, median, p95: percentile(v, 95), max: v[n - 1] as number, min: v[0] as number };
}

const diff = (a?: number, b?: number): number | null =>
  a === undefined || b === undefined ? null : b - a;

/** 仕様で定義した各区間(ms) */
export function intervals(t: Timestamps) {
  return {
    restockToDetect: diff(t.T0, t.T1),
    detectToCart: diff(t.T1, t.T3),
    detectToCheckout: diff(t.T1, t.T4),
    total: diff(t.T0, t.T5),
  };
}

export type IntervalName = keyof ReturnType<typeof intervals>;

export function summarize(records: MetricRecord[]) {
  const names: IntervalName[] = ['restockToDetect', 'detectToCart', 'detectToCheckout', 'total'];
  const out: Record<string, Stats> = {};
  for (const name of names) {
    const vals = records
      .filter((r) => r.ok)
      .map((r) => intervals(r.timestamps)[name])
      .filter((x): x is number => x !== null);
    out[name] = stats(vals);
  }
  const successRate = records.length ? records.filter((r) => r.ok).length / records.length : NaN;
  return { runs: records.length, successRate, intervals: out };
}
