import { CalendarSubscriptionSource, TimetableSource } from '../../../src/shared/business-enums';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DocRecentItem, WeeklyDraftRecord } from '../../../src/shared/ipc';
import { getOrbitEndpoints } from '../../../src/shared/env';
import { recentDocPages } from '../../doc/docRoute';
import { z } from 'zod';
import { OrbitAppManifestSchema, MiniAppDisplayModeSchema, MiniAppPermissionScopeSchema, type InstalledMiniAppRecord, type MiniAppPermissionScope, type MiniAppUserPref } from '../../../src/shared/miniapp';
import type { ExtensionGrantState } from '../../../src/shared/extension';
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

const StoredGrantedScopesSchema = z.union([
  MiniAppPermissionScopeSchema.array(),
  z.object({
    version: z.number().int().optional(),
    grantedScopes: MiniAppPermissionScopeSchema.array(),
    enabled: z.boolean().optional(),
  }),
]);

function parseStoredScopes(rawJson: string): {
  grantedScopes: MiniAppPermissionScope[];
  enabled?: boolean;
} {
  try {
    const raw: unknown = JSON.parse(rawJson || '[]');
    const parsed = StoredGrantedScopesSchema.safeParse(raw);
    if (!parsed.success) return { grantedScopes: [] };
    if (Array.isArray(parsed.data)) return { grantedScopes: parsed.data };
    return {
      grantedScopes: parsed.data.grantedScopes,
      enabled: parsed.data.enabled,
    };
  } catch {
    return { grantedScopes: [] };
  }
}

function serializeStoredScopes(pref: MiniAppUserPref): string {
  if (pref.enabled === false) {
    return JSON.stringify({
      version: 2,
      grantedScopes: pref.grantedScopes ?? [],
      enabled: false,
    });
  }
  return JSON.stringify(pref.grantedScopes ?? []);
}

function mapAppPrefRow(row: Record<string, unknown>): MiniAppUserPref {
  const stored = parseStoredScopes(String(row.granted_scopes_json || '[]'));
  const parsedMode = MiniAppDisplayModeSchema.safeParse(row.preferred_mode);
  const pref: MiniAppUserPref = {
    appId: String(row.app_id),
    preferredMode: parsedMode.success ? parsedMode.data : undefined,
    sidepanelWidth: row.sidepanel_width != null ? Number(row.sidepanel_width) : undefined,
    pinned: Boolean(row.pinned),
    grantedScopes: stored.grantedScopes,
    lastOpenedAt: Number(row.last_opened_at || 0),
  };
  if (stored.enabled === false) pref.enabled = false;
  return pref;
}

export const miniAppsRepo = {
  listInstalledApps(this: LocalDbHost): InstalledMiniAppRecord[] {
    if (!this.db) {
      return [...this.memoryInstalledApps.values()].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
    }
    const rows = this.db
      .prepare(
        `SELECT app_id, version, sha256, size_bytes, install_dir, manifest_json, installed_at, last_opened_at
         FROM mini_app_installed ORDER BY last_opened_at DESC`,
      )
      .all();
    const out: InstalledMiniAppRecord[] = [];
    for (const row of rows) {
      try {
        const parsed = OrbitAppManifestSchema.parse(JSON.parse(String(row.manifest_json)));
        out.push({
          appId: String(row.app_id),
          version: String(row.version),
          sha256: String(row.sha256),
          sizeBytes: Number(row.size_bytes),
          installDir: String(row.install_dir),
          manifest: parsed,
          installedAt: Number(row.installed_at),
          lastOpenedAt: Number(row.last_opened_at),
        });
      } catch {
        // 忽略损坏的清单记录
      }
    }
    return out;
  },

  getInstalledApp(this: LocalDbHost, appId: string): InstalledMiniAppRecord | null {
    if (!this.db) {
      return this.memoryInstalledApps.get(appId) ?? null;
    }
    const row = this.db
      .prepare(
        `SELECT app_id, version, sha256, size_bytes, install_dir, manifest_json, installed_at, last_opened_at
         FROM mini_app_installed WHERE app_id = ?`,
      )
      .get(appId);
    if (!row) return null;
    try {
      return {
        appId: String(row.app_id),
        version: String(row.version),
        sha256: String(row.sha256),
        sizeBytes: Number(row.size_bytes),
        installDir: String(row.install_dir),
        manifest: OrbitAppManifestSchema.parse(JSON.parse(String(row.manifest_json))),
        installedAt: Number(row.installed_at),
        lastOpenedAt: Number(row.last_opened_at),
      };
    } catch {
      return null;
    }
  },

  upsertInstalledApp(this: LocalDbHost, record: InstalledMiniAppRecord): void {
    const manifestJson = JSON.stringify(record.manifest);
    if (!this.db) {
      this.memoryInstalledApps.set(record.appId, record);
      return;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare(
          `INSERT INTO mini_app_installed
             (app_id, version, sha256, size_bytes, install_dir, manifest_json, installed_at, last_opened_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(app_id) DO UPDATE SET
             version = excluded.version,
             sha256 = excluded.sha256,
             size_bytes = excluded.size_bytes,
             install_dir = excluded.install_dir,
             manifest_json = excluded.manifest_json,
             installed_at = excluded.installed_at,
             last_opened_at = excluded.last_opened_at`,
        )
        .run(
          record.appId,
          record.version,
          record.sha256,
          record.sizeBytes,
          record.installDir,
          manifestJson,
          record.installedAt,
          record.lastOpenedAt,
        );
    });
  },

  touchInstalledApp(this: LocalDbHost, appId: string): void {
    const now = Date.now();
    if (!this.db) {
      const hit = this.memoryInstalledApps.get(appId);
      if (hit) this.memoryInstalledApps.set(appId, { ...hit, lastOpenedAt: now });
      return;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare('UPDATE mini_app_installed SET last_opened_at = ? WHERE app_id = ?')
        .run(now, appId);
    });
  },

  removeInstalledApp(this: LocalDbHost, appId: string): void {
    if (!this.db) {
      this.memoryInstalledApps.delete(appId);
      return;
    }
    this.withWriteTx(() => {
      this.db!.prepare('DELETE FROM mini_app_installed WHERE app_id = ?').run(appId);
    });
  },

  getAppPref(this: LocalDbHost, scope: string, appId: string): MiniAppUserPref {
    if (!this.db) {
      return this.memoryAppPrefs.get(`${scope}::${appId}`) ?? { appId };
    }
    const row = this.db
      .prepare(
        `SELECT app_id, preferred_mode, sidepanel_width, pinned, granted_scopes_json, last_opened_at
         FROM mini_app_prefs WHERE scope = ? AND app_id = ?`,
      )
      .get(scope, appId);
    if (!row) return { appId };
    return mapAppPrefRow(row);
  },

  listAppPrefs(this: LocalDbHost, scope: string): MiniAppUserPref[] {
    if (!this.db) {
      return [...this.memoryAppPrefs.entries()]
        .filter(([k]) => k.startsWith(`${scope}::`))
        .map(([, v]) => v);
    }
    const rows = this.db
      .prepare(
        `SELECT app_id, preferred_mode, sidepanel_width, pinned, granted_scopes_json, last_opened_at
         FROM mini_app_prefs WHERE scope = ? ORDER BY last_opened_at DESC`,
      )
      .all(scope);
    return rows.map(mapAppPrefRow);
  },

  setAppPref(
    this: LocalDbHost,
    scope: string,
    appId: string,
    patch: Partial<Omit<MiniAppUserPref, 'appId'>>,
  ): MiniAppUserPref {
    const current = this.getAppPref(scope, appId);
    const nextEnabled = patch.enabled !== undefined ? patch.enabled : current.enabled;
    const next: MiniAppUserPref = {
      appId,
      preferredMode: patch.preferredMode !== undefined ? patch.preferredMode : current.preferredMode,
      sidepanelWidth: patch.sidepanelWidth !== undefined ? patch.sidepanelWidth : current.sidepanelWidth,
      pinned: patch.pinned !== undefined ? patch.pinned : current.pinned ?? false,
      grantedScopes: patch.grantedScopes !== undefined ? patch.grantedScopes : current.grantedScopes ?? [],
      lastOpenedAt: patch.lastOpenedAt !== undefined ? patch.lastOpenedAt : current.lastOpenedAt ?? 0,
    };
    if (nextEnabled === false) next.enabled = false;
    if (!this.db) {
      this.memoryAppPrefs.set(`${scope}::${appId}`, next);
      return next;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare(
          `INSERT INTO mini_app_prefs
             (scope, app_id, preferred_mode, sidepanel_width, pinned, granted_scopes_json, last_opened_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope, app_id) DO UPDATE SET
             preferred_mode = excluded.preferred_mode,
             sidepanel_width = excluded.sidepanel_width,
             pinned = excluded.pinned,
             granted_scopes_json = excluded.granted_scopes_json,
             last_opened_at = excluded.last_opened_at`,
        )
        .run(
          scope,
          appId,
          next.preferredMode ?? null,
          next.sidepanelWidth ?? null,
          next.pinned ? 1 : 0,
          serializeStoredScopes(next),
          next.lastOpenedAt ?? 0,
        );
    });
    return next;
  },

  grantAppScopes(
    this: LocalDbHost,
    scope: string,
    appId: string,
    scopes: MiniAppPermissionScope[],
  ): MiniAppUserPref {
    const validated = MiniAppPermissionScopeSchema.array().parse(scopes);
    const current = this.getAppPref(scope, appId);
    const merged = new Set<MiniAppPermissionScope>(current.grantedScopes ?? []);
    for (const item of validated) merged.add(item);
    return this.setAppPref(scope, appId, { grantedScopes: [...merged] });
  },

  revokeAppScopes(
    this: LocalDbHost,
    scope: string,
    appId: string,
    scopes: MiniAppPermissionScope[],
  ): MiniAppUserPref {
    const validated = MiniAppPermissionScopeSchema.array().parse(scopes);
    const removed = new Set<MiniAppPermissionScope>(validated);
    const current = this.getAppPref(scope, appId);
    return this.setAppPref(scope, appId, {
      grantedScopes: (current.grantedScopes ?? []).filter((item) => !removed.has(item)),
    });
  },

  setAppEnabled(this: LocalDbHost, scope: string, appId: string, enabled: boolean): MiniAppUserPref {
    return this.setAppPref(scope, appId, { enabled });
  },

  getExtensionState(this: LocalDbHost, scope: string, appId: string): ExtensionGrantState {
    const pref = this.getAppPref(scope, appId);
    return {
      appId,
      enabled: pref.enabled !== false,
      grantedScopes: pref.grantedScopes ?? [],
    };
  },

  deleteAppPref(this: LocalDbHost, scope: string, appId: string): void {
    if (!this.db) {
      this.memoryAppPrefs.delete(`${scope}::${appId}`);
      return;
    }
    this.withWriteTx(() => {
      this.db!.prepare('DELETE FROM mini_app_prefs WHERE scope = ? AND app_id = ?').run(scope, appId);
    });
  },

  deleteAppDataForApp(this: LocalDbHost, appId: string): void {
    if (!this.db) {
      for (const key of [...this.memoryAppPrefs.keys()]) {
        const parts = key.split('::');
        if (parts.length >= 2 && parts[parts.length - 1] === appId) this.memoryAppPrefs.delete(key);
      }
      for (const key of [...this.memoryAppKv.keys()]) {
        const parts = key.split('::');
        if (parts.length >= 3 && parts[parts.length - 2] === appId) this.memoryAppKv.delete(key);
      }
      return;
    }
    this.withWriteTx(() => {
      this.db!.prepare('DELETE FROM mini_app_prefs WHERE app_id = ?').run(appId);
      this.db!.prepare('DELETE FROM mini_app_kv_cache WHERE app_id = ?').run(appId);
    });
  },

  getMiniAppKv(this: LocalDbHost, scope: string, appId: string, key: string): string | null {
    if (!this.db) {
      return this.memoryAppKv.get(`${scope}::${appId}::${key}`)?.value ?? null;
    }
    const row = this.db
      .prepare('SELECT value FROM mini_app_kv_cache WHERE scope = ? AND app_id = ? AND key = ?')
      .get(scope, appId, key);
    return row ? String(row.value) : null;
  },

  setMiniAppKv(this: LocalDbHost, scope: string, appId: string, key: string, valueJson: string): void {
    const now = Date.now();
    if (!this.db) {
      this.memoryAppKv.set(`${scope}::${appId}::${key}`, { value: valueJson, updatedAt: now });
      return;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare(
          `INSERT INTO mini_app_kv_cache (scope, app_id, key, value, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(scope, app_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(scope, appId, key, valueJson, now);
    });
  },

  deleteMiniAppKv(this: LocalDbHost, scope: string, appId: string, key: string): void {
    if (!this.db) {
      this.memoryAppKv.delete(`${scope}::${appId}::${key}`);
      return;
    }
    this.withWriteTx(() => {
      this.db!
        .prepare('DELETE FROM mini_app_kv_cache WHERE scope = ? AND app_id = ? AND key = ?')
        .run(scope, appId, key);
    });
  },

  listMiniAppKvKeys(this: LocalDbHost, scope: string, appId: string): string[] {
    if (!this.db) {
      const prefix = `${scope}::${appId}::`;
      return [...this.memoryAppKv.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length))
        .sort();
    }
    const rows = this.db
      .prepare('SELECT key FROM mini_app_kv_cache WHERE scope = ? AND app_id = ? ORDER BY key ASC')
      .all(scope, appId);
    return rows.map((r) => String(r.key));
  },
};

export type MiniAppsRepo = typeof miniAppsRepo;
