// その日の「投稿枠」の時刻を決める。日付・製品・プラットフォームから決まる擬似乱数なので、何度計算しても同じ結果(= Cron が15分ごとに動いても重複しない)。
import type { Platform, PlatformPolicy } from './types.ts';
import { fnv1a, jstMidnightUtcMs, mulberry32 } from './text.ts';

/** 1日・1プラットフォーム(アカウント)あたりの絶対上限。設定でこれを超えられない。 */
export const HARD_MAX_POSTS_PER_DAY = 12;
/** 枠の時刻から、この時間を過ぎたら「見送り」とする(障害のあとに、変な時刻に投稿しない)。 */
export const CATCHUP_MS = 3 * 3600_000;

export interface Slot { index: number; key: string; atMs: number }

export function planDay(productId: string, platform: Platform, dateStr: string, policy: PlatformPolicy): Slot[] {
  const n = Math.max(0, Math.min(Math.floor(policy.postsPerDay), HARD_MAX_POSTS_PER_DAY));
  if (n === 0 || policy.windows.length === 0) return [];
  const rng = mulberry32(fnv1a(`${productId}|${platform}|${dateStr}`));
  const base = jstMidnightUtcMs(dateStr);
  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const wi = n === 1 ? Math.floor(rng() * policy.windows.length) : i % policy.windows.length;
    const w = policy.windows[wi];
    const startMin = w.startHour * 60;
    const endMin = w.endHour * 60;
    const m = startMin + Math.floor(rng() * Math.max(1, endMin - startMin));
    times.push(base + m * 60_000);
  }
  times.sort((a, b) => a - b);
  for (let i = 1; i < times.length; i++) {
    const minGap = policy.minIntervalHours * 3600_000;
    if (times[i] - times[i - 1] < minGap) times[i] = times[i - 1] + minGap;
  }
  return times.map((atMs, index) => ({ index, key: `${dateStr}#${index}`, atMs }));
}
