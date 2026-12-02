/**
 * 模擬ECサイトの状態。拡張機能のオリジン(chrome-extension://...)の localStorage に保存する。
 * 実在のサイトには一切アクセスしない。決済も行わない。
 */
export interface MockConfig {
  /** 在庫が復活する時刻 (epoch ms)。null なら復活しない(常に在庫なし。qty>0 かつ restockAt=0 で常に在庫あり) */
  restockAt: number | null;
  qty: number;
  price: number;
  ended: boolean;
  /** 順番待ちの秒数。0 で順番待ちなし */
  queueSec: number;
  serverError: boolean;
  /** 操作(カート追加など)の応答遅延 ms */
  latencyMs: number;
  authRequired: boolean;
  accessRestricted: boolean;
  /** 1注文あたりの購入上限 */
  perOrderLimit: number;
  /** 商品ページの構造変化(読み取り用の属性が別名になる) */
  structureChanged: boolean;
  /** チェックアウト画面に何ms表示してから次へ進むか */
  checkoutDwellMs: number;
  /** カートに別商品を混入させる(意図しない商品選択の再現) */
  injectOtherItem: boolean;
}

export const DEFAULT_CONFIG: MockConfig = {
  restockAt: null,
  qty: 5,
  price: 3300,
  ended: false,
  queueSec: 0,
  serverError: false,
  latencyMs: 0,
  authRequired: false,
  accessRestricted: false,
  perOrderLimit: 2,
  structureChanged: false,
  checkoutDwellMs: 150,
  injectOtherItem: false,
};

export interface MockCart {
  qty: number;
  other: boolean;
}

const K = { config: 'mock:config', cart: 'mock:cart', session: 'mock:session', queue: 'mock:queueStart' };

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? ({ ...fallback, ...JSON.parse(raw) } as T) : fallback;
  } catch {
    return fallback;
  }
}

export const getConfig = (): MockConfig => read(K.config, DEFAULT_CONFIG);
export const setConfig = (patch: Partial<MockConfig>): void =>
  localStorage.setItem(K.config, JSON.stringify({ ...getConfig(), ...patch }));
export const getCart = (): MockCart => read(K.cart, { qty: 0, other: false });
export const setCart = (c: MockCart): void => localStorage.setItem(K.cart, JSON.stringify(c));
export const isLoggedIn = (): boolean => localStorage.getItem(K.session) === '1';
export const setLoggedIn = (v: boolean): void => localStorage.setItem(K.session, v ? '1' : '0');
export const getQueueStart = (): number | null => {
  const v = localStorage.getItem(K.queue);
  return v ? Number(v) : null;
};
export const setQueueStart = (v: number | null): void =>
  v === null ? localStorage.removeItem(K.queue) : localStorage.setItem(K.queue, String(v));

export function resetAll(config: Partial<MockConfig> = {}): void {
  localStorage.removeItem(K.cart);
  localStorage.removeItem(K.session);
  localStorage.removeItem(K.queue);
  localStorage.setItem(K.config, JSON.stringify({ ...DEFAULT_CONFIG, ...config }));
}

export type Stock = 'in' | 'out' | 'ended';

export function stockAt(cfg: MockConfig, now: number): Stock {
  if (cfg.ended) return 'ended';
  if (cfg.qty <= 0) return 'out';
  if (cfg.restockAt !== null && now < cfg.restockAt) return 'out';
  return 'in';
}

export const PRODUCTS = {
  'limited-01': { title: '限定ぬいぐるみ「ステラ」(模擬商品)', limited: true },
  'regular-02': { title: '通常販売マグカップ(模擬商品)', limited: false },
} as const;
export type ProductId = keyof typeof PRODUCTS;
