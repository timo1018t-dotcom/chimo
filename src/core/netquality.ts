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
