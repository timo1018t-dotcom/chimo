/**
 * ユーザースクリプト用の保存ストレージ。
 * 優先順: GM.getValue/setValue(非同期) → GM_getValue/GM_setValue(同期) → localStorage → メモリ
 * Userscripts(iOS)は非同期の GM.* のみ、Violentmonkey/Tampermonkey は GM_* 形式が使えるため、両方に対応する。
 */
export type KvKind = 'GM.*' | 'GM_*' | 'localStorage' | 'memory';

export interface Kv {
  readonly kind: KvKind;
  get<T>(key: string, fallback: T): Promise<T>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
}

export interface KvEnv {
  gm?: {
    getValue?: (k: string, d?: unknown) => Promise<unknown>;
    setValue?: (k: string, v: unknown) => Promise<void>;
    deleteValue?: (k: string) => Promise<void>;
  };
  gmGet?: (k: string, d?: unknown) => unknown;
  gmSet?: (k: string, v: unknown) => void;
  gmDel?: (k: string) => void;
  local?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}

const PREFIX = 'stock-assist:';

function parse<T>(raw: unknown, fallback: T): T {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'string') return raw as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function createKv(env: KvEnv): Kv {
  const gm = env.gm;
  if (gm && typeof gm.getValue === 'function' && typeof gm.setValue === 'function') {
    const { getValue, setValue } = gm;
    return {
      kind: 'GM.*',
      get: async (k, d) => parse(await getValue.call(gm, PREFIX + k), d),
      set: async (k, v) => void (await setValue.call(gm, PREFIX + k, JSON.stringify(v))),
      del: async (k) => void (await gm.deleteValue?.(PREFIX + k)),
    };
  }
  if (typeof env.gmGet === 'function' && typeof env.gmSet === 'function') {
    const { gmGet, gmSet, gmDel } = env;
    return {
      kind: 'GM_*',
      get: async (k, d) => parse(await gmGet(PREFIX + k), d),
      set: async (k, v) => gmSet(PREFIX + k, JSON.stringify(v)),
      del: async (k) => gmDel?.(PREFIX + k),
    };
  }
  const local = env.local;
  if (local) {
    try {
      local.setItem(`${PREFIX}__probe`, '1');
      local.removeItem(`${PREFIX}__probe`);
      return {
        kind: 'localStorage',
        get: async (k, d) => parse(local.getItem(PREFIX + k), d),
        set: async (k, v) => local.setItem(PREFIX + k, JSON.stringify(v)),
        del: async (k) => local.removeItem(PREFIX + k),
      };
    } catch {
      /* プライベートブラウズ等で使えない → メモリへ */
    }
  }
  const mem = new Map<string, string>();
  return {
    kind: 'memory',
    get: async (k, d) => parse(mem.get(k), d),
    set: async (k, v) => void mem.set(k, JSON.stringify(v)),
    del: async (k) => void mem.delete(k),
  };
}
