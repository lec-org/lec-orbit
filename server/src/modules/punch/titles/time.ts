const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
export const DAY_MS = 86_400_000;
export const MAX_VALID_SESSION_SECONDS = 18_000;
export const ONE_HOUR_SECONDS = 3_600;
export const FOUR_HOURS_SECONDS = 4 * 3_600;
export const FIVE_HOURS_SECONDS = 5 * 3_600;
export const THIRTY_FIVE_HOURS_SECONDS = 35 * 3_600;
export const FIFTY_HOURS_SECONDS = 50 * 3_600;
export const DEFAULT_CARD_CATALOG_SIZE = 21;

/** 上海时区（UTC+8）日期分量结构。 */
export interface ShanghaiParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number; // 0..23
  weekday: number; // 1=周一 .. 7=周日
}

export interface TimeIntervalMs {
  startMs: number;
  endMs: number;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatDayKey(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** 将毫秒时间戳转为上海时间（UTC+8）分量。 */
export function getShanghaiParts(ms: number): ShanghaiParts {
  const shifted = new Date(ms + SHANGHAI_OFFSET_MS);
  const dow = shifted.getUTCDay();
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    weekday: dow === 0 ? 7 : dow,
  };
}

/** 将上海自然日 YYYY-MM-DD（可选小时与分钟）转为对应 UTC 毫秒时间戳。 */
export function shanghaiDayStartMs(dayKey: string, hour = 0, minute = 0): number {
  const [y, m, d] = dayKey.split('-').map((v) => Number.parseInt(v, 10));
  return Date.UTC(y, m - 1, d, hour, minute, 0, 0) - SHANGHAI_OFFSET_MS;
}

/** 获取指定毫秒时间戳对应的上海自然日 YYYY-MM-DD。 */
export function shanghaiDayKeyOfMs(ms: number): string {
  const p = getShanghaiParts(ms);
  return formatDayKey(p.year, p.month, p.day);
}

/** 获取指定毫秒时间戳所在上海考核周的周一日期 YYYY-MM-DD。 */
export function shanghaiWeekKeyOfMs(ms: number): string {
  const p = getShanghaiParts(ms);
  const mondayUtcMs = Date.UTC(p.year, p.month - 1, p.day - (p.weekday - 1));
  const m = new Date(mondayUtcMs);
  return formatDayKey(m.getUTCFullYear(), m.getUTCMonth() + 1, m.getUTCDate());
}

/** 对上海自然日 YYYY-MM-DD 加减天数。 */
export function addShanghaiDays(dayKey: string, delta: number): string {
  const [y, m, d] = dayKey.split('-').map((v) => Number.parseInt(v, 10));
  const next = new Date(Date.UTC(y, m - 1, d + delta));
  return formatDayKey(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}

/** 返回指定年月的总天数（1..12）。 */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 获取指定上海时间对应“上个月 1 号前一天 00:00”的 Date，用于拉取称号回溯会话。 */
export function getTitleLookbackStartDate(now: Date): Date {
  const p = getShanghaiParts(now.getTime());
  const prevYear = p.month === 1 ? p.year - 1 : p.year;
  const prevMonth = p.month === 1 ? 12 : p.month - 1;
  const prevMonthFirstKey = formatDayKey(prevYear, prevMonth, 1);
  return new Date(shanghaiDayStartMs(addShanghaiDays(prevMonthFirstKey, -1)));
}

/** 计算区间 [startMs, endMs] 与 [winStartMs, winEndMs] 的重叠秒数。 */
export function overlapSeconds(startMs: number, endMs: number, winStartMs: number, winEndMs: number): number {
  const s = Math.max(startMs, winStartMs);
  const e = Math.min(endMs, winEndMs);
  return e > s ? Math.floor((e - s) / 1000) : 0;
}

/** 合并重叠或首尾相接的时间区间，避免连堂/重叠课重复计入重叠秒数。 */
export function mergeIntervals(intervals: TimeIntervalMs[]): TimeIntervalMs[] {
  if (intervals.length <= 1) return intervals.filter((i) => i.endMs > i.startMs);
  const sorted = [...intervals]
    .filter((i) => i.endMs > i.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  const merged: TimeIntervalMs[] = [];
  for (const cur of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && cur.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, cur.endMs);
    } else {
      merged.push({ startMs: cur.startMs, endMs: cur.endMs });
    }
  }
  return merged;
}
