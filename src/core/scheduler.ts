/**
 * 販売開始スケジュールの計算(純粋関数)。
 * 時刻はすべて日本時間(JST, UTC+9, 夏時間なし)として扱う。
 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

export function parseTime(hhmm: string): { h: number; m: number } | null {
  const mt = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!mt) return null;
  return { h: Number(mt[1]), m: Number(mt[2]) };
}

/** JST の暦日の 0:00 に相当する epoch(ms) */
function jstMidnight(epochMs: number): number {
  const shifted = epochMs + JST_OFFSET_MS;
  return Math.floor(shifted / DAY_MS) * DAY_MS - JST_OFFSET_MS;
}

function jstWeekday(epochMs: number): number {
  return new Date(epochMs + JST_OFFSET_MS).getUTCDay();
}

/**
 * now より後で最初に訪れる販売開始時刻 (epoch ms)。
 * 条件に合う曜日が無い、または時刻が不正な場合は null。
 * now ちょうどの時刻は「過去」として次回に送る。
 */
export function nextSaleTime(now: number, hhmm: string, days: number[]): number | null {
  const t = parseTime(hhmm);
  if (!t || days.length === 0) return null;
  const base = jstMidnight(now);
  for (let i = 0; i <= 7; i++) {
    const candidate = base + i * DAY_MS + (t.h * 60 + t.m) * 60 * 1000;
    if (candidate > now && days.includes(jstWeekday(candidate))) return candidate;
  }
  return null;
}

/**
 * 今日(日本時間)が販売日で、販売開始時刻をすでに過ぎているか。
 * 過ぎていれば、その時刻(epoch ms)を返す。そうでなければ null。
 * 「開始」を押したのが販売開始時刻より後のときに、すぐ開始するかどうかの判定に使う。
 */
export function saleTimePassedToday(now: number, hhmm: string, days: number[]): number | null {
  const t = parseTime(hhmm);
  if (!t || days.length === 0) return null;
  const at = jstMidnight(now) + (t.h * 60 + t.m) * 60 * 1000;
  return at <= now && days.includes(jstWeekday(at)) ? at : null;
}

export function formatCountdown(ms: number): string {
  if (ms <= 0) return '00:00:00';
  const total = Math.floor(ms / 1000);
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d > 0 ? `${d}日 ` : ''}${pad(h)}:${pad(m)}:${pad(s)}`;
}

export interface JstParts {
  date: string;
  time: string;
}

export function toJst(epochMs: number): JstParts {
  const d = new Date(epochMs + JST_OFFSET_MS);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}`,
  };
}

/** 通知時刻(販売開始の leadMinutes 分前)。過ぎていれば null */
export function leadTime(saleAt: number, leadMinutes: number, now: number): number | null {
  if (leadMinutes <= 0) return null;
  const t = saleAt - leadMinutes * 60_000;
  return t > now ? t : null;
}

/** アラームが予定よりどれだけ遅れて発火したか。スリープ復帰などの検知に使う */
export function lateness(scheduledAt: number, firedAt: number): number {
  return Math.max(0, firedAt - scheduledAt);
}

export const LATE_THRESHOLD_MS = 60_000;

/** 日本時間の時刻 "HH:MM:SS"(ログ用) */
export function jstClock(t: number): string {
  return new Date(t + 9 * 3600_000).toISOString().slice(11, 19);
}
