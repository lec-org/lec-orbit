import type { ScheduleDetail, TimetableSlot } from './schemas';
import { computeWeekFromStartDate, formatLocalDate, timeToMinutes } from './dateTime';
import { resolveMeetingTimeRange } from './ical';

// ───────────────────────────────────────────────────────────────────────────
// 课前提醒纯函数决策引擎（对标 reminders.ts 风格）
// ───────────────────────────────────────────────────────────────────────────

export interface ClassReminderInput {
  now: Date;
  detail: ScheduleDetail | null;
  sentKeys: ReadonlySet<string>;
}

export interface ClassReminderNotice {
  key: string;
  title: string;
  body: string;
  courseName: string;
  location: string;
  startTime: string;
}

/** 评估当前时间是否需要发出课前提醒（命中 [0, reminderMinutes] 窗口且今日非节假日） */
export function evaluateClassReminder(input: ClassReminderInput): ClassReminderNotice | null {
  const { now, detail, sentKeys } = input;
  if (!detail || !detail.schedule.reminderEnabled) return null;

  const { schedule, timetable, courses } = detail;
  const todayStr = formatLocalDate(now);
  if (schedule.holidays.includes(todayStr)) return null;

  const currentWeek = computeWeekFromStartDate(schedule.startDate, now, schedule.weekStartDay);
  if (currentWeek < 1 || currentWeek > schedule.totalWeeks) return null;

  const jsDay = now.getDay();
  const todayIso = jsDay === 0 ? 7 : jsDay;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  for (const course of courses) {
    for (const meeting of course.meetings) {
      if (meeting.dayOfWeek !== todayIso) continue;
      if (!meeting.weeks.includes(currentWeek)) continue;

      const { startTime } = resolveMeetingTimeRange(meeting, timetable);
      const startMinutes = timeToMinutes(startTime);
      if (startMinutes == null) continue;

      const diff = startMinutes - nowMinutes;
      if (diff > 0 && diff <= schedule.reminderMinutes) {
        const key = `class:${schedule.id}:${meeting.id}:${todayStr}:${startTime}`;
        if (sentKeys.has(key)) continue;
        return {
          key,
          title: `${diff} 分钟后上课：${course.name}`,
          body: [
            `${startTime}（第 ${meeting.startSection}-${meeting.endSection} 节）`,
            meeting.location ? `地点：${meeting.location}` : '',
            meeting.teacher ? `教师：${meeting.teacher}` : '',
          ]
            .filter(Boolean)
            .join(' · '),
          courseName: course.name,
          location: meeting.location,
          startTime,
        };
      }
    }
  }

  return null;
}

/**
 * 计算当前时间在离散「节次课表」纵轴中的像素 Y 坐标：
 * - 上课期间：按当前节的起止时间线性插值定位到对应行内部；
 * - 课间 / 午休 / 晚休：自动停靠在上一节与下一节的交界线上；
 * - 开课前 30 分钟内贴顶、最后一节下课后 30 分钟内贴底，深夜不在课表时段返回 null。
 */
export function computeScheduleNowLineTop(
  slots: readonly TimetableSlot[],
  nowMinutes: number,
  rowHeight: number,
): number | null {
  if (slots.length === 0 || rowHeight <= 0) return null;
  const parsed = slots
    .map((slot, index) => {
      const start = timeToMinutes(slot.startTime);
      const end = timeToMinutes(slot.endTime);
      return start != null && end != null ? { index, start, end } : null;
    })
    .filter((item): item is { index: number; start: number; end: number } => item !== null);
  if (parsed.length === 0) return null;

  const first = parsed[0]!;
  const last = parsed[parsed.length - 1]!;
  const totalHeight = slots.length * rowHeight;

  if (nowMinutes < first.start) {
    return first.start - nowMinutes <= 30 ? 2 : null;
  }
  if (nowMinutes > last.end) {
    return nowMinutes - last.end <= 30 ? totalHeight - 2 : null;
  }

  for (let i = 0; i < parsed.length; i += 1) {
    const cur = parsed[i]!;
    if (nowMinutes >= cur.start && nowMinutes <= cur.end) {
      const ratio = (nowMinutes - cur.start) / Math.max(1, cur.end - cur.start);
      return cur.index * rowHeight + ratio * rowHeight;
    }
    const next = parsed[i + 1];
    if (next && nowMinutes > cur.end && nowMinutes < next.start) {
      return (cur.index + 1) * rowHeight;
    }
  }

  return null;
}
