import { DEFAULT_SETTINGS, IDLE_RUN } from '../core/defaults';
import type { NotifiedMap } from '../core/dedupe';
import { append, createEntry, MAX_LOG_ENTRIES, type NewLog } from '../core/log';
import type { FlowState, LogEntry, MetricRecord, Product, RunState, Settings } from '../types';

/** chrome.storage.local と互換の最小インターフェース(テストでは Memory 実装を使う) */
export interface StorageArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export class MemoryArea implements StorageArea {
  data: Record<string, unknown> = {};
  async get(keys: string | string[]) {
    const ks = Array.isArray(keys) ? keys : [keys];
    const out: Record<string, unknown> = {};
    for (const k of ks) if (k in this.data) out[k] = structuredClone(this.data[k]);
    return out;
  }
  async set(items: Record<string, unknown>) {
    for (const [k, v] of Object.entries(items)) this.data[k] = structuredClone(v);
  }
  async remove(keys: string | string[]) {
    for (const k of Array.isArray(keys) ? keys : [keys]) delete this.data[k];
  }
}

export const KEYS = {
  settings: 'settings',
  product: 'product',
  demoProduct: 'demoProduct',
  run: 'run',
  flow: 'flow',
  logs: 'logs',
  notified: 'notified',
  metrics: 'metrics',
} as const;

export const MAX_METRICS = 300;

/** 型付きのストア。状態は SW のメモリに持たず、必ずここへ保存する(SW は止まるため)。 */
export class Store {
  constructor(private area: StorageArea) {}

  /** 「読む → 足す → 書く」の処理を1つずつ行う(同時に走ると、片方が消える。画面から直接書くログも、ここを通る) */
  private chain: Promise<unknown> = Promise.resolve();
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async read<T>(key: string, fallback: T): Promise<T> {
    const r = await this.area.get(key);
    return key in r ? (r[key] as T) : fallback;
  }

  async getSettings(): Promise<Settings> {
    return { ...DEFAULT_SETTINGS, ...(await this.read<Partial<Settings>>(KEYS.settings, {})) };
  }
  setSettings(s: Settings) {
    return this.area.set({ [KEYS.settings]: s });
  }

  getProduct(): Promise<Product | null> {
    return this.read<Product | null>(KEYS.product, null);
  }
  async setProduct(p: Product | null) {
    if (p === null) await this.area.remove(KEYS.product);
    else await this.area.set({ [KEYS.product]: p });
  }

  getDemoProduct(): Promise<Product | null> {
    return this.read<Product | null>(KEYS.demoProduct, null);
  }
  async setDemoProduct(p: Product | null) {
    if (p === null) await this.area.remove(KEYS.demoProduct);
    else await this.area.set({ [KEYS.demoProduct]: p });
  }

  async getRun(): Promise<RunState> {
    return { ...IDLE_RUN, ...(await this.read<Partial<RunState>>(KEYS.run, {})) };
  }
  setRun(r: RunState) {
    return this.area.set({ [KEYS.run]: r });
  }
  patchRun(patch: Partial<RunState>): Promise<RunState> {
    return this.locked(async () => {
      const next = { ...(await this.getRun()), ...patch };
      await this.setRun(next);
      return next;
    });
  }

  getFlow(): Promise<FlowState | null> {
    return this.read<FlowState | null>(KEYS.flow, null);
  }
  setFlow(f: FlowState | null) {
    return f === null ? this.area.remove(KEYS.flow) : this.area.set({ [KEYS.flow]: f });
  }

  getLogs(): Promise<LogEntry[]> {
    return this.read<LogEntry[]>(KEYS.logs, []);
  }
  addLog(input: NewLog, now = Date.now()): Promise<LogEntry> {
    return this.locked(async () => {
      const entry = createEntry(now, input);
      await this.area.set({ [KEYS.logs]: append(await this.getLogs(), entry, MAX_LOG_ENTRIES) });
      return entry;
    });
  }
  clearLogs() {
    return this.area.set({ [KEYS.logs]: [] });
  }

  getNotified(): Promise<NotifiedMap> {
    return this.read<NotifiedMap>(KEYS.notified, {});
  }
  setNotified(m: NotifiedMap) {
    return this.area.set({ [KEYS.notified]: m });
  }

  getMetrics(): Promise<MetricRecord[]> {
    return this.read<MetricRecord[]>(KEYS.metrics, []);
  }
  addMetric(m: MetricRecord): Promise<void> {
    return this.locked(async () => {
      const cur = await this.getMetrics();
      const next = [...cur, m];
      await this.area.set({ [KEYS.metrics]: next.slice(-MAX_METRICS) });
    });
  }
  clearMetrics() {
    return this.area.set({ [KEYS.metrics]: [] });
  }

  /** 初期設定へのリセット(ログは残す) */
  async resetAll() {
    await this.area.remove([
      KEYS.settings,
      KEYS.product,
      KEYS.demoProduct,
      KEYS.run,
      KEYS.flow,
      KEYS.notified,
    ]);
  }
}

export const chromeArea: StorageArea = {
  get: (k) => chrome.storage.local.get(k),
  set: (i) => chrome.storage.local.set(i),
  remove: (k) => chrome.storage.local.remove(k),
};
