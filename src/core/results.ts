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

export interface Scoreboard {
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
  return {
    detect: stats(all),
    stops: logs.filter((l) => l.state === 'error').length,
    products,
    bought: records.filter((r) => r.ok).length,
    missed: records.filter((r) => !r.ok).length,
  };
}
