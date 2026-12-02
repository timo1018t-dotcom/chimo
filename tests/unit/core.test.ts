import { describe, expect, it } from 'vitest';
import { markNotified, shouldNotify } from '../../src/core/dedupe';
import { append, createEntry, sanitize, toCSV, toJSON } from '../../src/core/log';
import { intervals, percentile, stats, summarize } from '../../src/core/metrics';
import { isDuplicate, normalizeUrl, parseImport, validateProduct, validateSettings, validateUrl } from '../../src/core/validation';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import type { Product } from '../../src/types';

describe('log', () => {
  it('sanitize strips query/hash, emails, card-like numbers and tokens', () => {
    expect(sanitize('open https://x.test/p?token=abc#frag now')).toBe('open https://x.test/p now');
    expect(sanitize('mail me a.b+c@example.co.jp')).toBe('mail me [email]');
    expect(sanitize('card 4111 1111 1111 1111 ok')).toBe('card [number] ok');
    expect(sanitize('session ' + 'a'.repeat(40))).toBe('session [token]');
  });
  it('createEntry uses JST and rounds durations', () => {
    const e = createEntry(Date.UTC(2026, 11, 2, 3, 0, 0, 123), { product: 'P', event: 'E', state: 'S', durationMs: 12.6 });
    expect(e).toMatchObject({ date: '2026-12-02', time: '12:00:00.123', durationMs: 13 });
  });
  it('append keeps only the newest N entries', () => {
    let logs = [] as ReturnType<typeof createEntry>[];
    for (let i = 0; i < 10; i++) logs = append(logs, createEntry(i, { product: 'p', event: String(i), state: 's' }), 4);
    expect(logs.map((l) => l.event)).toEqual(['6', '7', '8', '9']);
  });
  it('CSV: BOM, header, quoting and formula-injection guard', () => {
    const logs = [createEntry(0, { product: 'a,b', event: '=SUM(1)', state: 's', error: 'say "hi"' })];
    const csv = toCSV(logs);
    expect(csv.startsWith('﻿date,time,product,event,state,durationMs,error\r\n')).toBe(true);
    expect(csv).toContain('"a,b"');
    expect(csv).toContain("'=SUM(1)");
    expect(csv).toContain('"say ""hi"""');
  });
  it('JSON round-trips', () => {
    const logs = [createEntry(0, { product: 'p', event: 'e', state: 's' })];
    expect(JSON.parse(toJSON(logs))).toEqual(logs);
  });
});

describe('dedupe', () => {
  it('suppresses repeats within ttl and allows after', () => {
    let m = {};
    expect(shouldNotify(m, 'k', 1000)).toBe(true);
    m = markNotified(m, 'k', 1000);
    expect(shouldNotify(m, 'k', 2000)).toBe(false);
    expect(shouldNotify(m, 'k', 1000 + 10 * 60_000)).toBe(true);
    expect(shouldNotify(m, 'other', 2000)).toBe(true);
  });
  it('bounds the map size', () => {
    let m = {};
    for (let i = 0; i < 80; i++) m = markNotified(m, `k${i}`, i, 50);
    expect(Object.keys(m).length).toBe(50);
    expect(m).not.toHaveProperty('k0');
    expect(m).toHaveProperty('k79');
  });
});

describe('metrics', () => {
  it('percentile (nearest rank) and stats', () => {
    const v = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(v, 95)).toBe(95);
    expect(percentile(v, 50)).toBe(50);
    expect(stats([1, 2, 3, 4])).toMatchObject({ mean: 2.5, median: 2.5, max: 4, min: 1, count: 4 });
    expect(stats([5, 1, 3])).toMatchObject({ median: 3 });
    expect(stats([]).count).toBe(0);
  });
  it('intervals follow the spec definitions', () => {
    const t = { T0: 100, T1: 130, T2: 135, T3: 160, T4: 200, T5: 230 };
    expect(intervals(t)).toEqual({ restockToDetect: 30, detectToCart: 30, detectToCheckout: 70, total: 130 });
    expect(intervals({ T1: 1 }).total).toBeNull();
  });
  it('summarize computes success rate and ignores failed runs in intervals', () => {
    const ok = (n: number) => ({ runId: String(n), ok: true, timestamps: { T0: 0, T1: n, T2: n, T3: n, T4: n * 2, T5: n * 3 } });
    const s = summarize([ok(10), ok(20), { runId: 'x', ok: false, timestamps: {} }]);
    expect(s.runs).toBe(3);
    expect(s.successRate).toBeCloseTo(2 / 3);
    expect(s.intervals['restockToDetect']?.mean).toBe(15);
  });
});

describe('validation', () => {
  const ext = 'chrome-extension://abc';
  it('validateUrl', () => {
    expect(validateUrl('https://www.mellojoyjapan.com/products/x')).toBeNull();
    expect(validateUrl('')).toMatch(/入力/);
    expect(validateUrl('not a url')).toMatch(/形式/);
    expect(validateUrl('http://example.com/')).toMatch(/https/);
    expect(validateUrl('javascript:alert(1)')).toMatch(/https/);
    expect(validateUrl('https://user:pw@example.com/')).toMatch(/ユーザー名/);
    expect(validateUrl('chrome-extension://abc/mock-store/product.html', ext)).toBeNull();
    expect(validateUrl('chrome-extension://zzz/x.html', ext)).toMatch(/https/);
  });
  it('normalizeUrl ignores hash, trailing slash and tracking params', () => {
    expect(normalizeUrl('https://A.test/p/?utm_source=x&b=1#h')).toBe(normalizeUrl('https://a.test/p?b=1'));
  });
  it('detects duplicates but not self', () => {
    const existing: Product[] = [{ id: 'a', name: 'n', url: 'https://x.test/p', quantity: 1, maxPrice: null, enabled: true }];
    expect(isDuplicate({ id: 'b', url: 'https://x.test/p/' }, existing)).toBe(true);
    expect(isDuplicate({ id: 'a', url: 'https://x.test/p' }, existing)).toBe(false);
  });
  it('validateProduct field rules', () => {
    const base = { id: 'a', url: 'https://x.test/p', name: 'n', quantity: 1, maxPrice: null as number | null };
    expect(validateProduct(base, []).ok).toBe(true);
    expect(validateProduct({ ...base, name: ' ' }, []).errors['name']).toBeTruthy();
    expect(validateProduct({ ...base, quantity: 0 }, []).errors['quantity']).toBeTruthy();
    expect(validateProduct({ ...base, quantity: 1.5 }, []).errors['quantity']).toBeTruthy();
    expect(validateProduct({ ...base, maxPrice: -1 }, []).errors['maxPrice']).toBeTruthy();
  });
  it('validateSettings', () => {
    expect(validateSettings(DEFAULT_SETTINGS).ok).toBe(true);
    expect(validateSettings({ ...DEFAULT_SETTINGS, saleTime: '25:00' }).errors['saleTime']).toBeTruthy();
    expect(validateSettings({ ...DEFAULT_SETTINGS, days: [] }).errors['days']).toBeTruthy();
    expect(validateSettings({ ...DEFAULT_SETTINGS, leadMinutes: 500 }).errors['leadMinutes']).toBeTruthy();
  });
  it('parseImport accepts our export and rejects foreign/garbage input', () => {
    const ok = JSON.stringify({ app: 'stock-assist', settings: DEFAULT_SETTINGS, product: { id: 'p', name: 'n', url: 'https://x.test/p', quantity: 1, maxPrice: null, enabled: true } });
    expect(parseImport(ok)?.product?.name).toBe('n');
    expect(parseImport('{"app":"other"}')).toBeNull();
    expect(parseImport('garbage')).toBeNull();
    expect(parseImport(JSON.stringify({ app: 'stock-assist', settings: { saleTime: 'zz' } }))).toBeNull();
  });
});
