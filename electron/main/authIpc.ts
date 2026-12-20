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

export function registerAuthIpcHandlers(): void {
  ipcMain.handle('orbit:auth:getState', () => state.authService.getState());
  ipcMain.handle('orbit:auth:retryRestore', () => state.authService.restoreSession());
  ipcMain.handle('orbit:auth:openDeviceSessions', () =>
    shell.openExternal(new URL('/account/sessions', getOrbitEndpoints().ssoEndpoint).href),
  );
  ipcMain.handle('orbit:auth:signInWithPassword', (_e, raw) =>
    state.authService.signInWithPassword(PasswordSignInInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:auth:verifyMfa', (_e, raw) =>
    state.authService.verifyMfa(MfaVerifyInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:auth:signInWithEmbeddedWindow', ({ sender }, raw) => {
    const { options, requestId } = z.object({
      options: ExternalSignInOptionsSchema,
      requestId: z.number().int().positive(),
    }).parse(raw);
    return state.authService.signInWithEmbeddedWindow(
      state.windowManager.getMainWindow(),
      options,
      (url) => {
        if (!sender.isDestroyed()) sender.send('orbit:auth:authorizationUrl', requestId, url);
      },
    );
  });
  ipcMain.handle('orbit:auth:cancelExternalSignIn', () => {
    state.authService.cancelExternalSignIn();
  });
  ipcMain.handle('orbit:auth:getApiToken', (_e, rawTarget) => {
    const target = z.enum(['orbit', 'sso', 'punch']).parse(rawTarget);
    return state.authService.getApiToken(target);
  });
  ipcMain.handle('orbit:auth:pickAndUploadAvatar', async () => {
    const win = state.windowManager.getMainWindow();
    const picked = win
      ? await dialog.showOpenDialog(win, {
          title: '选择新头像',
          properties: ['openFile'],
          filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
        })
      : await dialog.showOpenDialog({
          title: '选择新头像',
          properties: ['openFile'],
          filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
        });
    if (picked.canceled || !picked.filePaths[0]) {
      return { ok: false, cancelled: true };
    }
    return state.authService.uploadAvatarFromFile(picked.filePaths[0]);
  });
  ipcMain.handle('orbit:auth:updateAvatarUrl', (_e, raw) =>
    state.authService.updateAvatarUrl(UpdateAvatarUrlInputSchema.parse(raw).avatarUrl),
  );
  ipcMain.handle('orbit:auth:changePassword', (_e, raw) =>
    state.authService.changePassword(ChangePasswordInputSchema.parse(raw)),
  );
  ipcMain.handle('orbit:auth:getSocialConnections', () => state.authService.getSocialConnections());
  ipcMain.handle('orbit:auth:listStudioInvites', () => state.authService.listStudioInvites());
  ipcMain.handle('orbit:auth:createStudioInvite', (_e, raw) => state.authService.createStudioInvite(z.object({
    label: z.string().trim().min(1).max(128),
    maxUses: z.number().int().min(1).max(500).nullable(),
    expiresInDays: z.number().int().min(1).max(365).nullable(),
    allowedStudentNumbers: z.string().nullable(),
  }).parse(raw)));
  ipcMain.handle('orbit:auth:revokeStudioInvite', (_e, raw) => state.authService.revokeStudioInvite(z.string().min(4).max(64).parse(raw)));
  ipcMain.handle('orbit:auth:listStudioMembers', () => state.authService.listStudioMembers());
  ipcMain.handle('orbit:auth:signOut', async () => {
    const scope = currentScopeKey();
    const nextState = await state.authService.signOut();
    state.localDb.clearScope(scope);
    state.approvedSwpuTlsCerts.clear();
    await state.swpuScheduleImporter?.resetForSignOut();
    return nextState;
  });
}
