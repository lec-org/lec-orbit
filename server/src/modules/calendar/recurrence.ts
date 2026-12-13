import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { CalendarRecurrenceType, CalendarWeekday } from './calendar.enums.js';
import { hasPermission, OrbitPermission, type AuthUser } from '../auth/auth.types.js';
import type { StudioCalendarEventEntity } from './entities/studio-calendar-event.entity.js';

export type CalendarSettings = Pick<StudioCalendarEventEntity,
  'recurrenceType' | 'recurrenceInterval' | 'recurrenceWeekday' | 'recurrenceUntilDate' |
  'autoDocEnabled' | 'autoDocCreateWeekday' | 'autoDocCreateTime' | 'autoDocRootFolder' |
  'autoDocTitlePrefix' | 'autoDocSectionPrompts'>;

const dayMs = 86_400_000;
const stamp = (date: string) => Date.parse(date + 'T00:00:00Z');
export const daysBetween = (from: string, to: string) => (stamp(to) - stamp(from)) / dayMs;
export const addDays = (date: string, days: number) => new Date(stamp(date) + days * dayMs).toISOString().slice(0, 10);
export const isoDay = (date: string) => new Date(stamp(date)).getUTCDay() || Number(CalendarWeekday.Sunday);
/** Orbit 日程按北京时间配置及展示，服务进程的时区不影响触发。 */
export const chinaNow = (now: Date) => new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 16);

export function calendarSettings(row: Partial<CalendarSettings>): CalendarSettings {
  return {
    recurrenceType: row.recurrenceType ?? CalendarRecurrenceType.NONE,
    recurrenceInterval: row.recurrenceInterval ?? 1,
    recurrenceWeekday: row.recurrenceWeekday ?? null,
    recurrenceUntilDate: row.recurrenceUntilDate ?? null,
    autoDocEnabled: row.autoDocEnabled ?? false,
    autoDocCreateWeekday: row.autoDocCreateWeekday ?? Number(CalendarWeekday.Wednesday),
    autoDocCreateTime: row.autoDocCreateTime ?? '09:00',
    autoDocRootFolder: row.autoDocRootFolder ?? '双周会',
    autoDocTitlePrefix: row.autoDocTitlePrefix ?? '乐程双周会',
    autoDocSectionPrompts: row.autoDocSectionPrompts ?? [],
  };
}

/** 日历管理权限取自已验证会话，自动任务沿用实际配置人的 SSO 身份。 */
export function applySettings(user: AuthUser, row: StudioCalendarEventEntity, changes: Partial<CalendarSettings>) {
  const settings = calendarSettings(row);
  for (const key of Object.keys(settings) as Array<keyof CalendarSettings>) {
    if (changes[key] === undefined) continue;
    if (key.startsWith('autoDoc')) {
      if (!user.isStudio || !hasPermission(user, OrbitPermission.CalendarManage) || user.isTestAccount) throw new ForbiddenException('仅具有日历管理权限的正式成员可配置会议云文档');
      if (settings.autoDocEnabled || changes.autoDocEnabled || row.autoDocActorId) row.autoDocActorId = user.userId;
    }
    Object.assign(settings, { [key]: changes[key] });
  }
  if (settings.recurrenceUntilDate && settings.recurrenceUntilDate < row.startDate) {
    throw new BadRequestException('重复截止日期不能早于首次日程');
  }
  Object.assign(row, settings);
}

export function meetingDetails(event: CalendarSettings & { allDay?: boolean }, date: string, startTime: string) {
  const [year, month, day] = date.split('-').map(Number);
  const offset = (isoDay(date) - event.autoDocCreateWeekday + 7) % 7;
  let dueDate = addDays(date, -offset);
  if (offset === 0 && event.autoDocCreateTime >= (event.allDay ? '00:00' : startTime)) dueDate = addDays(date, -7);
  return {
    title: `${event.autoDocTitlePrefix}-${year}.${month}.${day}`,
    folderPath: [event.autoDocRootFolder, `${year}年`, `${month}月`],
    due: `${dueDate}T${event.autoDocCreateTime}`,
  };
}

/** 以首次日期锚定周序或月序；某月没有对应日期时跳过该月。 */
export function occursOn(event: CalendarSettings & { startDate: string }, date: string) {
  if (date < event.startDate || (event.recurrenceUntilDate && date > event.recurrenceUntilDate)) return false;
  if (event.recurrenceType === CalendarRecurrenceType.NONE) return date === event.startDate;
  if (event.recurrenceType === CalendarRecurrenceType.MONTHLY) {
    const [y, m, d] = date.split('-').map(Number);
    const [sy, sm, sd] = event.startDate.split('-').map(Number);
    return d === sd && ((y - sy) * 12 + m - sm) % event.recurrenceInterval === 0;
  }
  const weekday = event.recurrenceWeekday ?? isoDay(event.startDate);
  const first = addDays(event.startDate, (weekday - isoDay(event.startDate) + 7) % 7);
  const weeks = event.recurrenceType === CalendarRecurrenceType.BIWEEKLY ? 2 : 1;
  return date >= first && daysBetween(first, date) % (7 * weeks * event.recurrenceInterval) === 0;
}

export function originalDates(event: StudioCalendarEventEntity, from: string, to: string) {
  const dates: string[] = [];
  if (event.recurrenceType === CalendarRecurrenceType.NONE) {
    return event.startDate <= to && event.endDate >= from ? [event.startDate] : [];
  }
  const end = event.recurrenceUntilDate && event.recurrenceUntilDate < to ? event.recurrenceUntilDate : to;
  const earliest = addDays(from, -daysBetween(event.startDate, event.endDate));
  const start = earliest > event.startDate ? earliest : event.startDate;
  if (daysBetween(start, end) > 3660) throw new BadRequestException('周期日程单次查询跨度最多十年');
  for (let date = start; date <= end; date = addDays(date, 1)) {
    if (occursOn(event, date)) dates.push(date);
  }
  return dates;
}
