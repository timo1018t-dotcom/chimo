import { describe, expect, it } from 'vitest';
import { ALARM_LEAD, ALARM_SALE } from '../../src/background/service';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import { DEMO_PRODUCT, JST, LIVE_PRODUCT, makeService } from './helpers';

async function liveReady() {
  const ctx = makeService();
  await ctx.store.setProduct(LIVE_PRODUCT);
  await ctx.store.setSettings({ ...DEFAULT_SETTINGS, saleTime: '12:00', leadMinutes: 5 });
  return ctx;
}

describe('start / stop', () => {
  it('refuses to start without a product', async () => {
    const { service } = makeService();
    const r = await service.handle({ t: 'start', mode: 'live' });
    expect(r.ok).toBe(false);
  });

  it('live start schedules sale + lead alarms and creates a flow', async () => {
    const { service, store, env } = await liveReady();
    expect((await service.handle({ t: 'start', mode: 'live' })).ok).toBe(true);
    const run = await store.getRun();
    expect(run).toMatchObject({ running: true, mode: 'live', status: 'waiting', nextSaleAt: JST(2026, 12, 2, 12) });
    expect(env.alarms.get(ALARM_SALE)).toBe(JST(2026, 12, 2, 12));
    expect(env.alarms.get(ALARM_LEAD)).toBe(JST(2026, 12, 2, 11, 55));
    expect((await store.getFlow())?.step).toBe('watching');
    expect((await store.getLogs()).some((l) => l.event === '待機開始')).toBe(true);
  });

  it('demo start only accepts the mock store (never a real shop)', async () => {
    const { service } = makeService();
    const bad = await service.handle({ t: 'start', mode: 'demo', demoProduct: LIVE_PRODUCT });
    expect(bad.ok).toBe(false);
    const good = await service.handle({ t: 'start', mode: 'demo', demoProduct: DEMO_PRODUCT });
    expect(good.ok).toBe(true);
  });

  it('manual stop clears alarms and marks stopped', async () => {
    const { service, store, env } = await liveReady();
    await service.handle({ t: 'start', mode: 'live' });
    await service.handle({ t: 'stop' });
    expect(env.alarms.size).toBe(0);
    expect(await store.getRun()).toMatchObject({ running: false, status: 'stopped', lastError: null });
    expect((await store.getFlow())?.step).toBe('stopped');
  });

  it('halt stores the error, stops, and notifies with a solution', async () => {
    const { service, store, env } = await liveReady();
    await service.handle({ t: 'start', mode: 'live' });
    await service.handle({ t: 'halt', code: 'auth_required', reason: 'login' });
    expect(await store.getRun()).toMatchObject({ running: false, status: 'error', lastError: 'auth_required' });
    expect(env.notifications.at(-1)?.message).toContain('ログイン');
  });
});

describe('notifications', () => {
  it('does not notify twice for the same event key', async () => {
    const { service, env } = await liveReady();
    await service.handle({ t: 'start', mode: 'live' });
    const req = { t: 'notify', key: 'stock:r', title: 't', message: 'm', kind: 'stock' } as const;
    await service.handle(req);
    await service.handle(req);
    expect(env.notifications.length).toBe(1);
  });
  it('respects notifyLead / notifyStock toggles', async () => {
    const { service, store, env } = await liveReady();
    await store.setSettings({ ...DEFAULT_SETTINGS, notifyLead: false, notifyStock: false });
    await service.handle({ t: 'notify', key: 'a', title: 't', message: 'm', kind: 'lead' });
    await service.handle({ t: 'notify', key: 'b', title: 't', message: 'm', kind: 'stock' });
    expect(env.notifications.length).toBe(0);
    await service.handle({ t: 'notify', key: 'c', title: 't', message: 'm', kind: 'error' });
    expect(env.notifications.length).toBe(1); // エラー通知は常に出す
  });
  it('plays a sound only when enabled', async () => {
    const { service, store, env } = await liveReady();
    await service.handle({ t: 'notify', key: 'a', title: 't', message: 'm', kind: 'error' });
    expect(env.sounds).toBe(1);
    await store.setSettings({ ...DEFAULT_SETTINGS, soundEnabled: false });
    await service.handle({ t: 'notify', key: 'b', title: 't', message: 'm', kind: 'error' });
    expect(env.sounds).toBe(1);
  });
  it('sound test always plays', async () => {
    const { service, store, env } = await liveReady();
    await store.setSettings({ ...DEFAULT_SETTINGS, soundEnabled: false });
    await service.handle({ t: 'testSound' });
    expect(env.sounds).toBe(1);
  });
});

describe('alarms, sleep and restart', () => {
  it('lead alarm notifies; sale alarm notifies and schedules the next day', async () => {
    const { service, store, env } = await liveReady();
    await service.handle({ t: 'start', mode: 'live' });
    env.clock.t = JST(2026, 12, 2, 11, 55);
    await service.onAlarm(ALARM_LEAD, env.clock.t);
    expect(env.notifications.at(-1)?.title).toContain('まもなく');
    env.clock.t = JST(2026, 12, 2, 12);
    await service.onAlarm(ALARM_SALE, env.clock.t);
    expect(env.notifications.at(-1)?.title).toContain('販売開始');
    expect((await store.getRun()).nextSaleAt).toBe(JST(2026, 12, 3, 12));
    expect(env.alarms.get(ALARM_SALE)).toBe(JST(2026, 12, 3, 12));
  });

  it('a late alarm (PC slept) says so', async () => {
    const { service, env } = await liveReady();
    await service.handle({ t: 'start', mode: 'live' });
    env.clock.t = JST(2026, 12, 2, 12, 10);
    await service.onAlarm(ALARM_SALE, JST(2026, 12, 2, 12));
    expect(env.notifications.at(-1)?.message).toContain('遅れて');
  });

  it('restore after sleep/closed browser: reports the missed sale and reschedules', async () => {
    const { service, store, env } = await liveReady();
    await service.handle({ t: 'start', mode: 'live' });
    env.alarms.clear(); // Chrome が終了していた
    env.clock.t = JST(2026, 12, 2, 13);
    await service.restore();
    expect(env.notifications.at(-1)?.title).toContain('過ぎて');
    expect((await store.getRun()).nextSaleAt).toBe(JST(2026, 12, 3, 12));
    expect(env.alarms.has(ALARM_SALE)).toBe(true);
    expect((await store.getRun()).running).toBe(true);
  });

  it('restore after a Chrome restart recreates missing alarms from storage', async () => {
    const { service, env } = await liveReady();
    await service.handle({ t: 'start', mode: 'live' });
    env.alarms.clear();
    env.clock.t = JST(2026, 12, 2, 11, 30);
    await service.restore();
    expect(env.alarms.get(ALARM_SALE)).toBe(JST(2026, 12, 2, 12));
  });

  it('restore does nothing when not running', async () => {
    const { service, env } = await liveReady();
    await service.restore();
    expect(env.alarms.size).toBe(0);
  });

  it('changing settings while running reschedules', async () => {
    const { service, env } = await liveReady();
    await service.handle({ t: 'start', mode: 'live' });
    await service.handle({ t: 'saveSettings', settings: { ...DEFAULT_SETTINGS, saleTime: '18:00', leadMinutes: 10 } });
    expect(env.alarms.get(ALARM_SALE)).toBe(JST(2026, 12, 2, 18));
    expect(env.alarms.get(ALARM_LEAD)).toBe(JST(2026, 12, 2, 17, 50));
  });

  it('notification click opens the product page', async () => {
    const { service, env } = await liveReady();
    await service.handle({ t: 'start', mode: 'live' });
    await service.onNotificationClick('open:sale:1');
    expect(env.tabs).toEqual([LIVE_PRODUCT.url]);
    await service.onNotificationClick('n:other');
    expect(env.tabs.length).toBe(1);
  });
});

describe('flow updates from content scripts', () => {
  it('cartAttempted can never be reset (double-processing guard)', async () => {
    const { service, store } = await liveReady();
    await service.handle({ t: 'start', mode: 'live' });
    await service.handle({ t: 'flow', patch: { cartAttempted: true } });
    await service.handle({ t: 'flow', patch: { cartAttempted: false } });
    expect((await store.getFlow())?.cartAttempted).toBe(true);
  });
  it('ignores updates after stop', async () => {
    const { service, store } = await liveReady();
    await service.handle({ t: 'start', mode: 'live' });
    await service.handle({ t: 'stop' });
    await service.handle({ t: 'flow', patch: { step: 'carted' } });
    expect((await store.getFlow())?.step).toBe('stopped');
  });
  it('step done ends the run', async () => {
    const { service, store } = await liveReady();
    await service.handle({ t: 'start', mode: 'live' });
    await service.handle({ t: 'flow', patch: { step: 'done' } });
    expect((await store.getRun()).running).toBe(false);
  });
  it('records a benchmark metric for demo runs when T5 is set after T4', async () => {
    const { service, store, env } = makeService();
    await service.handle({ t: 'start', mode: 'demo', demoProduct: DEMO_PRODUCT });
    await service.handle({ t: 'flow', patch: { cartAttempted: true, detectedAt: 5, timestamps: { T0: 1, T1: 5, T2: 6, T3: 8, T4: 12 } } });
    env.clock.t = 20;
    await service.handle({ t: 'notify', key: 'checkout:x', title: 't', message: 'm', kind: 'checkout', markT5: true });
    const m = await store.getMetrics();
    expect(m.length).toBe(1);
    expect(m[0]).toMatchObject({ ok: true });
    expect(m[0]?.timestamps.T5).toBe(20);
  });
  it('ctx is inactive when stopped, active when running', async () => {
    const { service } = await liveReady();
    expect(((await service.handle({ t: 'ctx' })) as { data: { active: boolean } }).data.active).toBe(false);
    await service.handle({ t: 'start', mode: 'live' });
    expect(((await service.handle({ t: 'ctx' })) as { data: { active: boolean } }).data.active).toBe(true);
  });
});

describe('settings & products', () => {
  it('rejects invalid product and settings with field errors', async () => {
    const { service } = makeService();
    const a = await service.handle({ t: 'saveProduct', product: { ...LIVE_PRODUCT, url: 'ftp://x' } });
    expect(a.ok === false && a.errors?.['url']).toBeTruthy();
    const b = await service.handle({ t: 'saveSettings', settings: { ...DEFAULT_SETTINGS, saleTime: 'x' } });
    expect(b.ok === false && b.errors?.['saleTime']).toBeTruthy();
  });
  it('export → reset → import restores settings', async () => {
    const { service, store } = makeService();
    await service.handle({ t: 'saveProduct', product: LIVE_PRODUCT });
    await service.handle({ t: 'saveSettings', settings: { ...DEFAULT_SETTINGS, saleTime: '19:30' } });
    const exp = (await service.handle({ t: 'exportSettings' })) as { ok: true; data: string };
    await service.handle({ t: 'resetAll' });
    expect(await store.getProduct()).toBeNull();
    expect((await store.getSettings()).saleTime).toBe('12:00');
    expect((await service.handle({ t: 'importSettings', json: exp.data })).ok).toBe(true);
    expect((await store.getSettings()).saleTime).toBe('19:30');
    expect((await store.getProduct())?.name).toBe(LIVE_PRODUCT.name);
  });
  it('rejects a malformed import without changing anything', async () => {
    const { service, store } = makeService();
    await service.handle({ t: 'saveProduct', product: LIVE_PRODUCT });
    expect((await service.handle({ t: 'importSettings', json: '{"x":1}' })).ok).toBe(false);
    expect((await store.getProduct())?.name).toBe(LIVE_PRODUCT.name);
  });
  it('reset keeps logs; clearLogs removes them', async () => {
    const { service, store } = await liveReady();
    await service.handle({ t: 'start', mode: 'live' });
    await service.handle({ t: 'resetAll' });
    expect((await store.getLogs()).length).toBeGreaterThan(0);
    await service.handle({ t: 'clearLogs' });
    expect((await store.getLogs()).length).toBe(0);
  });
  it('logs never contain URL query strings or emails', async () => {
    const { store } = makeService();
    await store.addLog({ product: 'p', event: 'visit https://x.test/a?token=SECRET', state: 'a@b.com' });
    const raw = JSON.stringify(await store.getLogs());
    expect(raw).not.toContain('SECRET');
    expect(raw).not.toContain('a@b.com');
  });
});
