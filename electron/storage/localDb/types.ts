import type { DocRecentItem, WeeklyDraftRecord } from '../../../src/shared/ipc';
import type { InstalledMiniAppRecord, MiniAppUserPref } from '../../../src/shared/miniapp';
import type {
  ScheduleCourse,
  ScheduleMeeting,
  ScheduleSummary,
  ScheduleTimetable,
} from '../../../src/shared/schedule';
import type {
  CalendarCategory,
  CalendarEvent,
  CalendarSubscription,
  CalendarSubscriptionItem,
  CalendarTask,
} from '../../../src/shared/calendar';

export interface SqliteStatementLike {
  run: (...params: unknown[]) => unknown;
  get: (...params: unknown[]) => Record<string, unknown> | null | undefined;
  all: (...params: unknown[]) => Array<Record<string, unknown>>;
  iterate: (...params: unknown[]) => Iterable<Record<string, unknown>>;
}

export interface SqliteDatabaseLike {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatementLike;
  close: () => void;
}

export function openNativeSqlite(dbPath: string): SqliteDatabaseLike | null {
  try {
    // Electron 主进程 / Node 22+ 使用内置 node:sqlite
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sqlite = require('node:sqlite') as {
      DatabaseSync?: new (location: string) => SqliteDatabaseLike;
    };
    if (sqlite?.DatabaseSync) {
      return new sqlite.DatabaseSync(dbPath);
    }
  } catch {
    // 非 Node 22+ 环境继续尝试 Bun 内置 bun:sqlite
  }

  try {
    const bunSqliteId = ['bun', 'sqlite'].join(':');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const bunSqlite = require(bunSqliteId) as {
      Database?: new (location: string) => SqliteDatabaseLike;
    };
    if (bunSqlite?.Database) {
      return new bunSqlite.Database(dbPath);
    }
  } catch {
    // 均不可用时回退内存实现
  }
  return null;
}

export interface LocalDbHost {
  [key: string]: any;
  db: SqliteDatabaseLike | null;
  diskBacked: boolean;
  writeTxDepth: number;
  memoryCache: Map<string, { value: string; updatedAt: number }>;
  memoryDrafts: Map<string, WeeklyDraftRecord>;
  memoryRecents: Map<string, DocRecentItem>;
  memoryInstalledApps: Map<string, InstalledMiniAppRecord>;
  memoryAppPrefs: Map<string, MiniAppUserPref>;
  memoryAppKv: Map<string, { value: string; updatedAt: number }>;
  memoryTimetables: Map<string, ScheduleTimetable>;
  memorySchedules: Map<string, ScheduleSummary>;
  memoryCourses: Map<string, ScheduleCourse>;
  memoryMeetings: Map<string, ScheduleMeeting>;
  memoryCalCategories: Map<string, CalendarCategory>;
  memoryCalEvents: Map<string, CalendarEvent>;
  memoryCalTasks: Map<string, CalendarTask>;
  memoryCalSubscriptions: Map<string, CalendarSubscription>;
  memoryCalSubItems: Map<string, CalendarSubscriptionItem>;
  withWriteTx<T>(fn: () => T): T;
  isPersistent(): boolean;
  capsuleDb(): SqliteDatabaseLike;
  docVisits(scope: string): Iterable<DocRecentItem>;
  makeDefaultTimetable(): ScheduleTimetable;
  ensureDefaultTimetable(scope: string): ScheduleTimetable;
  mapTimetableRow(row: Record<string, unknown>): ScheduleTimetable;
  getTimetable(scope: string, id: string): ScheduleTimetable | null;
  listSchedules(scope: string): ScheduleSummary[];
  mapScheduleRow(row: Record<string, unknown>, courseCount: number, meetingCount: number): ScheduleSummary;
  listCalendarCategoriesRaw(scope: string): CalendarCategory[];
  upsertCalendarCategoryInternal(scope: string, cat: CalendarCategory): CalendarCategory;
  listCalendarTasks(scope: string): CalendarTask[];
  listCalendarEvents(scope: string): CalendarEvent[];
  ensureDefaultCalendarSubscriptions(scope: string): void;
  upsertCalendarSubscriptionInternal(scope: string, sub: CalendarSubscription): CalendarSubscription;
  listCalendarSubscriptionsRaw(scope: string): CalendarSubscription[];
  saveCalendarCategory(scope: string, input: any): CalendarCategory;
  saveCalendarSubscription(scope: string, input: any): CalendarSubscription;
  getCapsuleChannel(scope: any): any;
  deleteCalendarCategory(scope: string, id: string): void;
  deleteCalendarSubscription(scope: string, id: string): void;
  listCalendarSubscriptions(scope: string): CalendarSubscription[];
}
