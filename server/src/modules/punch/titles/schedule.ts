import type { BusyScheduleSnapshot } from '../../calendar/entities/member-busy-snapshot.entity.js';
import type { TitleEngineMember } from './types.js';
import { DAY_MS, addShanghaiDays, formatDayKey, mergeIntervals, overlapSeconds, shanghaiDayStartMs, type ShanghaiParts, type TimeIntervalMs } from './time.js';
import type { UserDailyMetrics } from './metrics.js';

/** 西南石油大学（成都校区）标准 1–12 节作息（与客户端 src/shared/schedule.ts 对齐，用于课表展开与兜底）。 */
const SWPU_DEFAULT_SLOT_MAP: ReadonlyMap<number, { startTime: string; endTime: string }> = new Map([
  [1, { startTime: '08:00', endTime: '08:45' }],
  [2, { startTime: '08:50', endTime: '09:35' }],
  [3, { startTime: '09:50', endTime: '10:35' }],
  [4, { startTime: '10:40', endTime: '11:25' }],
  [5, { startTime: '11:30', endTime: '12:15' }],
  [6, { startTime: '14:30', endTime: '15:15' }],
  [7, { startTime: '15:20', endTime: '16:05' }],
  [8, { startTime: '16:20', endTime: '17:05' }],
  [9, { startTime: '17:10', endTime: '17:55' }],
  [10, { startTime: '19:00', endTime: '19:45' }],
  [11, { startTime: '19:50', endTime: '20:35' }],
  [12, { startTime: '20:40', endTime: '21:25' }],
]);

/** 未导入课表且同年级样本不足时的标准工作日白昼教学时段（1–5 节上午 + 6–9 节下午，不含午休与晚自习）。 */
const SWPU_STANDARD_DAYTIME_WINDOWS: ReadonlyArray<{ startHm: string; endHm: string }> = [
  { startHm: '08:00', endHm: '12:15' },
  { startHm: '14:30', endHm: '17:55' },
];


function parseHm(hm: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!m) return null;
  const hour = Number.parseInt(m[1], 10);
  const minute = Number.parseInt(m[2], 10);
  if (hour < 0 || hour > 24 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

function parseDateOnlyUtc(dateStr: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function computeScheduleWeekNumber(
  startDateStr: string,
  targetDateStr: string,
  weekStartDay: number,
): number {
  const start = parseDateOnlyUtc(startDateStr);
  const target = parseDateOnlyUtc(targetDateStr);
  if (!start || !target) return -1;
  const startIso = start.getUTCDay() === 0 ? 7 : start.getUTCDay();
  const resolveOffsetToWeekStart = () => {
    if (weekStartDay === 7) {
      if (startIso === 7) {
        return 0;
      }
      return startIso;
    }
    return startIso - 1;
  };
  const offsetToWeekStart = resolveOffsetToWeekStart();
  const alignedStartMs = start.getTime() - offsetToWeekStart * DAY_MS;
  const diffDays = Math.floor((target.getTime() - alignedStartMs) / DAY_MS);
  return Math.floor(diffDays / 7) + 1;
}

function getIsoWeekdayOfDayKey(dayKey: string): number {
  const d = parseDateOnlyUtc(dayKey);
  if (!d) return 1;
  const dow = d.getUTCDay();
  return dow === 0 ? 7 : dow;
}

/** 展开个人课表快照在指定自然日的上课区间（合并去重）与有课节次集合。 */
function expandPersonalScheduleDay(
  schedule: BusyScheduleSnapshot,
  dayKey: string,
): { inTerm: boolean; intervals: TimeIntervalMs[]; sections: Set<number> } {
  const sections = new Set<number>();
  if (!schedule || !Array.isArray(schedule.courses) || schedule.courses.length === 0) {
    return { inTerm: false, intervals: [], sections };
  }
  const week = computeScheduleWeekNumber(
    schedule.startDate,
    dayKey,
    schedule.weekStartDay === 7 ? 7 : 1,
  );
  const maxWeeks = schedule.totalWeeks > 0 ? schedule.totalWeeks : 24;
  if (week < 1 || week > maxWeeks) {
    return { inTerm: false, intervals: [], sections };
  }

  const isoDay = getIsoWeekdayOfDayKey(dayKey);
  const slotMap = new Map<number, { startTime: string; endTime: string }>(SWPU_DEFAULT_SLOT_MAP);
  for (const s of schedule.slots ?? []) {
    if (typeof s.section === 'number' && s.startTime && s.endTime) {
      slotMap.set(s.section, { startTime: s.startTime, endTime: s.endTime });
    }
  }

  const rawIntervals: TimeIntervalMs[] = [];
  for (const course of schedule.courses) {
    for (const meeting of course.meetings ?? []) {
      if (meeting.dayOfWeek !== isoDay) continue;
      if (!Array.isArray(meeting.weeks) || !meeting.weeks.includes(week)) continue;
      const startSec = Math.max(1, meeting.startSection);
      const endSec = Math.max(startSec, meeting.endSection);
      for (let sec = startSec; sec <= endSec; sec += 1) {
        sections.add(sec);
      }
      const startSlot = slotMap.get(startSec);
      const endSlot = slotMap.get(endSec);
      const startHm = parseHm(startSlot?.startTime ?? '08:00');
      const endHm = parseHm(endSlot?.endTime ?? '09:35');
      if (!startHm || !endHm) continue;
      const sMs = shanghaiDayStartMs(dayKey, startHm.hour, startHm.minute);
      const eMs = shanghaiDayStartMs(dayKey, endHm.hour, endHm.minute);
      if (eMs > sMs) {
        rawIntervals.push({ startMs: sMs, endMs: eMs });
      }
    }
  }

  return {
    inTerm: true,
    intervals: mergeIntervals(rawIntervals),
    sections,
  };
}

/** 计算成员在某天多个合法打卡片段与目标时间窗列表的总重叠秒数。 */
function computeIntervalsOverlapSeconds(
  sessions: ReadonlyArray<TimeIntervalMs>,
  windows: ReadonlyArray<TimeIntervalMs>,
): number {
  if (sessions.length === 0 || windows.length === 0) return 0;
  const mergedSessions = mergeIntervals([...sessions]);
  let total = 0;
  for (const s of mergedSessions) {
    for (const w of windows) {
      total += overlapSeconds(s.startMs, s.endMs, w.startMs, w.endMs);
    }
  }
  return total;
}


export type ScheduleResolveMode = 'personal' | 'grade-fallback' | 'standard-fallback';

export interface ResolvedClassDay {
  dayKey: string;
  intervals: TimeIntervalMs[];
  totalClassSec: number;
}

export interface ResolvedClassWeek {
  mode: ScheduleResolveMode;
  days: ResolvedClassDay[];
}

export interface ClassAttendanceWeekEval {
  mode: ScheduleResolveMode;
  classDays: number;
  honestHitDays: number;
  honestQualified: boolean;
  totalClassOverlapSec: number;
}

/** 判断一份课表快照是否具备有效课程与开学日期（用于区分“已导课表”与“未导课表”）。 */
export function hasValidScheduleSnapshot(
  schedule: BusyScheduleSnapshot | null | undefined,
): schedule is BusyScheduleSnapshot {
  return Boolean(
    schedule &&
      Array.isArray(schedule.courses) &&
      schedule.courses.length > 0 &&
      parseDateOnlyUtc(schedule.startDate) !== null,
  );
}

/** 统一解析某成员在指定一周（7 天）内的每日上课时间段：个人课表 → 同年级课表 → SWPU 标准作息。 */
export function resolveClassWindowsForWeek(
  member: TitleEngineMember,
  weekDayKeys: string[],
  gradePeerSchedules: ReadonlyArray<BusyScheduleSnapshot>,
): ResolvedClassWeek {
  // 1. 优先使用成员已导入的个人课表：若处于寒暑假或结课周（非教学周/无排课），直接返回空课日，不再穿透到兜底模式
  const personal = member.scheduleSnapshot;
  if (hasValidScheduleSnapshot(personal)) {
    const days: ResolvedClassDay[] = [];
    for (const dKey of weekDayKeys) {
      const expanded = expandPersonalScheduleDay(personal, dKey);
      const totalClassSec = expanded.intervals.reduce(
        (acc, it) => acc + Math.floor((it.endMs - it.startMs) / 1000),
        0,
      );
      if (totalClassSec > 0) {
        days.push({ dayKey: dKey, intervals: expanded.intervals, totalClassSec });
      }
    }
    return { mode: 'personal', days };
  }

  // 2. 第一级兜底：同年级已有 ≥ 2 名同学同步有效课表，按半数以上高频有课节次推断；
  //    若同年级课表均处于寒暑假或结课周（本周无课），直接返回空课日，不再穿透至标准兜底误发假期称号
  const validPeers = gradePeerSchedules.filter(hasValidScheduleSnapshot);
  if (validPeers.length >= 2) {
    const days: ResolvedClassDay[] = [];
    for (const dKey of weekDayKeys) {
      const sectionCounts = new Map<number, number>();
      let inTermCount = 0;
      for (const peerSched of validPeers) {
        const exp = expandPersonalScheduleDay(peerSched, dKey);
        if (!exp.inTerm) continue;
        inTermCount += 1;
        for (const sec of exp.sections) {
          sectionCounts.set(sec, (sectionCounts.get(sec) ?? 0) + 1);
        }
      }
      if (inTermCount < 2) continue;
      const minPeerVotes = Math.ceil(inTermCount / 2);
      const inferredIntervals: TimeIntervalMs[] = [];
      for (const [sec, count] of sectionCounts.entries()) {
        if (count < minPeerVotes) continue;
        const slot = SWPU_DEFAULT_SLOT_MAP.get(sec);
        if (!slot) continue;
        const sHm = parseHm(slot.startTime);
        const eHm = parseHm(slot.endTime);
        if (!sHm || !eHm) continue;
        const sMs = shanghaiDayStartMs(dKey, sHm.hour, sHm.minute);
        const eMs = shanghaiDayStartMs(dKey, eHm.hour, eHm.minute);
        if (eMs > sMs) inferredIntervals.push({ startMs: sMs, endMs: eMs });
      }
      const merged = mergeIntervals(inferredIntervals);
      const totalClassSec = merged.reduce(
        (acc, it) => acc + Math.floor((it.endMs - it.startMs) / 1000),
        0,
      );
      if (totalClassSec > 0) {
        days.push({ dayKey: dKey, intervals: merged, totalClassSec });
      }
    }
    return { mode: 'grade-fallback', days };
  }

  // 3. 第二级兜底：西南石油大学标准工作日白昼教学时段（周一至周五 08:00–12:15 & 14:30–17:55）
  const days: ResolvedClassDay[] = [];
  for (const dKey of weekDayKeys) {
    const weekday = getIsoWeekdayOfDayKey(dKey);
    if (weekday > 5) continue;
    const stdWindows: TimeIntervalMs[] = SWPU_STANDARD_DAYTIME_WINDOWS.map((w) => {
      const sHm = parseHm(w.startHm)!;
      const eHm = parseHm(w.endHm)!;
      return {
        startMs: shanghaiDayStartMs(dKey, sHm.hour, sHm.minute),
        endMs: shanghaiDayStartMs(dKey, eHm.hour, eHm.minute),
      };
    });
    const totalClassSec = stdWindows.reduce(
      (acc, it) => acc + Math.floor((it.endMs - it.startMs) / 1000),
      0,
    );
    days.push({ dayKey: dKey, intervals: stdWindows, totalClassSec });
  }
  return { mode: 'standard-fallback', days };
}

/** 同时评估成员在指定一周的「最老实之人」与「三好学生」课中打卡重叠情况。 */
export function evaluateClassAttendanceWeek(
  member: TitleEngineMember,
  weekDayKeys: string[],
  metrics: UserDailyMetrics,
  gradePeerSchedules: ReadonlyArray<BusyScheduleSnapshot>,
): ClassAttendanceWeekEval {
  const resolved = resolveClassWindowsForWeek(member, weekDayKeys, gradePeerSchedules);
  let honestHitDays = 0;
  let totalClassOverlapSec = 0;

  for (const day of resolved.days) {
    const overlapSec = computeIntervalsOverlapSeconds(
      metrics.dailyIntervals.get(day.dayKey) ?? [],
      day.intervals,
    );
    totalClassOverlapSec += overlapSec;

    const thresholdSec =
      resolved.mode === 'standard-fallback'
        ? 5400
        : Math.min(2700, Math.max(900, Math.floor(day.totalClassSec * 0.5)));
    if (overlapSec >= thresholdSec) {
      honestHitDays += 1;
    }
  }

  const classDays = resolved.days.length;
  // 个人/同年级课表模式：只要本周存在上课日且每一个上课日均达标即可解锁（兼容大三等每周仅 1–2 天有课的成员）
  const honestQualified =
    resolved.mode === 'standard-fallback'
      ? classDays >= 5 && honestHitDays >= 5
      : classDays > 0 && honestHitDays === classDays;

  return {
    mode: resolved.mode,
    classDays,
    honestHitDays,
    honestQualified,
    totalClassOverlapSec,
  };
}
