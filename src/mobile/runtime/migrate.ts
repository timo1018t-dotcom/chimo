import { DEFAULT_SETTINGS } from '../../core/defaults';
import type { Settings } from '../../types';
import type { Kv } from '../storage/kv';

/**
 * 保存データの移行(バージョンアップで設定が消えないようにする)。
 *   schema 0 → 1: PoC 版で保存した販売開始時刻を、正式版の設定へ引き継ぐ。
 * 新しい形式を追加するときは、ここに段階を足す。
 */
export const CURRENT_SCHEMA = 1;

export async function migrate(kv: Kv): Promise<{ from: number; to: number }> {
  const from = await kv.get<number>('schema', 0);
  if (from >= CURRENT_SCHEMA) return { from, to: from };

  if (from < 1) {
    const hasSettings = (await kv.get<unknown>('settings', null)) !== null;
    const poc = await kv.get<{ saleTime?: string } | null>('poc-state', null);
    if (!hasSettings && poc?.saleTime && /^([01]?\d|2[0-3]):[0-5]\d$/.test(poc.saleTime)) {
      const settings: Settings = { ...DEFAULT_SETTINGS, saleTime: poc.saleTime };
      await kv.set('settings', settings);
    }
  }
  await kv.set('schema', CURRENT_SCHEMA);
  return { from, to: CURRENT_SCHEMA };
}
