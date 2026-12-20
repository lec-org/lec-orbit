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

export const calendarSubscriptionRepo = {
  ensureDefaultCalendarSubscriptions(this: LocalDbHost, scope: string): void {
    const existing = this.listCalendarSubscriptionsRaw(scope);
    const hasCnHoliday = existing.some((s) => s.id === DEFAULT_CN_HOLIDAY_SUBSCRIPTION_ID);
    if (!hasCnHoliday) {
      const now = Date.now();
      this.upsertCalendarSubscriptionInternal(scope, {
        id: DEFAULT_CN_HOLIDAY_SUBSCRIPTION_ID,
        name: '中国法定节假日与调休',
        kind: CalendarSubscriptionSource.CnHoliday,
        url: 'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/',
        color: '#F59E0B',
        visible: true,
        isBuiltin: true,
        lastSyncedAt: null,
        lastError: null,
        sortOrder: 0,
        updatedAt: now,
      });
    }
  },

  upsertCalendarSubscriptionInternal(
    this: LocalDbHost,
    scope: string,
    sub: CalendarSubscription,
  ): CalendarSubscription {
    if (!this.db) {
      this.memoryCalSubscriptions.set(`${scope}::${sub.id}`, sub);
      return sub;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare(
          `INSERT INTO calendar_subscriptions
             (scope, id, name, kind, url, color, visible, is_builtin,
              last_synced_at, last_error, sort_order, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope, id) DO UPDATE SET
             name = excluded.name,
             url = excluded.url,
             color = excluded.color,
             visible = excluded.visible,
             last_synced_at = excluded.last_synced_at,
             last_error = excluded.last_error,
             updated_at = excluded.updated_at`,
        )
        .run(
          scope,
          sub.id,
          sub.name,
          sub.kind,
          sub.url,
          sub.color,
          sub.visible ? 1 : 0,
          sub.isBuiltin ? 1 : 0,
          sub.lastSyncedAt,
          sub.lastError,
          sub.sortOrder,
          sub.updatedAt,
        );
    });
    return sub;
  },

  listCalendarSubscriptionsRaw(this: LocalDbHost, scope: string): CalendarSubscription[] {
    if (!this.db) {
      return [...this.memoryCalSubscriptions.entries()]
        .filter(([k]) => k.startsWith(`${scope}::`))
        .map(([, v]) => v)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.updatedAt - b.updatedAt);
    }
    const rows = this.db
      .prepare(
        `SELECT id, name, kind, url, color, visible, is_builtin,
                last_synced_at, last_error, sort_order, updated_at
         FROM calendar_subscriptions WHERE scope = ?
         ORDER BY sort_order ASC, updated_at ASC`,
      )
      .all(scope);
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      kind: (String(r.kind || 'ics-url') as CalendarSubscription['kind']),
      url: String(r.url || ''),
      color: String(r.color || '#F59E0B'),
      visible: Boolean(r.visible),
      isBuiltin: Boolean(r.is_builtin),
      lastSyncedAt: r.last_synced_at != null ? Number(r.last_synced_at) : null,
      lastError: r.last_error != null ? String(r.last_error) : null,
      sortOrder: Number(r.sort_order || 0),
      updatedAt: Number(r.updated_at || 0),
    }));
  },

  listCalendarSubscriptions(this: LocalDbHost, scope: string): CalendarSubscription[] {
    this.ensureDefaultCalendarSubscriptions(scope);
    return this.listCalendarSubscriptionsRaw(scope);
  },

  listCalendarSubscriptionItems(this: LocalDbHost, scope: string): CalendarSubscriptionItem[] {
    if (!this.db) {
      return [...this.memoryCalSubItems.entries()]
        .filter(([k]) => k.startsWith(`${scope}::`))
        .map(([, v]) => v)
        .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.startTime.localeCompare(b.startTime));
    }
    const rows = this.db
      .prepare(
        `SELECT id, subscription_id, uid, title, description, location, all_day,
                start_date, end_date, start_time, end_time, badge
         FROM calendar_subscription_items WHERE scope = ?
         ORDER BY start_date ASC, all_day DESC, start_time ASC`,
      )
      .all(scope);
    return rows.map((r) => ({
      id: String(r.id),
      subscriptionId: String(r.subscription_id),
      uid: String(r.uid),
      title: String(r.title),
      description: String(r.description || ''),
      location: String(r.location || ''),
      allDay: Boolean(r.all_day),
      startDate: String(r.start_date),
      endDate: String(r.end_date || r.start_date),
      startTime: String(r.start_time || '00:00'),
      endTime: String(r.end_time || '23:59'),
      badge: r.badge === 'off' || r.badge === 'work' ? r.badge : null,
    }));
  },

  saveCalendarSubscription(
    this: LocalDbHost,
    scope: string,
    input: SaveCalendarSubscriptionInput,
  ): CalendarSubscription {
    this.ensureDefaultCalendarSubscriptions(scope);
    const list = this.listCalendarSubscriptionsRaw(scope);
    const existing = input.id ? list.find((s) => s.id === input.id) : undefined;
    const now = Date.now();
    const record: CalendarSubscription = {
      id: existing?.id ?? input.id?.trim() ?? `sub_${crypto.randomUUID().slice(0, 10)}`,
      name: input.name.trim(),
      kind: existing?.kind ?? CalendarSubscriptionSource.IcsUrl,
      url: existing?.kind === CalendarSubscriptionSource.CnHoliday ? existing.url : input.url.trim(),
      color: input.color ?? existing?.color ?? CALENDAR_COLOR_PALETTE[3],
      visible: input.visible ?? existing?.visible ?? true,
      isBuiltin: existing?.isBuiltin ?? false,
      lastSyncedAt: existing?.lastSyncedAt ?? null,
      lastError: existing?.lastError ?? null,
      sortOrder: existing?.sortOrder ?? list.length,
      updatedAt: now,
    };
    return this.upsertCalendarSubscriptionInternal(scope, record);
  },

  setCalendarSubscriptionVisible(this: LocalDbHost, scope: string, subscriptionId: string, visible: boolean): void {
    const now = Date.now();
    if (!this.db) {
      const hit = this.memoryCalSubscriptions.get(`${scope}::${subscriptionId}`);
      if (hit) {
        this.memoryCalSubscriptions.set(`${scope}::${subscriptionId}`, {
          ...hit,
          visible,
          updatedAt: now,
        });
      }
      return;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare('UPDATE calendar_subscriptions SET visible = ?, updated_at = ? WHERE scope = ? AND id = ?')
        .run(visible ? 1 : 0, now, scope, subscriptionId);
    });
  },

  replaceCalendarSubscriptionItems(
    this: LocalDbHost,
    scope: string,
    subscriptionId: string,
    entries: ParsedCalendarEntry[],
    meta: { syncedAt: number | null; error: string | null },
  ): void {
    const now = Date.now();
    const items: CalendarSubscriptionItem[] = entries.map((e, idx) => ({
      id: `${subscriptionId}::${idx}_${crypto.createHash('sha1').update(`${e.uid}|${e.startDate}|${e.title}`).digest('hex').slice(0, 10)}`,
      subscriptionId,
      uid: e.uid,
      title: e.title,
      description: e.description,
      location: e.location,
      allDay: e.allDay,
      startDate: e.startDate,
      endDate: e.endDate,
      startTime: e.startTime,
      endTime: e.endTime,
      badge: e.badge,
    }));

    if (!this.db) {
      for (const [k, v] of [...this.memoryCalSubItems.entries()]) {
        if (k.startsWith(`${scope}::`) && v.subscriptionId === subscriptionId) {
          this.memoryCalSubItems.delete(k);
        }
      }
      for (const item of items) {
        this.memoryCalSubItems.set(`${scope}::${item.id}`, item);
      }
      const sub = this.memoryCalSubscriptions.get(`${scope}::${subscriptionId}`);
      if (sub) {
        this.memoryCalSubscriptions.set(`${scope}::${subscriptionId}`, {
          ...sub,
          lastSyncedAt: meta.syncedAt ?? sub.lastSyncedAt,
          lastError: meta.error,
          updatedAt: now,
        });
      }
      return;
    }

    this.withWriteTx(() => {
      this.db!
        .prepare('DELETE FROM calendar_subscription_items WHERE scope = ? AND subscription_id = ?')
        .run(scope, subscriptionId);
      const insertStmt = this.db!.prepare(
        `INSERT INTO calendar_subscription_items
           (scope, id, subscription_id, uid, title, description, location, all_day,
            start_date, end_date, start_time, end_time, badge)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const item of items) {
        insertStmt.run(
          scope,
          item.id,
          item.subscriptionId,
          item.uid,
          item.title,
          item.description,
          item.location,
          item.allDay ? 1 : 0,
          item.startDate,
          item.endDate,
          item.startTime,
          item.endTime,
          item.badge,
        );
      }
      this.db!
        .prepare(
          `UPDATE calendar_subscriptions
           SET last_synced_at = COALESCE(?, last_synced_at), last_error = ?, updated_at = ?
           WHERE scope = ? AND id = ?`,
        )
        .run(meta.syncedAt, meta.error, now, scope, subscriptionId);
    });
  },

  markCalendarSubscriptionError(this: LocalDbHost, scope: string, subscriptionId: string, error: string): void {
    const now = Date.now();
    if (!this.db) {
      const sub = this.memoryCalSubscriptions.get(`${scope}::${subscriptionId}`);
      if (sub) {
        this.memoryCalSubscriptions.set(`${scope}::${subscriptionId}`, {
          ...sub,
          lastError: error,
          updatedAt: now,
        });
      }
      return;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare('UPDATE calendar_subscriptions SET last_error = ?, updated_at = ? WHERE scope = ? AND id = ?')
        .run(error, now, scope, subscriptionId);
    });
  },

  deleteCalendarSubscription(this: LocalDbHost, scope: string, subscriptionId: string): void {
    if (subscriptionId === DEFAULT_CN_HOLIDAY_SUBSCRIPTION_ID) return;
    if (!this.db) {
      this.memoryCalSubscriptions.delete(`${scope}::${subscriptionId}`);
      for (const [k, v] of [...this.memoryCalSubItems.entries()]) {
        if (k.startsWith(`${scope}::`) && v.subscriptionId === subscriptionId) {
          this.memoryCalSubItems.delete(k);
        }
      }
      return;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare('DELETE FROM calendar_subscription_items WHERE scope = ? AND subscription_id = ?')
        .run(scope, subscriptionId);
      this.db!
        .prepare('DELETE FROM calendar_subscriptions WHERE scope = ? AND id = ? AND is_builtin = 0')
        .run(scope, subscriptionId);
    });
  },

  importEntriesAsCalendarCategory(
    this: LocalDbHost,
    scope: string,
    input: { name: string; color?: string; entries: ParsedCalendarEntry[] },
  ): { category: CalendarCategory; importedCount: number } {
    return this.withWriteTx(() => {
      const category = this.saveCalendarCategory(scope, {
        name: input.name.trim() || '导入日历',
        color: input.color,
        visible: true,
      });
      const now = Date.now();
      let importedCount = 0;

      if (!this.db) {
        for (const entry of input.entries) {
          const id = `evt_${crypto.randomUUID().slice(0, 12)}`;
          const endDate = entry.endDate && entry.endDate >= entry.startDate ? entry.endDate : entry.startDate;
          this.memoryCalEvents.set(`${scope}::${id}`, {
            id,
            calendarId: category.id,
            title: entry.title.trim(),
            description: entry.description ?? '',
            location: entry.location ?? '',
            allDay: Boolean(entry.allDay),
            startDate: entry.startDate,
            endDate,
            startTime: entry.startTime || '09:00',
            endTime: entry.endTime || '10:00',
            reminderMinutes: entry.allDay ? null : 15,
            createdAt: now,
            updatedAt: now,
          });
          importedCount += 1;
        }
        return { category, importedCount };
      }

      const insertStmt = this.db.prepare(
        `INSERT INTO calendar_events
           (scope, id, calendar_id, title, description, location, all_day,
            start_date, end_date, start_time, end_time, reminder_minutes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const entry of input.entries) {
        const id = `evt_${crypto.randomUUID().slice(0, 12)}`;
        const endDate = entry.endDate && entry.endDate >= entry.startDate ? entry.endDate : entry.startDate;
        insertStmt.run(
          scope,
          id,
          category.id,
          entry.title.trim(),
          entry.description ?? '',
          entry.location ?? '',
          entry.allDay ? 1 : 0,
          entry.startDate,
          endDate,
          entry.startTime || '09:00',
          entry.endTime || '10:00',
          entry.allDay ? null : 15,
          now,
          now,
        );
        importedCount += 1;
      }
      return { category, importedCount };
    });
  },

  getCalendarSnapshot(this: LocalDbHost, scope: string): CalendarSnapshot {
    const categories = this.listCalendarCategories(scope);
    const subscriptions = this.listCalendarSubscriptions(scope);
    return {
      categories,
      events: this.listCalendarEvents(scope),
      tasks: this.listCalendarTasks(scope),
      subscriptions,
      subscriptionItems: this.listCalendarSubscriptionItems(scope),
    };
  },
};

export type CalendarSubscriptionRepo = typeof calendarSubscriptionRepo;
