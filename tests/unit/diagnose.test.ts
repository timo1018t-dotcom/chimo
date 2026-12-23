import { describe, expect, it } from 'vitest';
import { classifyFailure, preflight } from '../../src/core/diagnose';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import type { LogEntry, Product, RunState } from '../../src/types';
import { JST } from './helpers';

const now = JST(2026, 12, 2, 10);
const settings = { ...DEFAULT_SETTINGS, saleTime: '12:00', autoPurchase: true };
const product: Product = { id: 'p1', name: '大福', url: 'https://www.mellojoyjapan.com/', quantity: 2, maxPrice: 3000, enabled: true, titleKeyword: '大福' };
const run: RunState = { running: true, mode: 'live', status: 'waiting', startedAt: now, nextSaleAt: null, lastSaleAt: null, lastError: null };
const log = (state: string, event: string, error?: string): LogEntry => ({ ts: '', date: '2026-12-02', time: '10:00:00.000', product: 'x', event, state, ...(error ? { error } : {}) });

describe('販売前診断 preflight', () => {
  it('問題が無ければ、要修正は無い', () => {
    const c = preflight({ now, settings, product, run, flow: null });
    expect(c.filter((x) => x.level === 'ng')).toEqual([]);
    expect(c.find((x) => x.id === 'time')?.detail).toContain('12:00');
    expect(c.find((x) => x.id === 'quantity')?.detail).toContain('2');
    expect(c.find((x) => x.id === 'auto')?.level).toBe('ok');
  });
  it('商品なし・時刻なし・数量の誤りを見つける', () => {
    expect(preflight({ now, settings, product: null, run, flow: null }).find((x) => x.id === 'product')?.level).toBe('ng');
    expect(preflight({ now, settings: { ...settings, days: [] }, product, run, flow: null }).find((x) => x.id === 'time')?.level).toBe('ng');
    expect(preflight({ now, settings, product: { ...product, quantity: 0 }, run, flow: null }).find((x) => x.id === 'quantity')?.level).toBe('ng');
  });
  it('価格上限なし・自動購入オフは注意。カート操作が済みなら注意。制限中は要修正', () => {
    const c = preflight({ now, settings: { ...settings, autoPurchase: false }, product: { ...product, maxPrice: null }, run: { ...run, blockedUntil: now + 1000 }, flow: { runId: 'r', step: 'carted', cartAttempted: true, detectedAt: 1, timestamps: {}, stopCode: null } });
    expect(c.find((x) => x.id === 'price')?.level).toBe('warn');
    expect(c.find((x) => x.id === 'auto')?.level).toBe('warn');
    expect(c.find((x) => x.id === 'cart')?.level).toBe('warn');
    expect(c.find((x) => x.id === 'blocked')?.level).toBe('ng');
  });
});

describe('失敗の分類 classifyFailure', () => {
  it('エラーのログから、コードと根拠を返す', () => {
    const f = classifyFailure([log('waiting', '待機開始'), log('error', '自動停止', 'access_restricted: 429')], run, null);
    expect(f).toMatchObject({ category: 'access_restricted', certain: true });
    expect(f.evidence[0]).toContain('access_restricted');
  });
  it('根拠が無ければ「不明」と返す(推測しない)', () => {
    const f = classifyFailure([log('waiting', '待機開始')], run, null);
    expect(f).toMatchObject({ category: 'unknown', certain: false, evidence: [] });
  });
  it('通信切断・休止中の経過は、その旨を返す', () => {
    expect(classifyFailure([log('offline', '通信が切断')], run, null).category).toBe('offline');
    expect(classifyFailure([log('late', '休止中に販売開始時刻を過ぎました')], run, null).category).toBe('late');
  });
});
