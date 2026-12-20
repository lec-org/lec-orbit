import fs from 'node:fs';
import path from 'node:path';
import type { CapsulePersistencePort } from '../capsules/capsuleTypes';
import type { DocRecentItem, WeeklyDraftRecord } from '../../src/shared/ipc';
import type { InstalledMiniAppRecord, MiniAppUserPref } from '../../src/shared/miniapp';
import type {
  ScheduleCourse,
  ScheduleMeeting,
  ScheduleSummary,
  ScheduleTimetable,
} from '../../src/shared/schedule';
import type {
  CalendarCategory,
  CalendarEvent,
  CalendarSubscription,
  CalendarSubscriptionItem,
  CalendarTask,
} from '../../src/shared/calendar';
import { openNativeSqlite, type LocalDbHost, type SqliteDatabaseLike } from './localDb/types';
import { initSchema } from './localDb/schema';
import { capsuleRepo, type CapsuleRepo } from './localDb/capsule';
import { cacheRepo, type CacheRepo } from './localDb/cache';
import { miniAppsRepo, type MiniAppsRepo } from './localDb/miniapps';
import { timetableRepo, type TimetableRepo } from './localDb/timetables';
import { scheduleRepo, type ScheduleRepo } from './localDb/schedules';
import { courseRepo, type CourseRepo } from './localDb/courses';
import { calendarRepo, type CalendarRepo } from './localDb/calendar';
import {
  calendarSubscriptionRepo,
  type CalendarSubscriptionRepo,
} from './localDb/calendarSubscriptions';

/**
 * L3 结构化缓存与本地数据层：借鉴 Cherry Studio / AFFiNE 模式，
 * 使用 Node/Electron 内置 node:sqlite（WAL 模式 + PRAGMA user_version 迁移 + withWriteTx 同步事务），
 * 零 C++ 原生编译依赖，避免跨平台 electron-rebuild 陷阱。
 *
 * 拆分后的类定义 + 领域模块（./localDb/*）；对外 API 与行为保持完全兼容。
 */
export class LocalDB implements CapsulePersistencePort {
  [key: string]: any;
  db: SqliteDatabaseLike | null;
  diskBacked: boolean;
  /** 可重入写事务深度计数，支持批量导入外层单事务原子回滚。 */
  writeTxDepth = 0;
  memoryCache = new Map<string, { value: string; updatedAt: number }>();
  memoryDrafts = new Map<string, WeeklyDraftRecord>();
  memoryRecents = new Map<string, DocRecentItem>();
  memoryInstalledApps = new Map<string, InstalledMiniAppRecord>();
  memoryAppPrefs = new Map<string, MiniAppUserPref>();
  memoryAppKv = new Map<string, { value: string; updatedAt: number }>();
  memoryTimetables = new Map<string, ScheduleTimetable>();
  memorySchedules = new Map<string, ScheduleSummary>();
  memoryCourses = new Map<string, ScheduleCourse>();
  memoryMeetings = new Map<string, ScheduleMeeting>();
  memoryCalCategories = new Map<string, CalendarCategory>();
  memoryCalEvents = new Map<string, CalendarEvent>();
  memoryCalTasks = new Map<string, CalendarTask>();
  memoryCalSubscriptions = new Map<string, CalendarSubscription>();
  memoryCalSubItems = new Map<string, CalendarSubscriptionItem>();

  constructor(userDataDir: string, dbFileName = 'orbit.db') {
    if (dbFileName !== ':memory:') {
      fs.mkdirSync(userDataDir, { recursive: true });
    }
    const dbPath = dbFileName === ':memory:' ? ':memory:' : path.join(userDataDir, dbFileName);
    this.diskBacked = dbPath !== ':memory:';
    this.db = openNativeSqlite(dbPath);
    if (this.db) {
      initSchema(this);
    }
  }

  get engine(): 'sqlite' | 'memory-fallback' {
    return this.db ? 'sqlite' : 'memory-fallback';
  }

  isPersistent(): boolean {
    return this.diskBacked && this.db !== null;
  }

  withWriteTx<T>(fn: () => T): T {
    if (!this.db) return fn();
    if (this.writeTxDepth > 0) {
      this.writeTxDepth += 1;
      try {
        return fn();
      } finally {
        this.writeTxDepth -= 1;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    this.writeTxDepth = 1;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // 忽略二次回滚异常
      }
      throw err;
    } finally {
      this.writeTxDepth = 0;
    }
  }

  close(): void {
    const current = this.db;
    this.db = null;
    if (!current) return;
    try {
      current.close();
    } catch {
      // 忽略重复关闭异常，保证退出与重启更新幂等
    }
  }
}

export interface LocalDB
  extends CapsuleRepo,
    CacheRepo,
    MiniAppsRepo,
    TimetableRepo,
    ScheduleRepo,
    CourseRepo,
    CalendarRepo,
    CalendarSubscriptionRepo {}

Object.assign(
  LocalDB.prototype,
  capsuleRepo,
  cacheRepo,
  miniAppsRepo,
  timetableRepo,
  scheduleRepo,
  courseRepo,
  calendarRepo,
  calendarSubscriptionRepo,
);
