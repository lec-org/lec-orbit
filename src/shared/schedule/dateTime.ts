import type { TimetableSlot } from './schemas';
import { SWPU_CHENGDU_DEFAULT_SLOTS } from './schemas';

// ───────────────────────────────────────────────────────────────────────────
// 日期、周次与时间工具（纯本地日期运算，避免 UTC 时区偏移导致差一天）
// ───────────────────────────────────────────────────────────────────────────

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatLocalDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseLocalDate(dateStr: string): Date {
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date(NaN);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
}

export function addDaysLocal(dateStr: string, days: number): string {
  const d = parseLocalDate(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  d.setDate(d.getDate() + days);
  return formatLocalDate(d);
}

/** 返回 date 所在周的起始日（周一或周日）的本地日期 */
export function getStartOfWeekLocal(date: Date, weekStartDay: 1 | 7 = 1): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const jsDay = d.getDay(); // 0=周日, 1=周一 ... 6=周六
  const offset = weekStartDay === 7 ? jsDay : (jsDay + 6) % 7;
  d.setDate(d.getDate() - offset);
  return d;
}

/** 根据参考日期与当前教学周（如 2026-11-27 第 13 周），反推第 1 周第 1 天日期（如 2026-08-31） */
export function inferTermStartDate(
  referenceDate: Date | string,
  classWeek: number,
  weekStartDay: 1 | 7 = 1,
): string {
  const ref = typeof referenceDate === 'string' ? parseLocalDate(referenceDate) : referenceDate;
  const safeRef = Number.isNaN(ref.getTime()) ? new Date() : ref;
  const safeWeek = Math.max(1, Math.min(30, Math.floor(classWeek || 1)));
  const thisWeekStart = getStartOfWeekLocal(safeRef, weekStartDay);
  thisWeekStart.setDate(thisWeekStart.getDate() - (safeWeek - 1) * 7);
  return formatLocalDate(thisWeekStart);
}

/** 根据开学第一周第一天计算某天属于第几周（基于 Date.UTC 纯日期差免疫 DST 夏令时偏移） */
export function computeWeekFromStartDate(
  startDate: string,
  now: Date = new Date(),
  weekStartDay: 1 | 7 = 1,
): number {
  const start = parseLocalDate(startDate);
  if (Number.isNaN(start.getTime())) return 1;
  const alignedStart = getStartOfWeekLocal(start, weekStartDay);
  const alignedUtc = Date.UTC(
    alignedStart.getFullYear(),
    alignedStart.getMonth(),
    alignedStart.getDate(),
  );
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.floor((todayUtc - alignedUtc) / 86_400_000);
  return Math.floor(diffDays / 7) + 1;
}

/** 用户在设置中调整「当前周」时，反推新的开学第一周第一天日期 */
export function computeStartDateFromWeek(
  targetWeek: number,
  now: Date = new Date(),
  weekStartDay: 1 | 7 = 1,
): string {
  return inferTermStartDate(now, targetWeek, weekStartDay);
}

export interface WeekDayColumn {
  /** ISO 星期：1=周一 ... 7=周日 */
  dayOfWeek: number;
  label: string;
  dateStr: string;
  month: number;
  dayOfMonth: number;
  isToday: boolean;
}

const WEEKDAY_LABELS: Record<number, string> = {
  1: '一',
  2: '二',
  3: '三',
  4: '四',
  5: '五',
  6: '六',
  7: '日',
};

export function getWeekdayName(dayOfWeek: number): string {
  return `周${WEEKDAY_LABELS[dayOfWeek] ?? '?'}`;
}

/** 计算指定周次的 7 天列头信息 */
export function getWeekDayColumns(
  startDate: string,
  week: number,
  weekStartDay: 1 | 7 = 1,
  now: Date = new Date(),
): WeekDayColumn[] {
  const start = parseLocalDate(startDate);
  const aligned = Number.isNaN(start.getTime())
    ? getStartOfWeekLocal(now, weekStartDay)
    : getStartOfWeekLocal(start, weekStartDay);
  const weekStart = new Date(aligned.getFullYear(), aligned.getMonth(), aligned.getDate() + (week - 1) * 7);
  const todayStr = formatLocalDate(now);
  const cols: WeekDayColumn[] = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
    const jsDay = d.getDay();
    const isoDay = jsDay === 0 ? 7 : jsDay;
    const dateStr = formatLocalDate(d);
    cols.push({
      dayOfWeek: isoDay,
      label: WEEKDAY_LABELS[isoDay] ?? '',
      dateStr,
      month: d.getMonth() + 1,
      dayOfMonth: d.getDate(),
      isToday: dateStr === todayStr,
    });
  }
  return cols;
}

/** 计算 HH:mm 字符串加减分钟数，限定在 00:00~23:59 */
export function addMinutesToTime(hhmm: string, deltaMinutes: number): string {
  const m = hhmm.match(/^(\d{2}):(\d{2})$/);
  if (!m) return hhmm;
  const total = Math.max(0, Math.min(23 * 60 + 59, Number(m[1]) * 60 + Number(m[2]) + deltaMinutes));
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

export function timeToMinutes(hhmm: string): number | null {
  const m = hhmm.match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** 根据固定上课时长联动更新指定节次或全表结束时间 */
export function applyFixedDurationToSlot(
  slots: TimetableSlot[],
  section: number,
  newStartTime: string,
  durationMinutes: number,
  fixedDurationEnabled: boolean,
): TimetableSlot[] {
  return slots.map((slot) => {
    if (slot.section !== section) return slot;
    return {
      ...slot,
      startTime: newStartTime,
      endTime: fixedDurationEnabled ? addMinutesToTime(newStartTime, durationMinutes) : slot.endTime,
    };
  });
}

/** 补齐时间表节次到目标最大节数，确保网格左侧每一节都有合理起止时间 */
export function ensureSlotsUpTo(
  slots: TimetableSlot[],
  maxSections: number,
  defaultDurationMinutes = 45,
): TimetableSlot[] {
  const bySection = new Map<number, TimetableSlot>();
  for (const slot of slots) {
    bySection.set(slot.section, slot);
  }
  const result: TimetableSlot[] = [];
  for (let sec = 1; sec <= maxSections; sec += 1) {
    const existing = bySection.get(sec);
    if (existing) {
      result.push(existing);
      continue;
    }
    const defaultMatch = SWPU_CHENGDU_DEFAULT_SLOTS.find((s) => s.section === sec);
    if (defaultMatch) {
      result.push({ ...defaultMatch });
      continue;
    }
    const prev = result[result.length - 1];
    const startTime = prev ? addMinutesToTime(prev.endTime, 5) : '08:00';
    result.push({
      section: sec,
      startTime,
      endTime: addMinutesToTime(startTime, defaultDurationMinutes),
    });
  }
  return result;
}
