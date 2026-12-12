import { ChiikawaAdapter } from './chiikawa';
import { MellojoyAdapter } from './mellojoy';
import { MockStoreAdapter } from './mock';
import type { SiteAdapter } from './types';

/**
 * 新しいサイトに対応するときは、ここにアダプターを追加するだけでよい。
 * (どのお店で動くかは、配布物ごとの @match と対象ドメインの一覧で決まる。scripts/build-mobile.mjs の --store)
 */
export const ADAPTERS: SiteAdapter[] = [MockStoreAdapter, MellojoyAdapter, ChiikawaAdapter];

export function findAdapter(url: string | URL): SiteAdapter | null {
  let u: URL;
  try {
    u = typeof url === 'string' ? new URL(url) : url;
  } catch {
    return null;
  }
  return ADAPTERS.find((a) => a.matches(u)) ?? null;
}

export type { SiteAdapter } from './types';
