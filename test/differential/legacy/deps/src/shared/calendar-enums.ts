// AUTO-GENERATED from 24707b1:src/shared/calendar-enums.ts by scripts/materialize-legacy.mjs
// 固定旧实现依赖（legacy oracle）；拆分验收通过后请删除本文件。
/** 周期频率及云文档状态，字符串值用于持久化与接口传输。 */
export enum CalendarRecurrenceType {
  NONE = 'NONE',
  WEEKLY = 'WEEKLY',
  BIWEEKLY = 'BIWEEKLY',
  MONTHLY = 'MONTHLY',
}

export enum MeetingDocStatus {
  PENDING = 'pending',
  READY = 'ready',
  FAILED = 'failed',
}

export enum CalendarWeekday {
  Monday = '1',
  Tuesday = '2',
  Wednesday = '3',
  Thursday = '4',
  Friday = '5',
  Saturday = '6',
  Sunday = '7',
}

export enum AttendeeReply {
  Accepted = 'accepted',
  Tentative = 'tentative',
  Declined = 'declined',
}

export enum BusyBlockKind {
  Course = 'course',
  Personal = 'personal',
  Studio = 'studio',
}
