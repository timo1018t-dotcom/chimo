import { stats, type Stats } from './metrics';

/**
 * 通信品質: 既存のHTTPリクエスト1回ごとの、実測の所要ms(送ってから返事が来るまで)。
 * 「販売開始からの経過ms」(ログの所要時間)とは別のもので、混ぜない。
 * 保存するのは、種別・所要ms・結果だけ(URL・商品名・個人情報は保存しない)。種別ごとに直近 MAX_SAMPLES 件まで。
 * 中央値などは、いつも生のサンプルから計算する(集約済みの値の中央値を、さらに集計することはしない)。
 */
export type NetKind = 'list' | 'product' | 'cart' | 'add' | 'other';
export const NET_KINDS: NetKind[] = ['list', 'product', 'cart', 'add', 'other'];
export const NET_LABEL: Record<NetKind, string> = {
  list: '一覧ページ',
  product: '商品データ',
  cart: 'カートの確認',
  add: 'カートに追加',
  other: 'その他',
};
export const MAX_SAMPLES = 100;

/** 結果: 0=返事あり(成功)・1=返事あり(HTTPエラー 400以上)・2=通信エラー・3=タイムアウト(打ち切り) */
export type NetResult = 0 | 1 | 2 | 3;
/** [所要ms, 結果] */
export type NetSample = [number, NetResult];
export type NetStore = Record<NetKind, NetSample[]>;

export const emptyNet = (): NetStore => ({ list: [], product: [], cart: [], add: [], other: [] });

/** URLのパスから、通信の種別を決める(URL自体は残さない) */
export function netKind(url: string): NetKind {
  let p = '';
  try {
    p = new URL(url, 'https://x.invalid').pathname.toLowerCase();
  } catch {
    return 'other';
  }
  if (/^\/cart\/add(\.js)?$/.test(p)) return 'add';
  if (/^\/cart\.js$/.test(p)) return 'cart';
  if (/\/products\/[^/]+\.js$/.test(p)) return 'product';
  if (/\.(json|js)$/.test(p)) return 'other';
  return 'list';
}

export function addSample(store: NetStore, kind: NetKind, ms: number, result: NetResult): NetStore {
  if (!Number.isFinite(ms) || ms < 0) return store;
  return { ...store, [kind]: [...store[kind], [Math.round(Math.min(ms, 600_000)), result] as NetSample].slice(-MAX_SAMPLES) };
}

/** 保存してある内容から、正しい形のサンプルだけ残す(壊れていれば捨てる) */
export function validNet(x: unknown): NetStore {
  const out = emptyNet();
  if (!x || typeof x !== 'object') return out;
  for (const k of NET_KINDS) {
    const a = (x as Record<string, unknown>)[k];
    if (!Array.isArray(a)) continue;
    out[k] = a
      .filter((s): s is NetSample => Array.isArray(s) && typeof s[0] === 'number' && Number.isFinite(s[0]) && s[0] >= 0 && (s[1] === 0 || s[1] === 1 || s[1] === 2 || s[1] === 3))
      .slice(-MAX_SAMPLES);
  }
  return out;
}

export interface NetSummary {
  /** 記録した回数(エラー・タイムアウトを含む) */
  count: number;
  /** 返事が届いた通信の所要ms(中央値・最大)。返事が無かったもの(通信エラー・タイムアウト)は含めない */
  answered: Stats;
  /** HTTPエラー(400以上の返事) */
  httpErrors: number;
  /** 通信エラー */
  errors: number;
  timeouts: number;
}

export function summarize(samples: readonly NetSample[]): NetSummary {
  const answered = samples.filter((s) => s[1] === 0 || s[1] === 1).map((s) => s[0]);
  return {
    count: samples.length,
    answered: stats(answered),
    httpErrors: samples.filter((s) => s[1] === 1).length,
    errors: samples.filter((s) => s[1] === 2).length,
    timeouts: samples.filter((s) => s[1] === 3).length,
  };
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * fetch を包んで、実測の所要msを記録する。追加の通信はしない。返事・エラーはそのまま呼び出し元に返す(購入処理を待たせない)。
 * 記録(record)は同期で軽い処理だけにする。
 */
export function measured(inner: FetchFn, record: (kind: NetKind, ms: number, result: NetResult) => void, now: () => number = () => performance.now()): FetchFn {
  return async (input, init) => {
    const kind = netKind(input);
    const t0 = now();
    try {
      const res = await inner(input, init);
      try {
        record(kind, now() - t0, res.status >= 400 ? 1 : 0);
      } catch {
        /* 記録の失敗は、購入の流れに影響させない */
      }
      return res;
    } catch (e) {
      const aborted = (e as { name?: string } | null)?.name === 'AbortError' || init?.signal?.aborted === true;
      try {
        record(kind, now() - t0, aborted ? 3 : 2);
      } catch {
        /* 同上 */
      }
      throw e;
    }
  };
}

// ---------------------------------------------------------------- 保存(未保存分の退避・併合)
/**
 * 保存の方針:
 * - 測定のたびに、未保存の分(差分)だけを localStorage に「同期で」退避する(画面遷移・終了で非同期の保存が間に合わなくても残る)。
 * - 本保存は、まとめて・あとで行う。保存のたびに最新の保存値を読み直し、差分だけを足す(他のタブの古い全件で上書きしない)。
 * - 二重に数えないよう、ページごとの連番(測定の順番)と「どこまで保存したか」(_w)で判定する。再読み込み・重複したイベント・
 *   他のタブによる回収があっても、同じ測定は1回しか入らない。
 * - 保存するのは 連番・種別・所要ms・結果 だけ(URL・個人情報なし)。
 */
export type PendingSample = [seq: number, kind: NetKind, ms: number, result: NetResult];
export const NET_KEY = 'net-quality';
export const PENDING_PREFIX = 'stock-assist:net-pending:';
export const MAX_PENDING = 300;
export const MAX_PAGES = 20;

export interface NetKv {
  get<T>(key: string, fallback: T): Promise<T>;
  set(key: string, value: unknown): Promise<void>;
}
export interface NetLocal {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
  key(i: number): string | null;
  readonly length: number;
}

function validWater(x: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!x || typeof x !== 'object') return out;
  for (const [k, v] of Object.entries(x as Record<string, unknown>)) if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  return Object.fromEntries(Object.entries(out).slice(-MAX_PAGES));
}

export function validPending(x: unknown): PendingSample[] {
  if (!Array.isArray(x)) return [];
  return x
    .filter(
      (s): s is PendingSample =>
        Array.isArray(s) && Number.isFinite(s[0]) && NET_KINDS.includes(s[1]) && typeof s[2] === 'number' && Number.isFinite(s[2]) && s[2] >= 0 && (s[3] === 0 || s[3] === 1 || s[3] === 2 || s[3] === 3),
    )
    .slice(-MAX_PENDING);
}

/** 保存してある値に、あるページの未保存の差分だけを足す(そのページで保存済みの連番より後のものだけ) */
export function applyPending(stored: unknown, pageId: string, samples: readonly PendingSample[]): NetStore & { _w: Record<string, number> } {
  let store = validNet(stored);
  const w = validWater((stored as { _w?: unknown } | null | undefined)?._w);
  const mark = w[pageId] ?? -1;
  let max = mark;
  for (const s of samples) {
    if (s[0] <= mark) continue;
    store = addSample(store, s[1], s[2], s[3]);
    max = Math.max(max, s[0]);
  }
  if (max !== mark) {
    delete w[pageId];
    w[pageId] = max;
  }
  return { ...store, _w: Object.fromEntries(Object.entries(w).slice(-MAX_PAGES)) };
}

export interface NetSink {
  /** 保存してある値を読み、前のページが退避したままの未保存分を回収する */
  load(): Promise<void>;
  record(kind: NetKind, ms: number, result: NetResult): void;
  /** 未保存分を、同期で退避したうえで、保存を始める(pagehide・非表示・終了のとき) */
  flush(): Promise<void>;
  /** 画面に出す値(保存済み + 未保存) */
  view(): NetStore;
  dispose(): void;
}

export function createNetSink(o: { kv: NetKv; local?: NetLocal | null; pageId: string; delayMs?: number; retryMs?: number }): NetSink {
  const { kv, local, pageId } = o;
  const delayMs = o.delayMs ?? 5000;
  const retryMs = o.retryMs ?? 30_000;
  const myKey = PENDING_PREFIX + pageId;
  let committed: NetStore = emptyNet();
  let pending: PendingSample[] = [];
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<void> = Promise.resolve();
  let disposed = false;

  const persist = (): void => {
    try {
      if (!local) return;
      if (pending.length === 0) local.removeItem(myKey);
      else local.setItem(myKey, JSON.stringify({ s: pending }));
    } catch {
      /* 退避できなくても、メモリと通常の保存は続ける */
    }
  };
  const schedule = (ms: number): void => {
    if (timer !== null || disposed) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, ms);
  };

  const commit = async (id: string, samples: readonly PendingSample[]): Promise<void> => {
    // 保存のたびに最新の保存値を読み直し、差分だけを足す
    const merged = applyPending(await kv.get<unknown>(NET_KEY, {}), id, samples);
    await kv.set(NET_KEY, merged);
    committed = validNet(merged);
  };

  const doFlush = async (): Promise<void> => {
    if (pending.length === 0) return;
    const batch = pending.slice();
    const top = batch[batch.length - 1]?.[0] ?? -1;
    try {
      await commit(pageId, batch);
      pending = pending.filter((s) => s[0] > top);
      persist();
    } catch {
      schedule(retryMs); // 失敗しても退避は残る。あとで再試行する
    }
  };
  function flush(): Promise<void> {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    persist(); // 同期の退避(保存が間に合わなくても残す)
    chain = chain.then(doFlush, doFlush);
    return chain;
  }

  const recover = async (): Promise<void> => {
    if (!local) return;
    const keys: string[] = [];
    try {
      for (let i = 0; i < local.length; i++) {
        const k = local.key(i);
        if (k && k.startsWith(PENDING_PREFIX) && k !== myKey) keys.push(k);
      }
    } catch {
      return;
    }
    for (const k of keys.slice(0, MAX_PAGES)) {
      try {
        const raw = local.getItem(k);
        const samples = validPending((raw ? (JSON.parse(raw) as { s?: unknown }) : {}).s);
        if (samples.length) await commit(k.slice(PENDING_PREFIX.length), samples);
        local.removeItem(k);
      } catch {
        /* 回収できなければ残す(次回また試す) */
      }
    }
  };

  return {
    async load() {
      try {
        committed = validNet(await kv.get<unknown>(NET_KEY, {}));
      } catch {
        committed = emptyNet();
      }
      chain = chain.then(recover, recover);
      await chain;
    },
    record(kind, ms, result) {
      if (!Number.isFinite(ms) || ms < 0) return;
      pending.push([seq++, kind, Math.round(Math.min(ms, 600_000)), result]);
      if (pending.length > MAX_PENDING) pending = pending.slice(-MAX_PENDING);
      persist();
      schedule(delayMs);
    },
    flush,
    view() {
      let s = committed;
      for (const p of pending) s = addSample(s, p[1], p[2], p[3]);
      return s;
    },
    dispose() {
      void flush();
      disposed = true;
    },
  };
}
