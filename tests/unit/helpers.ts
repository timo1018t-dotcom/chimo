import { Service, type Env } from '../../src/background/service';
import { MemoryArea, Store } from '../../src/storage/store';
import type { Product } from '../../src/types';

export const JST = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h - 9, mi, s);

export interface FakeEnv extends Env {
  clock: { t: number };
  notifications: { id: string; title: string; message: string; sticky: boolean }[];
  sounds: number;
  alarms: Map<string, number>;
  tabs: string[];
}

export function makeEnv(start = JST(2026, 12, 2, 11)): FakeEnv {
  const clock = { t: start };
  let n = 0;
  const env: FakeEnv = {
    clock,
    notifications: [],
    sounds: 0,
    alarms: new Map(),
    tabs: [],
    now: () => clock.t,
    uuid: () => `run-${++n}`,
    version: '1.0.0-test',
    extensionOrigin: 'chrome-extension://abc',
    async notify(id, title, message, sticky) {
      env.notifications.push({ id, title, message, sticky });
    },
    async playSound() {
      env.sounds++;
    },
    async setAlarm(name, when) {
      env.alarms.set(name, when);
    },
    async hasAlarm(name) {
      return env.alarms.has(name);
    },
    async clearAlarms() {
      env.alarms.clear();
    },
    async openTab(url) {
      env.tabs.push(url);
    },
  };
  return env;
}

export function makeService(start?: number) {
  const area = new MemoryArea();
  const store = new Store(area);
  const env = makeEnv(start);
  const service = new Service(store, env);
  return { area, store, env, service };
}

export const LIVE_PRODUCT: Product = {
  id: 'p1',
  name: 'テスト商品',
  url: 'https://www.mellojoyjapan.com/products/test',
  quantity: 1,
  maxPrice: 5000,
  enabled: true,
};

export const DEMO_PRODUCT: Product = {
  id: 'demo',
  name: '模擬商品',
  url: 'chrome-extension://abc/mock-store/product.html?id=limited-01',
  quantity: 1,
  maxPrice: 5000,
  enabled: true,
};
