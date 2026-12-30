import { CalendarSubscriptionSource } from '../../src/shared/business-enums';
import { WorkspaceDisplayMode } from '../../src/shared/business-enums';
/** Orbit（伴程）Electron 主进程入口：单实例锁、协议注册、三层存储、窗口管理与 IPC 编排。 */
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, session, shell, systemPreferences } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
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
import { deriveRuntimeExtensionDescriptor, extensionPolicySupportsScope } from '../extensions/runtime';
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

export function registerHubIpcHandlers(): void {
  ipcMain.handle('orbit:hub:listBuiltins', () => state.miniAppPackageManager.listBuiltins());
  ipcMain.handle('orbit:hub:listInstalled', () => state.miniAppPackageManager.listInstalled());
  ipcMain.handle('orbit:hub:getRuntimeSnapshot', () => state.miniAppContainerManager.getRuntimeSnapshot());

  ipcMain.handle('orbit:hub:prepare', (_e, raw) =>
    state.miniAppContainerManager.prepareRemoteBundle(HubLaunchSchema.parse(raw)));
  ipcMain.handle('orbit:hub:cancelLaunch', (_e, rawAppId) =>
    state.miniAppContainerManager.cancelLaunch(MiniAppIdSchema.parse(rawAppId)));
  ipcMain.handle('orbit:hub:launch', (_e, raw) =>
    state.miniAppContainerManager.launch(HubLaunchSchema.parse(raw)));

  ipcMain.handle('orbit:hub:launchLocalDir', (_e, raw) => {
    const payload = z
      .object({
        dirPath: z.string().min(1).max(1024),
        mode: MiniAppDisplayModeSchema.optional(),
      })
      .parse(raw);
    return state.miniAppContainerManager.launchLocalDir(payload);
  });

  ipcMain.handle('orbit:hub:launchDevUrl', (_e, raw) => {
    const payload = z
      .object({
        appId: MiniAppIdSchema,
        name: z.string().trim().min(1).max(48),
        url: z.string().url(),
        type: MiniAppTypeSchema.optional(),
        engine: MiniAppEngineSchema.optional(),
        mode: MiniAppDisplayModeSchema.optional(),
        crossOriginIsolated: z.boolean().optional(),
      })
      .parse(raw);
    return state.miniAppContainerManager.launchDevUrl(payload);
  });

  ipcMain.handle('orbit:hub:switchMode', (_e, raw) => {
    const payload = z
      .object({
        appId: MiniAppIdSchema,
        mode: MiniAppDisplayModeSchema,
      })
      .parse(raw);
    if (payload.mode === WorkspaceDisplayMode.Workspace) {
      state.windowManager.blog.deactivate();
    }
    return state.miniAppContainerManager.switchMode(payload.appId, payload.mode);
  });

  ipcMain.handle('orbit:hub:close', (_e, rawAppId) => {
    state.miniAppContainerManager.close(MiniAppIdSchema.parse(rawAppId));
  });

  ipcMain.handle('orbit:hub:reload', (_e, rawAppId) => {
    state.miniAppContainerManager.reload(MiniAppIdSchema.parse(rawAppId));
  });

  ipcMain.handle('orbit:hub:openDevTools', (_e, rawAppId) => {
    state.miniAppContainerManager.openDevTools(MiniAppIdSchema.parse(rawAppId));
  });

  ipcMain.handle('orbit:hub:toggleFullscreen', (_e, rawAppId) => {
    state.miniAppContainerManager.toggleFullscreen(MiniAppIdSchema.parse(rawAppId));
  });

  ipcMain.handle('orbit:hub:setSidepanelBounds', (_e, raw) => {
    const payload = z
      .object({
        bounds: MiniAppBoundsSchema,
        width: z.number().int().min(320).max(640).optional(),
      })
      .parse(raw);
    state.miniAppContainerManager.setSidepanelBounds(payload.bounds, payload.width);
  });

  ipcMain.handle('orbit:hub:setWorkspaceBounds', (_e, rawBounds) => {
    const bounds = MiniAppBoundsSchema.parse(rawBounds);
    if (bounds.width > 0 && bounds.height > 0) {
      state.windowManager.blog.deactivate();
    }
    state.miniAppContainerManager.setWorkspaceBounds(bounds);
  });

  ipcMain.handle('orbit:hub:dispatchRealtime', (_e, raw) => {
    const payload = z
      .object({
        appId: MiniAppIdSchema,
        roomId: z.string().nullable().optional(),
        event: z.string().min(1).max(128),
        payload: z.unknown().optional(),
        ts: z.number().optional(),
      })
      .parse(raw);
    state.miniAppContainerManager.dispatchRealtimeEvent(payload);
  });

  ipcMain.handle('orbit:hub:uninstall', async (_e, rawAppId) => {
    const appId = MiniAppIdSchema.parse(rawAppId);
    state.miniAppContainerManager.close(appId);
    const installed = state.miniAppPackageManager.getInstalled(appId);
    const reminderCapable = installed
      ? extensionPolicySupportsScope(
          deriveRuntimeExtensionDescriptor(installed.manifest, 'installed'),
          'reminders.schedule',
        )
      : false;
    await state.miniAppPackageManager.uninstall(appId, reminderCapable
      ? () => state.miniAppContainerManager.reminders.invalidateApp(appId)
      : undefined);
  });

  ipcMain.handle('orbit:hub:clearCache', () => {
    state.miniAppContainerManager.destroyAll();
    return state.miniAppPackageManager.clearAllCache().finally(() => state.miniAppContainerManager.reminders.refresh());
  });

  ipcMain.handle('orbit:hub:pickLocalDir', async () => {
    const win = state.windowManager.getMainWindow();
    const picked = win
      ? await dialog.showOpenDialog(win, {
          title: '选择包含 orbit.manifest.json 的应用目录',
          properties: ['openDirectory'],
        })
      : await dialog.showOpenDialog({
          title: '选择包含 orbit.manifest.json 的应用目录',
          properties: ['openDirectory'],
        });
    if (picked.canceled || !picked.filePaths[0]) {
      return { ok: false, cancelled: true };
    }
    try {
      const dirPath = picked.filePaths[0];
      const manifest = state.miniAppPackageManager.readLocalDirManifest(dirPath);
      return { ok: true, dirPath, manifest };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '读取目录清单失败',
      };
    }
  });

  ipcMain.handle('orbit:hub:pickZipFile', async () => {
    const win = state.windowManager.getMainWindow();
    const picked = win
      ? await dialog.showOpenDialog(win, {
          title: '选择工坊构建包（.zip / .lecapp）',
          properties: ['openFile'],
          filters: [{ name: '工坊构建包', extensions: ['zip', 'lecapp'] }],
        })
      : await dialog.showOpenDialog({
          title: '选择工坊构建包（.zip / .lecapp）',
          properties: ['openFile'],
          filters: [{ name: '工坊构建包', extensions: ['zip', 'lecapp'] }],
        });
    if (picked.canceled || !picked.filePaths[0]) {
      return { ok: false, cancelled: true };
    }
    try {
      const filePath = picked.filePaths[0];
      const { manifest, sizeBytes } = state.miniAppPackageManager.inspectLocalZipFile(filePath);
      return {
        ok: true,
        filePath,
        fileName: path.basename(filePath),
        sizeBytes,
        manifest,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '校验构建包失败',
      };
    }
  });

  ipcMain.handle('orbit:hub:readZipFileBase64', (_e, rawFilePath) => {
    const filePath = z.string().min(1).max(1024).parse(rawFilePath);
    const { sizeBytes } = state.miniAppPackageManager.inspectLocalZipFile(filePath);
    const buf = fs.readFileSync(filePath);
    return {
      base64: buf.toString('base64'),
      fileName: path.basename(filePath),
      sizeBytes,
    };
  });

  ipcMain.handle('orbit:hub:getAppPref', (_e, rawAppId) =>
    state.localDb.getAppPref(currentScopeKey(), MiniAppIdSchema.parse(rawAppId)),
  );

  ipcMain.handle('orbit:hub:setAppPref', (_e, raw) => {
    const payload = z
      .object({
        appId: MiniAppIdSchema,
        patch: z.object({
          preferredMode: MiniAppDisplayModeSchema.optional(),
          sidepanelWidth: z.number().int().min(320).max(640).optional(),
          pinned: z.boolean().optional(),
          grantedScopes: z.array(MiniAppPermissionScopeSchema).optional(),
          enabled: z.boolean().optional(),
          lastOpenedAt: z.number().int().min(0).optional(),
        }),
      })
      .parse(raw);
    if (payload.patch.grantedScopes !== undefined) {
      state.miniAppContainerManager.setExtensionGrantedScopes(
        payload.appId,
        payload.patch.grantedScopes,
      );
    }
    if (payload.patch.enabled !== undefined) {
      state.miniAppContainerManager.setExtensionEnabled(payload.appId, payload.patch.enabled);
    }
    const {
      grantedScopes: _grantedScopes,
      enabled: _enabled,
      ...rest
    } = payload.patch;
    if (
      rest.preferredMode === undefined &&
      rest.sidepanelWidth === undefined &&
      rest.pinned === undefined &&
      rest.lastOpenedAt === undefined
    ) {
      return state.localDb.getAppPref(currentScopeKey(), payload.appId);
    }
    return state.localDb.setAppPref(currentScopeKey(), payload.appId, rest);
  });

  ipcMain.handle('orbit:hub:listAppPrefs', () => state.localDb.listAppPrefs(currentScopeKey()));

  const assertMainWindowSender = (event: Electron.IpcMainInvokeEvent) => {
    if (!state.windowManager.acceptsMainFrame(event)) {
      throw new Error('扩展管理仅供主窗口使用');
    }
  };

  ipcMain.handle('orbit:hub:getExtensionState', (event, rawAppId) => {
    assertMainWindowSender(event);
    return state.miniAppContainerManager.getExtensionState(MiniAppIdSchema.parse(rawAppId));
  });

  ipcMain.handle('orbit:hub:grantExtensionScopes', (event, raw) => {
    assertMainWindowSender(event);
    const payload = z
      .object({
        appId: MiniAppIdSchema,
        scopes: z.array(MiniAppPermissionScopeSchema).min(1).max(32),
      })
      .parse(raw);
    return state.miniAppContainerManager.grantExtensionScopes(payload.appId, payload.scopes);
  });

  ipcMain.handle('orbit:hub:revokeExtensionScopes', (event, raw) => {
    assertMainWindowSender(event);
    const payload = z
      .object({
        appId: MiniAppIdSchema,
        scopes: z.array(MiniAppPermissionScopeSchema).min(1).max(32),
      })
      .parse(raw);
    return state.miniAppContainerManager.revokeExtensionScopes(payload.appId, payload.scopes);
  });

  ipcMain.handle('orbit:hub:setExtensionEnabled', (event, raw) => {
    assertMainWindowSender(event);
    const payload = z
      .object({
        appId: MiniAppIdSchema,
        enabled: z.boolean(),
      })
      .parse(raw);
    return state.miniAppContainerManager.setExtensionEnabled(payload.appId, payload.enabled);
  });
}

