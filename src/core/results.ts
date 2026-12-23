import type { LogEntry } from '../types';
import { stats, type Stats } from './metrics';
import { canonName } from './text';

/** 利用者が手で記録した購入の結果(ツールは、購入の完了を自動では判断しない。支払いの確定もしない) */
export interface PurchaseRecord {
  ts: string;
  date: string;
  time: string;
  product: string;
  ok: boolean;
}
export const MAX_RECORDS = 200;

export const addRecord = (records: readonly PurchaseRecord[], r: PurchaseRecord, max = MAX_RECORDS): PurchaseRecord[] => [...records, r].slice(-max);

/** 保存してある記録が正しい形のものだけ残す(壊れていれば捨てる) */
export function validRecords(x: unknown): PurchaseRecord[] {
  if (!Array.isArray(x)) return [];
  return x
    .filter((r): r is PurchaseRecord => !!r && typeof r.ts === 'string' && typeof r.date === 'string' && typeof r.time === 'string' && typeof r.product === 'string' && typeof r.ok === 'boolean')
    .slice(-MAX_RECORDS);
}

export interface ProductScore {
  /** 表示用の名前(いちばん新しいログの書き方) */
  name: string;
  /** 見つけた(カートに入れた・チェックアウトを開いた)回数 */
  found: number;
  /** 見つけるまでの時間(販売開始から。ms)。ログの所要時間から集計 */
  detect: Stats;
  /** 手で記録した購入の結果 */
  bought: number;
  missed: number;
}

/** 実測の所要時間(ms)の種類。「見つけるまで」と、画面への到達・処理の遅れは、混ぜずに別々に集計する */
export type DurationKind = 'detect' | 'cart' | 'checkout' | 'queue' | 'lag';
export const DURATION_LABEL: Record<DurationKind, string> = {
  detect: '商品を見つけるまで(販売開始から)',
  cart: 'カート画面に着くまで(販売開始から)',
  checkout: 'チェックアウト画面に着くまで(販売開始から)',
  queue: '順番待ちの画面に着くまで(販売開始から)',
  lag: '販売開始時刻のあと、ツールが処理を始めるまでの遅れ',
};

/** ログ1件の所要時間の種類。所要時間が無い・どれにも当てはまらないものは null(集計に入れない) */
export function durationKind(l: LogEntry): DurationKind | null {
  if (typeof l.durationMs !== 'number' || !Number.isFinite(l.durationMs) || l.durationMs < 0) return null;
  if (l.state === 'in_stock') return 'detect';
  if (l.state === 'arrive') {
    if (l.event.startsWith('カート画面')) return 'cart';
    if (l.event.startsWith('チェックアウト画面')) return 'checkout';
    if (l.event.startsWith('順番待ちの画面')) return 'queue';
    return null;
  }
  if ((l.state === 'waiting' || l.state === 'late') && /^(販売開始時刻|休止中に販売開始時刻)/.test(l.event)) return 'lag';
  return null;
}

/** 到達・失敗・手動の結果の件数(区別して数える。「買えた」は、手で記録したものだけ) */
export interface Outcomes {
  /** 停止・エラーの記録 */
  failed: number;
  /** 順番待ちの画面に着いた回数(決済ではありません) */
  queued: number;
  /** チェックアウト画面に着いた回数(支払いの確定ではありません) */
  checkout: number;
  /** 手で記録: 買えた / 買えなかった */
  bought: number;
  missed: number;
}

export interface Scoreboard {
  /** 種類別の所要時間の集計(実測。既存のログを読むだけで、新しい通信はしない) */
  kinds: Record<DurationKind, Stats>;
  outcomes: Outcomes;
  /** ログ全体: 見つけるまでの時間の集計(既存のログの所要時間。新しい通信はしない) */
  detect: Stats;
  /** 停止・エラーの記録の数 */
  stops: number;
  products: ProductScore[];
  bought: number;
  missed: number;
}

/** 見つけた記録: 状態が in_stock で、所要時間がある(コントローラーが「販売開始から…ms」と残すもの) */
const isDetect = (l: LogEntry): boolean => l.state === 'in_stock' && typeof l.durationMs === 'number' && Number.isFinite(l.durationMs);

/** ログと、手で記録した結果から、成績を集計する。商品は、名前の表記ゆれ(型番・種類は厳密)をそろえてまとめる */
export function scoreboard(logs: readonly LogEntry[], records: readonly PurchaseRecord[]): Scoreboard {
  const by = new Map<string, { name: string; ms: number[]; bought: number; missed: number }>();
  const slot = (name: string) => {
    const k = canonName(name) || '(名前なし)';
    let e = by.get(k);
    if (!e) by.set(k, (e = { name, ms: [], bought: 0, missed: 0 }));
    e.name = name || e.name;
    return e;
  };
  const all: number[] = [];
  for (const l of logs) {
    if (!isDetect(l)) continue;
    all.push(l.durationMs as number);
    slot(l.product).ms.push(l.durationMs as number);
  }
  for (const r of records) {
    const e = slot(r.product);
    if (r.ok) e.bought++;
    else e.missed++;
  }
  const products = [...by.values()].map((e) => ({ name: e.name, found: e.ms.length, detect: stats(e.ms), bought: e.bought, missed: e.missed }));
  const byKind: Record<DurationKind, number[]> = { detect: [], cart: [], checkout: [], queue: [], lag: [] };
  for (const l of logs) {
    const k = durationKind(l);
    if (k) byKind[k].push(l.durationMs as number);
  }
  const arrived = (label: string) => logs.filter((l) => l.state === 'arrive' && l.event.startsWith(label)).length;
  return {
    kinds: { detect: stats(byKind.detect), cart: stats(byKind.cart), checkout: stats(byKind.checkout), queue: stats(byKind.queue), lag: stats(byKind.lag) },
    outcomes: {
      failed: logs.filter((l) => l.state === 'error').length,
      queued: arrived('順番待ちの画面'),
      checkout: arrived('チェックアウト画面'),
      bought: records.filter((r) => r.ok).length,
      missed: records.filter((r) => !r.ok).length,
    },
    detect: stats(all),
    stops: logs.filter((l) => l.state === 'error').length,
    products,
    bought: records.filter((r) => r.ok).length,
    missed: records.filter((r) => !r.ok).length,
  };
}
