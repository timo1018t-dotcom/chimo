import type { LogEntry } from '../types';
import { toJst } from './scheduler';

export const MAX_LOG_ENTRIES = 1000;

/**
 * ログに書く文字列から、個人情報・認証情報になり得るものを除去する。
 *  - URL のクエリ文字列とハッシュ(トークン等が入り得る)
 *  - メールアドレス
 *  - 12桁以上の連続数字(カード番号等)
 *  - 長い英数字トークン
 */
export function sanitize(text: string): string {
  return text
    .replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/g, '$1')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\b\d(?:[ -]?\d){11,18}\b/g, '[number]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[token]')
    .slice(0, 300);
}

export interface NewLog {
  product: string;
  event: string;
  state: string;
  durationMs?: number;
  error?: string;
}

export function createEntry(now: number, input: NewLog): LogEntry {
  const jst = toJst(now);
  const entry: LogEntry = {
    ts: new Date(now).toISOString(),
    date: jst.date,
    time: jst.time,
    product: sanitize(input.product),
    event: sanitize(input.event),
    state: sanitize(input.state),
  };
  if (input.durationMs !== undefined) entry.durationMs = Math.round(input.durationMs);
  if (input.error) entry.error = sanitize(input.error);
  return entry;
}

export function append(logs: LogEntry[], entry: LogEntry, max = MAX_LOG_ENTRIES): LogEntry[] {
  const next = [...logs, entry];
  return next.length > max ? next.slice(next.length - max) : next;
}

const CSV_HEADER = ['date', 'time', 'product', 'event', 'state', 'durationMs', 'error'] as const;

/** CSV インジェクション対策: 先頭が = + - @ の値には ' を付ける */
function csvCell(v: string | number | undefined): string {
  let s = v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCSV(logs: LogEntry[]): string {
  const rows = logs.map((l) => CSV_HEADER.map((k) => csvCell(l[k])).join(','));
  // 先頭の BOM は Excel で日本語を文字化けさせないため
  return '﻿' + [CSV_HEADER.join(','), ...rows].join('\r\n') + '\r\n';
}

export function toJSON(logs: LogEntry[]): string {
  return JSON.stringify(logs, null, 2);
}
