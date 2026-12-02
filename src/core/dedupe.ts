/** 通知の重複防止。同じイベントキーは ttl の間は再通知しない。 */
export type NotifiedMap = Record<string, number>;

export function shouldNotify(
  map: NotifiedMap,
  key: string,
  now: number,
  ttlMs = 10 * 60_000,
): boolean {
  const last = map[key];
  return last === undefined || now - last >= ttlMs;
}

export function markNotified(map: NotifiedMap, key: string, now: number, keep = 50): NotifiedMap {
  const next: NotifiedMap = { ...map, [key]: now };
  const keys = Object.keys(next);
  if (keys.length <= keep) return next;
  keys.sort((a, b) => (next[a] ?? 0) - (next[b] ?? 0));
  for (const k of keys.slice(0, keys.length - keep)) delete next[k];
  return next;
}
