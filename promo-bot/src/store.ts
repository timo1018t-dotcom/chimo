import type { D1Database, Mode, Platform } from './types.ts';
import type { HistoryEntry } from './bank.ts';

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const r = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return r?.value ?? null;
}
export async function setSetting(db: D1Database, key: string, value: string, nowIso: string): Promise<void> {
  await db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').bind(key, value, nowIso).run();
}
export async function deleteSetting(db: D1Database, key: string): Promise<void> {
  await db.prepare('DELETE FROM settings WHERE key = ?').bind(key).run();
}

export async function logEvent(db: D1Database, level: 'info' | 'warn' | 'error', kind: string, detail: string, nowIso: string): Promise<void> {
  await db.prepare('INSERT INTO event_log (created_at, level, kind, detail) VALUES (?, ?, ?, ?)').bind(nowIso, level, kind, detail.slice(0, 1000)).run();
}

export interface SlotRef { productId: string; platform: Platform; slotKey: string; mode: Mode }

export async function slotExists(db: D1Database, s: SlotRef): Promise<boolean> {
  const r = await db.prepare('SELECT 1 AS x FROM post_log WHERE product_id = ? AND platform = ? AND slot_key = ? AND mode = ?').bind(s.productId, s.platform, s.slotKey, s.mode).first();
  return !!r;
}

/** 枠を確保する。すでに行があれば false(= 別の実行が処理済み。やり直さない)。 */
export async function claimSlot(db: D1Database, s: SlotRef, row: { createdAt: string; bankId: string; status: string; text?: string; detail?: string }): Promise<boolean> {
  const r = await db.prepare('INSERT OR IGNORE INTO post_log (created_at, product_id, platform, bank_id, slot_key, mode, status, text, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(row.createdAt, s.productId, s.platform, row.bankId, s.slotKey, s.mode, row.status, row.text ?? null, row.detail ?? null).run();
  return (r.meta.changes ?? 0) > 0;
}
export async function finishSlot(db: D1Database, s: SlotRef, status: 'posted' | 'failed', remoteId: string | null, detail: string | null): Promise<void> {
  await db.prepare('UPDATE post_log SET status = ?, remote_id = ?, detail = ? WHERE product_id = ? AND platform = ? AND slot_key = ? AND mode = ?')
    .bind(status, remoteId, detail, s.productId, s.platform, s.slotKey, s.mode).run();
}

const USED = "('posted','planned','posting')";
// 送ったか確認できなかった(Buffer の照合で見つからなかった)枠。文面は「使った」ことにして、同じ文面を続けて出さない。
const UNCONFIRMED = "(status = 'failed' AND detail LIKE 'unconfirmed:%')";

/** 文面ごとの最終使用日時(同じモードの履歴だけ見る)と、直前に使った文面のID。 */
export async function getHistory(db: D1Database, productId: string, platform: Platform, mode: Mode): Promise<{ map: Map<string, HistoryEntry>; lastBankId?: string }> {
  const rows = await db.prepare(`SELECT bank_id, MAX(created_at) AS last_at FROM post_log WHERE product_id = ? AND platform = ? AND mode = ? AND (status IN ${USED} OR ${UNCONFIRMED}) GROUP BY bank_id`).bind(productId, platform, mode).all<{ bank_id: string; last_at: string }>();
  const map = new Map<string, HistoryEntry>();
  for (const r of rows.results) map.set(r.bank_id, { bankId: r.bank_id, lastAtMs: Date.parse(r.last_at) });
  const last = await db.prepare(`SELECT bank_id FROM post_log WHERE product_id = ? AND platform = ? AND mode = ? AND (status IN ${USED} OR ${UNCONFIRMED}) ORDER BY created_at DESC, id DESC LIMIT 1`).bind(productId, platform, mode).first<{ bank_id: string }>();
  return { map, lastBankId: last?.bank_id };
}

/** その日(日本時間)に出した(出す予定の)文面のID。 */
export async function bankIdsOnDate(db: D1Database, platform: Platform, mode: Mode, dateStr: string): Promise<string[]> {
  const r = await db.prepare(`SELECT bank_id FROM post_log WHERE platform = ? AND mode = ? AND substr(slot_key, 1, 10) = ? AND status IN ${USED}`).bind(platform, mode, dateStr).all<{ bank_id: string }>();
  return (r.results ?? []).map((x) => x.bank_id);
}
/** 直近に出した(出す予定の)文面の本文。類似の連投を避けるために使う。 */
export async function recentTexts(db: D1Database, platform: Platform, mode: Mode, n: number): Promise<string[]> {
  const r = await db.prepare(`SELECT text FROM post_log WHERE platform = ? AND mode = ? AND status IN ${USED} AND text IS NOT NULL ORDER BY id DESC LIMIT ?`).bind(platform, mode, n).all<{ text: string }>();
  return (r.results ?? []).map((x) => x.text);
}

/** そのアカウント(プラットフォーム)の、その日(日本時間)の投稿数。製品をまたいで数える。 */
export async function countOnDate(db: D1Database, platform: Platform, mode: Mode, dateStr: string): Promise<number> {
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM post_log WHERE platform = ? AND mode = ? AND substr(slot_key, 1, 10) = ? AND status IN ${USED}`).bind(platform, mode, dateStr).first<{ n: number }>();
  return r?.n ?? 0;
}
export async function lastUsedAtMs(db: D1Database, platform: Platform, mode: Mode): Promise<number | null> {
  const r = await db.prepare(`SELECT MAX(created_at) AS t FROM post_log WHERE platform = ? AND mode = ? AND status IN ${USED}`).bind(platform, mode).first<{ t: string | null }>();
  return r?.t ? Date.parse(r.t) : null;
}
