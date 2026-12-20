import { CalendarSubscriptionSource, TimetableSource } from '../../../src/shared/business-enums';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DocRecentItem, WeeklyDraftRecord } from '../../../src/shared/ipc';
import { getOrbitEndpoints } from '../../../src/shared/env';
import { recentDocPages } from '../../doc/docRoute';
import {
  OrbitAppManifestSchema,
  type InstalledMiniAppRecord,
  type MiniAppDisplayMode,
  type MiniAppPermissionScope,
  type MiniAppUserPref,
} from '../../../src/shared/miniapp';
import {
  COURSE_COLOR_PALETTE,
  DEFAULT_TIMETABLE_ID,
  DEFAULT_TIMETABLE_NAME,
  SWPU_CHENGDU_DEFAULT_SLOTS,
  formatLocalDate,
  formatWeeksCompact,
  getStartOfWeekLocal,
  type ApplySwpuImportInput,
  type CreateScheduleInput,
  type OrbitSharePackage,
  type SaveTimetableInput,
  type ScheduleCourse,
  type ScheduleCourseWithMeetings,
  type ScheduleDetail,
  type ScheduleMeeting,
  type ScheduleSummary,
  type ScheduleTimetable,
  type TimetableSlot,
  type UpdateScheduleInput,
  type UpsertCourseInput,
} from '../../../src/shared/schedule';
import {
  CALENDAR_COLOR_PALETTE,
  DEFAULT_CN_HOLIDAY_SUBSCRIPTION_ID,
  DEFAULT_PERSONAL_CALENDAR_ID,
  DEFAULT_STUDIO_CALENDAR_ID,
  type CalendarCategory,
  type CalendarEvent,
  type CalendarSnapshot,
  type CalendarSubscription,
  type CalendarSubscriptionItem,
  type CalendarTask,
  type SaveCalendarCategoryInput,
  type SaveCalendarSubscriptionInput,
  type UpsertCalendarEventInput,
  type UpsertCalendarTaskInput,
} from '../../../src/shared/calendar';
import type { ParsedCalendarEntry } from '../../../src/shared/icsParser';
import type { CapsuleArtifactRecord, CapsuleChannelState, CapsulePersistencePort, CapsuleScope } from '../../capsules/capsuleTypes';

import type { LocalDbHost } from './types';

export const cacheRepo = {
  getCache<T = unknown>(this: LocalDbHost, scope: string, key: string): { value: T; updatedAt: number } | null {
    if (!this.db) {
      const hit = this.memoryCache.get(`${scope}::${key}`);
      if (!hit) return null;
      return { value: JSON.parse(hit.value) as T, updatedAt: hit.updatedAt };
    }
    const row = this.db
      .prepare('SELECT value, updated_at FROM kv_cache WHERE scope = ? AND key = ?')
      .get(scope, key);
    if (!row) return null;
    try {
      return {
        value: JSON.parse(String(row.value)) as T,
        updatedAt: Number(row.updated_at),
      };
    } catch {
      return null;
    }
  },

  setCache(this: LocalDbHost, scope: string, key: string, value: unknown): void {
    const serialized = JSON.stringify(value);
    const now = Date.now();
    if (!this.db) {
      this.memoryCache.set(`${scope}::${key}`, { value: serialized, updatedAt: now });
      return;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare(
          `INSERT INTO kv_cache (scope, key, value, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(scope, key, serialized, now);
    });
  },

  getWeeklyDraft(this: LocalDbHost, scope: string, week: string): WeeklyDraftRecord | null {
    if (!this.db) {
      return this.memoryDrafts.get(`${scope}::${week}`) ?? null;
    }
    const row = this.db
      .prepare('SELECT week, content, updated_at FROM weekly_report_drafts WHERE scope = ? AND week = ?')
      .get(scope, week);
    if (!row) return null;
    return {
      week: String(row.week),
      content: String(row.content),
      updatedAt: Number(row.updated_at),
    };
  },

  saveWeeklyDraft(this: LocalDbHost, scope: string, week: string, content: string): WeeklyDraftRecord {
    const now = Date.now();
    const record: WeeklyDraftRecord = { week, content, updatedAt: now };
    if (!this.db) {
      this.memoryDrafts.set(`${scope}::${week}`, record);
      return record;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare(
          `INSERT INTO weekly_report_drafts (scope, week, content, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(scope, week) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
        )
        .run(scope, week, content, now);
    });
    return record;
  },

  recordDocVisit(this: LocalDbHost, scope: string, url: string, title: string): void {
    const now = Date.now();
    const cleanTitle = title.trim() || url;
    if (!this.db) {
      this.memoryRecents.set(`${scope}::${url}`, { url, title: cleanTitle, visitedAt: now });
      return;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare(
          `INSERT INTO doc_recents (scope, url, title, visited_at, title_confirmed)
           VALUES (?, ?, ?, ?, 1)
           ON CONFLICT(scope, url) DO UPDATE SET title = excluded.title, visited_at = excluded.visited_at, title_confirmed = 1`,
        )
        .run(scope, url, cleanTitle, now);
    });
  },

  listDocRecents(this: LocalDbHost, scope: string, query?: string, limit = 12): DocRecentItem[] {
    return recentDocPages(this.docVisits(scope), getOrbitEndpoints().docWebUrl, query, limit);
  },

  *docVisits(this: LocalDbHost, scope: string): Iterable<DocRecentItem> {
    if (!this.db) {
      yield* [...this.memoryRecents.entries()]
        .filter(([k]) => k.startsWith(`${scope}::`))
        .map(([, item]) => item)
        .reverse().sort((a, b) => b.visitedAt - a.visitedAt);
      return;
    }
    const rows = this.db.prepare(
      `SELECT url, CASE WHEN title_confirmed = 1 THEN title ELSE '' END AS title, visited_at
       FROM doc_recents WHERE scope = ? ORDER BY visited_at DESC, rowid DESC`,
    ).iterate(scope);
    for (const row of rows) {
      yield { url: String(row.url), title: String(row.title), visitedAt: Number(row.visited_at) };
    }
  },

  clearScope(this: LocalDbHost, scope: string): void {
    if (!this.db) {
      for (const map of [this.memoryCache, this.memoryRecents]) {
        for (const k of [...map.keys()]) {
          if (k.startsWith(`${scope}::`)) map.delete(k);
        }
      }
      return;
    }
    this.withWriteTx(() => {
      this.db!.prepare('DELETE FROM kv_cache WHERE scope = ?').run(scope);
      this.db!.prepare('DELETE FROM doc_recents WHERE scope = ?').run(scope);
    });
  },
};

export type CacheRepo = typeof cacheRepo;
