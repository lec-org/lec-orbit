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

export function registerSystemIpcHandlers(): void {
  ipcMain.handle('orbit:storage:getCache', (_e, rawKey) =>
    state.localDb.getCache(currentScopeKey(), z.string().min(1).max(120).parse(rawKey)),
  );
  ipcMain.handle('orbit:storage:setCache', (_e, raw) => {
    const payload = z.object({ key: z.string().min(1).max(120), value: z.unknown() }).parse(raw);
    state.localDb.setCache(currentScopeKey(), payload.key, payload.value);
  });
  ipcMain.handle('orbit:storage:getWeeklyDraft', (_e, rawWeek) =>
    state.localDb.getWeeklyDraft(currentScopeKey(), z.string().regex(/^\d{4}-W\d{2}$/).parse(rawWeek)),
  );
  ipcMain.handle('orbit:storage:saveWeeklyDraft', (_e, raw) => {
    const payload = z
      .object({ week: z.string().regex(/^\d{4}-W\d{2}$/), content: z.string().max(100_000) })
      .parse(raw);
    return state.localDb.saveWeeklyDraft(currentScopeKey(), payload.week, payload.content);
  });
  ipcMain.handle('orbit:storage:clearUserCache', () => {
    state.localDb.clearScope(currentScopeKey());
  });

  ipcMain.handle('orbit:system:getConfig', () => {
    const config = state.configStore.get();
    const autoLaunch = resolveAutoLaunch(app, process.platform, config.autoLaunch);
    return autoLaunch === undefined ? { ...config, autoLaunchUnavailable: true } : { ...config, autoLaunch };
  });
  const rendererConfigPatch = OrbitConfigPatchSchema.omit({
    ignoreUnreadableSavedLogin: true,
    ignoreSavedDeviceLogin: true,
    globalShortcuts: true, // 必须走专用入口，注册成功后再保存。
  });
  ipcMain.handle('orbit:system:updateConfig', (_e, rawPatch) => {
    const prev = state.configStore.get();
    const { autoLaunch: requested, ...patch } = rendererConfigPatch.parse(rawPatch);
    const autoLaunch = resolveAutoLaunch(app, process.platform, prev.autoLaunch, requested);
    const next = state.configStore.update(autoLaunch === undefined ? patch : { ...patch, autoLaunch });
    if (prev.theme !== next.theme) {
      state.windowManager.syncTheme(next.theme);
      state.miniAppContainerManager?.syncTheme(next.theme);
    }
    if (Object.keys(patch).some(key => key.startsWith('desktopPet'))) {
      state.windowManager.syncDesktopPetVisibility();
      state.windowManager.emitDesktopPetState();
    }
    if (prev.floatingBallEnabled !== next.floatingBallEnabled) {
      state.windowManager.syncFloatingBallEnabled(next.floatingBallEnabled);
      state.trayManager.setFloatingBallEnabled(next.floatingBallEnabled);
    }
    if (
      prev.floatingBallAutoHide !== next.floatingBallAutoHide ||
      prev.floatingBallVisual !== next.floatingBallVisual ||
      prev.floatingBallTheme !== next.floatingBallTheme ||
      prev.hydrationReminderEnabled !== next.hydrationReminderEnabled ||
      prev.hydrationReminderMinutes !== next.hydrationReminderMinutes ||
      prev.hydrationDailyGoalMl !== next.hydrationDailyGoalMl ||
      prev.hydrationCupMl !== next.hydrationCupMl ||
      prev.sedentaryReminderEnabled !== next.sedentaryReminderEnabled ||
      prev.sedentaryReminderMinutes !== next.sedentaryReminderMinutes
    ) {
      state.windowManager.syncFloatingConfig();
    }
    // 同步浮窗配置时可能同时更新了贴边方向和位置。
    const current = state.configStore.get();
    return autoLaunch === undefined ? { ...current, autoLaunchUnavailable: true } : current;
  });
  ipcMain.handle('orbit:system:openExternal', (_e, rawUrl) => {
    const url = z.string().url().parse(rawUrl);
    if (!url.startsWith('https://') && !url.startsWith('http://')) {
      throw new Error('仅允许打开 HTTP/HTTPS 链接。');
    }
    return shell.openExternal(url);
  });
  ipcMain.handle('orbit:system:isGlobalShortcutActive', (event, rawAction) => {
    if (!state.windowManager.acceptsMainFrame(event)) return false;
    return state.shortcutBindings[GlobalShortcutActionSchema.parse(rawAction)].active;
  });
  ipcMain.on('orbit:system:setShortcutRecording', (event, recording) => {
    const win = state.windowManager.getMainWindow();
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
        typeof recording !== 'boolean') return;
    state.windowManager.setShortcutRecording(recording);
  });
  ipcMain.handle('orbit:system:setGlobalShortcut', (event, rawAction, rawAccelerator) => {
    if (!state.windowManager.acceptsMainFrame(event)) return '请在主窗口设置快捷键';
    const action = GlobalShortcutActionSchema.parse(rawAction);
    const accelerator = normalizeShortcut(rawAccelerator, process.platform);
    try {
      state.shortcutBindings[action].replace(accelerator, () => {
        state.configStore.update({ globalShortcuts: { ...state.configStore.get().globalShortcuts, [action]: accelerator } });
      });
    } catch (error) {
      if (error instanceof ShortcutUnavailableError) return error.message;
      console.warn('[Orbit] 无法保存快捷键', error);
      return '保存快捷键失败，请重试';
    }
  });
  ipcMain.handle('orbit:system:copyText', (_e, rawText) => {
    clipboard.writeText(z.string().max(50_000).parse(rawText));
  });
  ipcMain.handle('orbit:system:notify', (_e, raw) => {
    const { title, body, bot } = z.object({
      title: z.string().min(1).max(120),
      body: z.string().max(400),
      bot: DesktopPetMessageSchema.pick({ level: true, url: true }).optional(),
    }).parse(raw);
    if (Notification.isSupported()) {
      const labels = { error: '错误', warning: '警告', success: '成功', info: '消息' };
      const notif = new Notification({
        title: bot?.level ? `[${labels[bot.level]}] ${title}` : title,
        body,
        urgency: bot?.level === 'error' ? 'critical' : 'normal',
      });
      notif.on('click', () => {
        if (bot?.url) void shell.openExternal(bot.url);
        else if (bot) state.windowManager.openMainToTab('inbox');
        else state.windowManager.showMainWindow();
      });
      notif.show();
    }
  });
  ipcMain.handle('orbit:system:updateTrayPunch', (event, raw, subject) => {
    const auth = state.authService.getState();
    if (event.sender !== state.windowManager.getMainWindow()?.webContents || !auth.authenticated ||
        (auth.profile?.subject ?? null) !== subject) return;
    const summary = z
      .object({
        checkedIn: z.boolean(),
        elapsedSeconds: z.number().min(0),
        todaySeconds: z.number().min(0).optional(),
        weekSeconds: z.number().min(0).optional(),
        weekTargetSeconds: z.number().min(0).optional(),
        networkAllowed: z.boolean().optional(),
        authenticated: z.boolean().optional(),
        statusLabel: z.string().max(60),
      })
      .parse(raw);
    state.trayManager.updatePunchSummary(summary);
    state.windowManager.updateFloatingPunchSummary(summary);
  });
  ipcMain.handle('orbit:system:scanWifi', (_e, raw) => {
    const options = z
      .object({
        samples: z.number().int().min(1).max(5).optional(),
        force: z.boolean().optional(),
      })
      .optional()
      .parse(raw);
    return scanNearbyWifi(options);
  });
  ipcMain.handle('orbit:system:openLocationSettings', async () => {
    if (process.platform === 'darwin') {
      requestMacLocationPermission();
    }
    const resolveTargetUrl = () => {
      if (process.platform === 'win32') {
        return 'ms-settings:privacy-location';
      }
      if (process.platform === 'darwin') {
        return 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices';
      }
      return '';
    };
    const targetUrl = resolveTargetUrl();
    if (!targetUrl) return false;
    await shell.openExternal(targetUrl);
    return true;
  });
  ipcMain.handle('orbit:system:getUpdateState', () => state.updater.getState());
  ipcMain.handle('orbit:system:checkUpdate', () => state.updater.check());
  ipcMain.handle('orbit:system:downloadUpdate', () => state.updater.download());
  ipcMain.handle('orbit:system:installUpdate', () => state.updater.installAndRestart());
  ipcMain.handle('orbit:system:getVersionChangelog', (_e, version?: string) =>
    state.updater.getVersionChangelog(version),
  );

  ipcMain.handle('orbit:approve:getChallenge', (_e, rawId) =>
    state.authService.fetchApproveChallenge(z.string().min(16).max(128).parse(rawId)),
  );
  ipcMain.handle('orbit:approve:decide', (_e, raw) => {
    const payload = z
      .object({
        challengeId: z.string().min(16).max(128),
        action: z.enum(['approve', 'deny']),
      })
      .parse(raw);
    return state.authService.submitApproveDecision(payload.challengeId, payload.action);
  });
  ipcMain.handle('orbit:approve:closeWindow', () => state.windowManager.closeApproveWindow());
  ipcMain.handle('orbit:approve:promptBiometric', async (_e, rawReason) => {
    const reason = z.string().min(1).max(120).parse(rawReason);
    if (process.platform === 'darwin' && systemPreferences.canPromptTouchID()) {
      try {
        await systemPreferences.promptTouchID(reason);
        return true;
      } catch {
        return false;
      }
    }
    return true;
  });
}
