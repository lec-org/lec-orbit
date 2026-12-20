import { CalendarSubscriptionSource } from '../src/shared/business-enums';
import { WorkspaceDisplayMode } from '../src/shared/business-enums';
/** Orbit（伴程）Electron 主进程入口：单实例锁、协议注册、三层存储、窗口管理与 IPC 编排。 */
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, session, shell, systemPreferences } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { petAssetResponse } from './pet/petProtocol';
import { DesktopPetMessageSchema, OrbitPetPackManifestSchema } from '../src/shared/pet';
import { FloatingPositionSchema } from '../src/shared/ipc';
import { z } from 'zod';
import { CapsuleUpdateHintSchema } from '../src/shared/capsule';
import { parseBlogUrl } from '../src/shared/blogUrl';
import { getOrbitEndpoints } from '../src/shared/env';
import { GlobalShortcutActionSchema, normalizeShortcut, type GlobalShortcutAction } from '../src/shared/shortcuts';
import { GlobalShortcutBinding } from './globalShortcutBinding';
import { ShortcutUnavailableError } from './shortcutKeyState';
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
} from '../src/shared/ipc';
import {
  HubLaunchSchema,
  MiniAppBoundsSchema,
  MiniAppDisplayModeSchema,
  MiniAppEngineSchema,
  MiniAppIdSchema,
  MiniAppPermissionScopeSchema,
  MiniAppTypeSchema,
} from '../src/shared/miniapp';
import {
  ImportIcsFileInputSchema,
  SaveCalendarCategoryInputSchema,
  SaveCalendarSubscriptionInputSchema,
  UpsertCalendarEventInputSchema,
  UpsertCalendarTaskInputSchema,
} from '../src/shared/calendar';
import {
  fetchIcsSubscription,
  pickAndParseLocalIcsFile,
  syncCnHolidaysData,
} from './schedule/calendarSync';
import {
  ApplySwpuImportInputSchema,
  CreateScheduleInputSchema,
  OrbitSharePackageSchema,
  SaveTimetableInputSchema,
  UpdateScheduleInputSchema,
  UpsertCourseInputSchema,
  buildOrbitSharePackage,
  generateScheduleIcs,
} from '../src/shared/schedule';
import { AuthService, ORBIT_SHARED_PARTITION } from './auth/authService';
import { parseOrbitProtocolUrl } from './auth/protocol';
import { resolveAutoLaunch } from './autoLaunch';
import { CapsuleRegistry } from './capsules/capsuleRegistry';
import { lecDocChannelConfig } from './capsules/capsuleSeed';
import { LocalDocHost } from './doc/localDocHost';
import {
  MiniAppContainerManager,
  registerMiniAppProtocolScheme,
} from './miniapp/containerManager';
import { MiniAppPackageManager } from './miniapp/packageManager';
import { requestMacLocationPermission, scanNearbyWifi } from './network/wifiScanner';
import { SwpuScheduleImporter } from './schedule/swpuImporter';
import { ConfigStore } from './storage/configStore';
import { DeviceSessionStore } from './storage/deviceSessionStore';
import { LocalDB } from './storage/localDb';
import { SecretStore } from './storage/secretStore';
import { TrayManager } from './tray/trayManager';
import { OrbitUpdater } from './updater/releaseUpdater';
import { safeSendToWindow } from './windows/safeSend';
import { bindNativeCommandPalette } from './windows/commandPalette';
import { WindowManager } from './windows/windowManager';

import {
  PROTOCOL_SCHEME,
  handleProtocolUrl,
  state,
} from './main/state';
import { cleanupBeforeQuit } from './main/lifecycle';
import { registerCertificateErrorHandler } from './main/certificate';
import { startMain } from './main/startup';

const isIsolatedDev = !app.isPackaged && process.env.ORBIT_DEV_ISOLATED === '1';
app.setName(isIsolatedDev ? 'Orbit Dev' : 'Orbit');
if (isIsolatedDev) {
  app.setPath('userData', path.join(app.getPath('appData'), 'Orbit Dev'));
}
// 必须在 app.whenReady() 前注册 orbit-app:// 安全标准协议，确保 WebGL/WASM/SharedArrayBuffer 可用
registerMiniAppProtocolScheme();
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

state.gotLock = gotLock;
if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient(PROTOCOL_SCHEME, process.execPath, [path.resolve(process.argv[1]!)]);
} else {
  app.setAsDefaultProtocolClient(PROTOCOL_SCHEME);
}

app.on('open-url', (event, url) => {
  event.preventDefault();
  handleProtocolUrl(url);
});

app.on('second-instance', (_event, argv) => {
  const protocolArg = argv.find((arg) => arg.startsWith(`${PROTOCOL_SCHEME}://`));
  if (protocolArg) {
    handleProtocolUrl(protocolArg);
    return;
  }
  state.windowManager?.showMainWindow();
});


app.on('before-quit', () => {
  cleanupBeforeQuit();
});

app.on('activate', () => {
  state.windowManager?.showMainWindow();
});


registerCertificateErrorHandler();

app.whenReady().then(async () => {
  await startMain();
});
