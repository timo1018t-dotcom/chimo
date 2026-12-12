import type { StorageArea } from '../../storage/store';
import type { Kv } from './kv';

/**
 * Kv(GM ストレージ等)を、共通の Store が使う StorageArea として見せるアダプター。
 * GM ストレージは非同期でやり取りに時間がかかる可能性があるため、読み込みはページの生存中キャッシュする。
 * 他のタブで書き換えられた可能性があるので、画面が再び見えたとき(invalidate)にキャッシュを捨てる。
 * 書き込みは必ず Kv まで完了してから返す(永続化に失敗したまま進まない)。
 */
export interface CachedArea extends StorageArea {
  invalidate(): void;
}

export function kvArea(kv: Kv): CachedArea {
  const cache = new Map<string, unknown>();
  const MISSING = Symbol('missing');
  const keysOf = (k: string | string[]) => (Array.isArray(k) ? k : [k]);

  return {
    async get(keys) {
      const out: Record<string, unknown> = {};
      for (const k of keysOf(keys)) {
        if (!cache.has(k)) {
          const v = await kv.get<unknown>(k, MISSING);
          cache.set(k, v);
        }
        const v = cache.get(k);
        if (v !== MISSING) out[k] = structuredClone(v);
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        await kv.set(k, v);
        cache.set(k, structuredClone(v));
      }
    },
    async remove(keys) {
      for (const k of keysOf(keys)) {
        await kv.del(k);
        cache.set(k, MISSING);
      }
    },
    invalidate() {
      cache.clear();
    },
  };
}
