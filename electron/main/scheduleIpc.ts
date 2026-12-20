import { CalendarSubscriptionSource } from '../../src/shared/business-enums';
import { WorkspaceDisplayMode } from '../../src/shared/business-enums';
/** Orbit（伴程）Electron 主进程入口：单实例锁、协议注册、三层存储、窗口管理与 IPC 编排。 */
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, session, shell, systemPreferences } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { petAssetResponse } from '../pet/petProtocol';
import { DesktopPetMessageSchema, OrbitPetPackManifestSchema } from '../../src/shared/pet';
import { FloatingPositionSchema } from '../../src/shared/ipc';
import { z } from 'zod';
import { CapsuleUpdateHintSchema } from '../../src/shared/capsule';
import { parseBlogUrl } from '../../src/shared/blogUrl';
import { getOrbitEndpoints } from '../../src/shared/env';
import { GlobalShortcutActionSchema, normalizeShortcut, type GlobalShortcutAction } from '../../src/shared/shortcuts';
import { GlobalShortcutBinding } from '../globalShortcutBinding';
import { ShortcutUnavailableError } from '../shortcutKeyState';
import {
  ChangePasswordInputSchema,
  DocBoundsSchema,
  ExternalSignInOptionsSchema,
  MfaVerifyInputSchema,
  OrbitConfigPatchSchema,
  PasswordSignInInputSchema,
  UpdateAvatarUrlInputSchema,
  type FloatingPunchResult,
  type QuickPunchRequest,
} from '../../src/shared/ipc';
import {
  HubLaunchSchema,
  MiniAppBoundsSchema,
  MiniAppDisplayModeSchema,
  MiniAppEngineSchema,
  MiniAppIdSchema,
  MiniAppPermissionScopeSchema,
  MiniAppTypeSchema,
} from '../../src/shared/miniapp';
import {
  ImportIcsFileInputSchema,
  SaveCalendarCategoryInputSchema,
  SaveCalendarSubscriptionInputSchema,
  UpsertCalendarEventInputSchema,
  UpsertCalendarTaskInputSchema,
} from '../../src/shared/calendar';
import {
  fetchIcsSubscription,
  pickAndParseLocalIcsFile,
  syncCnHolidaysData,
} from '../schedule/calendarSync';
import {
  ApplySwpuImportInputSchema,
  CreateScheduleInputSchema,
  OrbitSharePackageSchema,
  SaveTimetableInputSchema,
  UpdateScheduleInputSchema,
  UpsertCourseInputSchema,
  buildOrbitSharePackage,
  generateScheduleIcs,
} from '../../src/shared/schedule';
import { AuthService, ORBIT_SHARED_PARTITION } from '../auth/authService';
import { parseOrbitProtocolUrl } from '../auth/protocol';
import { resolveAutoLaunch } from '../autoLaunch';
import { CapsuleRegistry } from '../capsules/capsuleRegistry';
import { lecDocChannelConfig } from '../capsules/capsuleSeed';
import { LocalDocHost } from '../doc/localDocHost';
import {
  MiniAppContainerManager,
  registerMiniAppProtocolScheme,
} from '../miniapp/containerManager';
import { MiniAppPackageManager } from '../miniapp/packageManager';
import { requestMacLocationPermission, scanNearbyWifi } from '../network/wifiScanner';
import { SwpuScheduleImporter } from '../schedule/swpuImporter';
import { ConfigStore } from '../storage/configStore';
import { DeviceSessionStore } from '../storage/deviceSessionStore';
import { LocalDB } from '../storage/localDb';
import { SecretStore } from '../storage/secretStore';
import { TrayManager } from '../tray/trayManager';
import { OrbitUpdater } from '../updater/releaseUpdater';
import { safeSendToWindow } from '../windows/safeSend';
import { bindNativeCommandPalette } from '../windows/commandPalette';
import { WindowManager } from '../windows/windowManager';
import { currentScopeKey, state } from './state';

export function registerScheduleIpcHandlers(): void {
  const scheduleIdSchema = z.string().min(1).max(80);
  ipcMain.handle('orbit:schedule:listSchedules', () => state.localDb.listSchedules(currentScopeKey()));
  ipcMain.handle('orbit:schedule:getDetail', (_e, rawId) =>
    state.localDb.getScheduleDetail(currentScopeKey(), scheduleIdSchema.optional().parse(rawId)),
  );
  ipcMain.handle('orbit:schedule:createSchedule', (_e, raw) =>
    state.localDb.createSchedule(currentScopeKey(), CreateScheduleInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:schedule:updateSchedule', (_e, raw) =>
    state.localDb.updateSchedule(currentScopeKey(), UpdateScheduleInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:schedule:setActiveSchedule', (_e, rawId) =>
    state.localDb.setActiveSchedule(currentScopeKey(), scheduleIdSchema.parse(rawId)),
  );
  ipcMain.handle('orbit:schedule:deleteSchedule', (_e, rawId) => {
    state.localDb.deleteSchedule(currentScopeKey(), scheduleIdSchema.parse(rawId));
  });
  ipcMain.handle('orbit:schedule:clearCourses', (_e, rawId) => {
    state.localDb.clearScheduleCourses(currentScopeKey(), scheduleIdSchema.parse(rawId));
  });
  ipcMain.handle('orbit:schedule:upsertCourse', (_e, raw) =>
    state.localDb.upsertCourseWithMeetings(currentScopeKey(), UpsertCourseInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:schedule:deleteCourses', (_e, raw) => {
    const payload = z
      .object({
        scheduleId: scheduleIdSchema,
        courseIds: z.array(scheduleIdSchema).max(200),
      })
      .parse(raw);
    state.localDb.deleteCourses(currentScopeKey(), payload.scheduleId, payload.courseIds);
  });
  ipcMain.handle('orbit:schedule:listTimetables', () => state.localDb.listTimetables(currentScopeKey()));
  ipcMain.handle('orbit:schedule:saveTimetable', (_e, raw) =>
    state.localDb.saveTimetable(currentScopeKey(), SaveTimetableInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:schedule:getImportState', () => state.swpuScheduleImporter.getState());
  ipcMain.handle('orbit:schedule:openSwpuImport', (_e, raw) => {
    const opts = z
      .object({
        networkMode: z.enum(['direct', 'system', 'webvpn']).optional(),
        clearSession: z.boolean().optional(),
      })
      .optional()
      .parse(raw);
    return state.swpuScheduleImporter.openLoginWindow(opts);
  });
  ipcMain.handle('orbit:schedule:fetchSwpuSchedule', (_e, rawTerm) =>
    state.swpuScheduleImporter.fetchSchedule(z.string().max(40).optional().parse(rawTerm)),
  );
  ipcMain.handle('orbit:schedule:closeSwpuImport', () => state.swpuScheduleImporter.close());
  ipcMain.handle('orbit:schedule:applySwpuImport', (_e, raw) => {
    const parsed = ApplySwpuImportInputSchema.parse(raw);
    const detail = state.localDb.applySwpuImport(currentScopeKey(), parsed);
    state.swpuScheduleImporter.close();
    return detail;
  });
  ipcMain.handle('orbit:schedule:exportIcs', async (_e, rawId) => {
    const id = scheduleIdSchema.parse(rawId);
    const detail = state.localDb.getScheduleDetail(currentScopeKey(), id);
    if (!detail) return { ok: false, message: '未找到指定课表' };
    const safeFileName = `${detail.schedule.name.replace(/[\\/:*?"<>|]/g, '_') || 'orbit-schedule'}.ics`;
    const win = state.windowManager.getMainWindow();
    const picked = win
      ? await dialog.showSaveDialog(win, {
          title: '导出课程表为标准日历 (.ics)',
          defaultPath: safeFileName,
          filters: [{ name: 'iCalendar 日历文件', extensions: ['ics'] }],
        })
      : await dialog.showSaveDialog({
          title: '导出课程表为标准日历 (.ics)',
          defaultPath: safeFileName,
          filters: [{ name: 'iCalendar 日历文件', extensions: ['ics'] }],
        });
    if (picked.canceled || !picked.filePath) {
      return { ok: false, cancelled: true };
    }
    const icsText = generateScheduleIcs(detail);
    fs.writeFileSync(picked.filePath, icsText, 'utf8');
    return { ok: true, filePath: picked.filePath };
  });
  ipcMain.handle('orbit:schedule:exportShareJson', (_e, rawId) => {
    const id = scheduleIdSchema.parse(rawId);
    const detail = state.localDb.getScheduleDetail(currentScopeKey(), id);
    if (!detail) return { ok: false, message: '未找到指定课表' };
    const pkg = buildOrbitSharePackage(detail);
    const json = JSON.stringify(pkg);
    clipboard.writeText(json);
    return { ok: true, json };
  });
  ipcMain.handle('orbit:schedule:importShareJson', (_e, rawJson) => {
    const text = z.string().min(2).max(500_000).parse(rawJson);
    try {
      const parsed = OrbitSharePackageSchema.parse(JSON.parse(text));
      const detail = state.localDb.importSharePackage(currentScopeKey(), parsed);
      return { ok: true, detail };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? `分享内容格式无效：${err.message}` : '分享内容格式无效',
      };
    }
  });

  // ── 统一日历（自定义日历分组 + 日程 + 待办任务）IPC ──
  const entityIdSchema = z.string().min(1).max(80);
  ipcMain.handle('orbit:calendar:getSnapshot', () => state.localDb.getCalendarSnapshot(currentScopeKey()));
  ipcMain.handle('orbit:calendar:saveCategory', (_e, raw) =>
    state.localDb.saveCalendarCategory(currentScopeKey(), SaveCalendarCategoryInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:calendar:setCategoryVisible', (_e, raw) => {
    const payload = z.object({ categoryId: entityIdSchema, visible: z.boolean() }).parse(raw);
    state.localDb.setCalendarCategoryVisible(currentScopeKey(), payload.categoryId, payload.visible);
  });
  ipcMain.handle('orbit:calendar:deleteCategory', (_e, rawId) => {
    state.localDb.deleteCalendarCategory(currentScopeKey(), entityIdSchema.parse(rawId));
  });
  ipcMain.handle('orbit:calendar:upsertEvent', (_e, raw) =>
    state.localDb.upsertCalendarEvent(currentScopeKey(), UpsertCalendarEventInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:calendar:deleteEvent', (_e, rawId) => {
    state.localDb.deleteCalendarEvent(currentScopeKey(), entityIdSchema.parse(rawId));
  });
  ipcMain.handle('orbit:calendar:upsertTask', (_e, raw) =>
    state.localDb.upsertCalendarTask(currentScopeKey(), UpsertCalendarTaskInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:calendar:toggleTask', (_e, raw) => {
    const payload = z.object({ taskId: entityIdSchema, completed: z.boolean() }).parse(raw);
    return state.localDb.toggleCalendarTask(currentScopeKey(), payload.taskId, payload.completed);
  });
  ipcMain.handle('orbit:calendar:deleteTask', (_e, rawId) => {
    state.localDb.deleteCalendarTask(currentScopeKey(), entityIdSchema.parse(rawId));
  });

  // ── 订阅日历（默认中国法定节假日 + 外部 .ics/webcal 订阅 + 本地 .ics 导入）──
  const refreshSubscriptionCore = async (scope: string, subscriptionId: string) => {
    const subs = state.localDb.listCalendarSubscriptions(scope);
    const target = subs.find((s) => s.id === subscriptionId);
    if (!target) throw new Error('订阅日历不存在');

    if (target.kind === CalendarSubscriptionSource.CnHoliday) {
      try {
        const synced = await syncCnHolidaysData();
        state.localDb.replaceCalendarSubscriptionItems(scope, target.id, synced.entries, {
          syncedAt: Date.now(),
          error: null,
        });
        const updated =
          state.localDb.listCalendarSubscriptions(scope).find((s) => s.id === target.id) ?? target;
        return {
          subscription: updated,
          itemCount: synced.entries.length,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : '拉取法定节假日数据失败';
        state.localDb.markCalendarSubscriptionError(scope, target.id, message);
        throw new Error(message);
      }
    }

    try {
      const fetched = await fetchIcsSubscription(target.url);
      state.localDb.replaceCalendarSubscriptionItems(scope, target.id, fetched.entries, {
        syncedAt: Date.now(),
        error: null,
      });
      const updated =
        state.localDb.listCalendarSubscriptions(scope).find((s) => s.id === target.id) ?? target;
      return {
        subscription: updated,
        itemCount: fetched.entries.length,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : '拉取订阅日历失败';
      state.localDb.markCalendarSubscriptionError(scope, target.id, message);
      throw new Error(message);
    }
  };

  ipcMain.handle('orbit:calendar:saveSubscription', async (_e, raw) => {
    const scope = currentScopeKey();
    const input = SaveCalendarSubscriptionInputSchema.parse(raw);
    const existing = input.id
      ? state.localDb.listCalendarSubscriptions(scope).find((s) => s.id === input.id)
      : undefined;

    if (existing?.kind === CalendarSubscriptionSource.CnHoliday) {
      const saved = state.localDb.saveCalendarSubscription(scope, input);
      const count = state.localDb
        .listCalendarSubscriptionItems(scope)
        .filter((i) => i.subscriptionId === saved.id).length;
      return { subscription: saved, itemCount: count };
    }

    // 外部 .ics / webcal 订阅：先校验并拉取解析，成功后原子落库，避免存下失效订阅
    const fetched = await fetchIcsSubscription(input.url);
    const saved = state.localDb.saveCalendarSubscription(scope, {
      ...input,
      name: input.name.trim() || fetched.calendarName || '订阅日历',
      url: fetched.normalizedUrl,
    });
    state.localDb.replaceCalendarSubscriptionItems(scope, saved.id, fetched.entries, {
      syncedAt: Date.now(),
      error: null,
    });
    const updated =
      state.localDb.listCalendarSubscriptions(scope).find((s) => s.id === saved.id) ?? saved;
    return {
      subscription: updated,
      itemCount: fetched.entries.length,
    };
  });

  ipcMain.handle('orbit:calendar:refreshSubscription', async (_e, rawId) => {
    return refreshSubscriptionCore(currentScopeKey(), entityIdSchema.parse(rawId));
  });

  ipcMain.handle('orbit:calendar:setSubscriptionVisible', (_e, raw) => {
    const payload = z.object({ subscriptionId: entityIdSchema, visible: z.boolean() }).parse(raw);
    state.localDb.setCalendarSubscriptionVisible(
      currentScopeKey(),
      payload.subscriptionId,
      payload.visible,
    );
  });

  ipcMain.handle('orbit:calendar:deleteSubscription', (_e, rawId) => {
    state.localDb.deleteCalendarSubscription(currentScopeKey(), entityIdSchema.parse(rawId));
  });

  ipcMain.handle('orbit:calendar:importIcsFile', async (_e, raw) => {
    const input = ImportIcsFileInputSchema.parse(raw ?? {});
    const picked = await pickAndParseLocalIcsFile(state.windowManager.getMainWindow());
    if (picked.canceled || !picked.entries) {
      return { canceled: true };
    }
    const imported = state.localDb.importEntriesAsCalendarCategory(currentScopeKey(), {
      name: input.name?.trim() || picked.calendarName || picked.fileName || '导入日历',
      color: input.color,
      entries: picked.entries,
    });
    return {
      canceled: false,
      category: imported.category,
      importedCount: imported.importedCount,
    };
  });
}

