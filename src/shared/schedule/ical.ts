import type { ScheduleDetail, ScheduleMeeting, ScheduleTimetable } from './schemas';
import { ensureSlotsUpTo, formatLocalDate, getStartOfWeekLocal, parseLocalDate } from './dateTime';

// ───────────────────────────────────────────────────────────────────────────
// 上课时间解析 & RFC 5545 .ics 日历导出
// ───────────────────────────────────────────────────────────────────────────

export function resolveMeetingTimeRange(
  meeting: Pick<ScheduleMeeting, 'startSection' | 'endSection' | 'startTimeOverride' | 'endTimeOverride'>,
  timetable: ScheduleTimetable,
): { startTime: string; endTime: string } {
  const slots = ensureSlotsUpTo(
    timetable.slots,
    Math.max(meeting.endSection, 12),
    timetable.defaultDurationMinutes,
  );
  const firstSlot = slots.find((s) => s.section === meeting.startSection);
  const lastSlot = slots.find((s) => s.section === meeting.endSection);
  return {
    startTime: firstSlot?.startTime ?? meeting.startTimeOverride ?? '08:00',
    endTime: lastSlot?.endTime ?? meeting.endTimeOverride ?? '09:35',
  };
}

function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function formatIcsLocalDateTime(dateStr: string, hhmm: string): string {
  const d = dateStr.replace(/-/g, '');
  const t = hhmm.replace(':', '');
  return `${d}T${t}00`;
}

/**
 * 导出标准 RFC 5545 `.ics` 日历文本（展开为逐次精确 VEVENT）：
 * 完美兼容 Apple 日历、飞书日历、Outlook 与 Google 日历，避免单双周/跳周/节假日 RRULE 兼容问题。
 */
export function generateScheduleIcs(detail: ScheduleDetail): string {
  const { schedule, timetable, courses } = detail;
  const holidaySet = new Set(schedule.holidays);
  const startAligned = getStartOfWeekLocal(parseLocalDate(schedule.startDate), schedule.weekStartDay);
  const nowStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//LEC Software Studio//Orbit Schedule//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(schedule.name)}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'X-LIC-LOCATION:Asia/Shanghai',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];

  let seq = 0;
  for (const course of courses) {
    for (const meeting of course.meetings) {
      const { startTime, endTime } = resolveMeetingTimeRange(meeting, timetable);
      // 计算该星期相对于本周起始日的偏移天数
      const resolveDayOffset = () => {
        if (schedule.weekStartDay === 7) {
          if (meeting.dayOfWeek === 7) {
            return 0;
          }
          return meeting.dayOfWeek;
        }
        return meeting.dayOfWeek - 1;
      };
      const dayOffset = resolveDayOffset();

      for (const week of meeting.weeks) {
        if (week < 1 || week > schedule.totalWeeks) continue;
        const eventDate = new Date(
          startAligned.getFullYear(),
          startAligned.getMonth(),
          startAligned.getDate() + (week - 1) * 7 + dayOffset,
        );
        const dateStr = formatLocalDate(eventDate);
        if (holidaySet.has(dateStr)) continue;

        seq += 1;
        const uid = `orbit-${schedule.id}-${meeting.id}-w${week}-${seq}@lecspace.top`;
        const descParts = [
          meeting.teacher ? `教师：${meeting.teacher}` : '',
          `第 ${week} 周 · 第 ${meeting.startSection}-${meeting.endSection} 节`,
          course.category ? `类型：${course.category}` : '',
          course.credit != null ? `学分：${course.credit}` : '',
          course.note ? `备注：${course.note}` : '',
        ].filter(Boolean);

        lines.push('BEGIN:VEVENT');
        lines.push(`UID:${uid}`);
        lines.push(`DTSTAMP:${nowStamp}`);
        lines.push(`DTSTART;TZID=Asia/Shanghai:${formatIcsLocalDateTime(dateStr, startTime)}`);
        lines.push(`DTEND;TZID=Asia/Shanghai:${formatIcsLocalDateTime(dateStr, endTime)}`);
        lines.push(`SUMMARY:${escapeIcsText(course.name)}`);
        if (meeting.location) {
          lines.push(`LOCATION:${escapeIcsText(meeting.location)}`);
        }
        if (descParts.length > 0) {
          lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
        }
        if (schedule.reminderEnabled && schedule.reminderMinutes > 0) {
          lines.push('BEGIN:VALARM');
          lines.push(`TRIGGER:-PT${schedule.reminderMinutes}M`);
          lines.push('ACTION:DISPLAY');
          lines.push(
            `DESCRIPTION:${escapeIcsText(`${course.name}${meeting.location ? ` @ ${meeting.location}` : ''}`)}`,
          );
          lines.push('END:VALARM');
        }
        lines.push('END:VEVENT');
      }
    }
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}
