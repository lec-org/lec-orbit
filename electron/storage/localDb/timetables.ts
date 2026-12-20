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

export const timetableRepo = {
  makeDefaultTimetable(this: LocalDbHost): ScheduleTimetable {
    return {
      id: DEFAULT_TIMETABLE_ID,
      name: DEFAULT_TIMETABLE_NAME,
      fixedDurationEnabled: true,
      defaultDurationMinutes: 45,
      slots: SWPU_CHENGDU_DEFAULT_SLOTS.map((s) => ({ ...s })),
      updatedAt: Date.now(),
    };
  },

  ensureDefaultTimetable(this: LocalDbHost, scope: string): ScheduleTimetable {
    const existing = this.getTimetable(scope, DEFAULT_TIMETABLE_ID);
    if (existing) return existing;
    const def = this.makeDefaultTimetable();
    return this.saveTimetable(scope, {
      id: def.id,
      name: def.name,
      fixedDurationEnabled: def.fixedDurationEnabled,
      defaultDurationMinutes: def.defaultDurationMinutes,
      slots: def.slots,
    });
  },

  mapTimetableRow(this: LocalDbHost, row: Record<string, unknown>): ScheduleTimetable {
    let slots: TimetableSlot[] = SWPU_CHENGDU_DEFAULT_SLOTS.map((s) => ({ ...s }));
    try {
      const parsed = JSON.parse(String(row.slots_json || '[]')) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) {
        slots = parsed as TimetableSlot[];
      }
    } catch {
      // 回退默认作息
    }
    return {
      id: String(row.id),
      name: String(row.name),
      fixedDurationEnabled: Boolean(row.fixed_duration_enabled),
      defaultDurationMinutes: Number(row.default_duration_minutes || 45),
      slots,
      updatedAt: Number(row.updated_at || 0),
    };
  },

  getTimetable(this: LocalDbHost, scope: string, id: string): ScheduleTimetable | null {
    if (!this.db) {
      return this.memoryTimetables.get(`${scope}::${id}`) ?? null;
    }
    const row = this.db
      .prepare(
        `SELECT id, name, fixed_duration_enabled, default_duration_minutes, slots_json, updated_at
         FROM schedule_timetables WHERE scope = ? AND id = ?`,
      )
      .get(scope, id);
    return row ? this.mapTimetableRow(row) : null;
  },

  listTimetables(this: LocalDbHost, scope: string): ScheduleTimetable[] {
    this.ensureDefaultTimetable(scope);
    if (!this.db) {
      return [...this.memoryTimetables.entries()]
        .filter(([k]) => k.startsWith(`${scope}::`))
        .map(([, v]) => v)
        .sort((a, b) => a.updatedAt - b.updatedAt);
    }
    const rows = this.db
      .prepare(
        `SELECT id, name, fixed_duration_enabled, default_duration_minutes, slots_json, updated_at
         FROM schedule_timetables WHERE scope = ? ORDER BY updated_at ASC`,
      )
      .all(scope);
    return rows.map((r) => this.mapTimetableRow(r));
  },

  saveTimetable(this: LocalDbHost, scope: string, input: SaveTimetableInput): ScheduleTimetable {
    const id = input.id?.trim() || `tt_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const record: ScheduleTimetable = {
      id,
      name: input.name.trim(),
      fixedDurationEnabled: input.fixedDurationEnabled ?? true,
      defaultDurationMinutes: input.defaultDurationMinutes ?? 45,
      slots: [...input.slots].sort((a, b) => a.section - b.section),
      updatedAt: now,
    };
    if (!this.db) {
      this.memoryTimetables.set(`${scope}::${id}`, record);
      return record;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare(
          `INSERT INTO schedule_timetables
             (scope, id, name, fixed_duration_enabled, default_duration_minutes, slots_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope, id) DO UPDATE SET
             name = excluded.name,
             fixed_duration_enabled = excluded.fixed_duration_enabled,
             default_duration_minutes = excluded.default_duration_minutes,
             slots_json = excluded.slots_json,
             updated_at = excluded.updated_at`,
        )
        .run(
          scope,
          record.id,
          record.name,
          record.fixedDurationEnabled ? 1 : 0,
          record.defaultDurationMinutes,
          JSON.stringify(record.slots),
          record.updatedAt,
        );
    });
    return record;
  },
};

export type TimetableRepo = typeof timetableRepo;
