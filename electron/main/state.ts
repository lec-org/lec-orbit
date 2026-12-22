import { CalendarSubscriptionSource } from '../../src/shared/business-enums';
import { WorkspaceDisplayMode } from '../../src/shared/business-enums';
/** Orbit（伴程）Electron 主进程入口：单实例锁、协议注册、三层存储、窗口管理与 IPC 编排。 */
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, session, shell, systemPreferences } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { DesktopPetMessageSchema, OrbitPetPackManifestSchema } from '../../src/shared/pet';
import { DEFAULT_WEEK_TARGET_SECONDS } from '../../src/shared/punch';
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
  type TrayPunchSummary,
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

export interface MainState {
  configStore: ConfigStore;
  secretStore: SecretStore;
  localDb: LocalDB;
  localDocHost: LocalDocHost;
  capsuleRegistry?: CapsuleRegistry;
  authService: AuthService;
  windowManager: WindowManager;
  trayManager: TrayManager;
  updater: OrbitUpdater;
  miniAppPackageManager: MiniAppPackageManager;
  miniAppContainerManager: MiniAppContainerManager;
  swpuScheduleImporter: SwpuScheduleImporter;
  shortcutBindings: Record<GlobalShortcutAction, GlobalShortcutBinding>;
  pendingQuickPunchRequests: Map<string, { resolve: (result: FloatingPunchResult) => void; timer: NodeJS.Timeout }>;
  quickPunchSeq: number;
  approvedSwpuTlsCerts: Set<string>;
  pendingSwpuTlsPrompts: Map<string, Promise<boolean>>;
  cleanedUp: boolean;
  gotLock: boolean;
}

export const PROTOCOL_SCHEME = 'lec-orbit';
export const QUICK_PUNCH_REPLY_TIMEOUT_MS = 90_000;

export const state = {
  pendingQuickPunchRequests: new Map(),
  quickPunchSeq: 0,
  approvedSwpuTlsCerts: new Set(),
  pendingSwpuTlsPrompts: new Map(),
  cleanedUp: false,
  gotLock: false,
  shortcutBindings: {} as Record<GlobalShortcutAction, GlobalShortcutBinding>,
} as unknown as MainState;
state.shortcutBindings = {
  toggleMainWindow: new GlobalShortcutBinding(globalShortcut, () => state.windowManager.toggleMainWindow()),
};

export function emptyPunchSummary(authenticated: boolean): TrayPunchSummary {
  return { checkedIn: false, elapsedSeconds: 0, todaySeconds: 0, weekTargetSeconds: DEFAULT_WEEK_TARGET_SECONDS,
    networkAllowed: true, authenticated, statusLabel: '未打卡' };
}

let punchSummary = emptyPunchSummary(false);
let syncedAt = 0;
export function getFloatingState(): TrayPunchSummary {
  const extra = punchSummary.checkedIn ? Math.max(0, Math.floor((Date.now() - syncedAt) / 1000)) : 0;
  const { elapsedSeconds, todaySeconds, weekSeconds } = punchSummary;
  return {
    ...punchSummary,
    elapsedSeconds: elapsedSeconds + extra,
    todaySeconds: todaySeconds === undefined ? undefined : todaySeconds + extra,
    weekSeconds: weekSeconds === undefined ? undefined : weekSeconds + extra,
  };
}

export function updatePunchSummary(summary: TrayPunchSummary): void {
  punchSummary = summary;
  syncedAt = Date.now();
  state.trayManager.updatePunchSummary(summary);
  state.miniAppContainerManager?.broadcastFloatingState(summary);
}

export function resolveAppIconPath(filename: string): string | undefined {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'icons', filename) : undefined,
    path.resolve(__dirname, '../../resources/icons', filename),
    path.resolve(app.getAppPath(), 'resources/icons', filename),
  ].filter((item): item is string => Boolean(item));
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}


/** 结算并清理挂起中的快捷打卡请求。 */
export function settlePendingQuickPunch(requestId: string, result: FloatingPunchResult): void {
  const entry = state.pendingQuickPunchRequests.get(requestId);
  if (!entry) return;
  clearTimeout(entry.timer);
  state.pendingQuickPunchRequests.delete(requestId);
  entry.resolve(result);
}

/** 在应用退出或登录身份变化时清理尚未回执的考勤请求。 */
export function clearAllPendingQuickPunch(message = '应用正在退出'): void {
  for (const [id, entry] of state.pendingQuickPunchRequests) {
    clearTimeout(entry.timer);
    state.pendingQuickPunchRequests.delete(id);
    entry.resolve({ ok: false, message });
  }
}

export const restoreCommandSourceFocus = bindNativeCommandPalette(
  () => state.windowManager?.getMainWindow(),
  () => state.windowManager?.isRecordingShortcut ? undefined : state.shortcutBindings.toggleMainWindow.activeChord,
  () => state.windowManager?.hasDocDialog,
);

export function currentScopeKey(): string {
  const sub = state.authService?.getState().profile?.subject || 'anonymous';
  return `campus:${sub}`;
}

export function handleProtocolUrl(rawUrl: string): void {
  const parsed = parseOrbitProtocolUrl(rawUrl);
  if (!parsed) return;
  state.windowManager?.showApproveChallengeWindow({
    challengeId: parsed.challengeId,
    receivedAt: Date.now(),
  });
}

export function sendToMainWindow(channel: string, ...args: unknown[]): void {
  safeSendToWindow(state.windowManager?.getMainWindow(), channel, ...args);
}

export const suspendCapsules = () => state.capsuleRegistry?.onSuspend();
export const resumeCapsules = () => state.capsuleRegistry?.onResume();
export const networkRestored = (event: Electron.IpcMainEvent) => {
  if (state.windowManager.acceptsMainFrame(event)) state.capsuleRegistry?.onNetworkRestored();
};
export function capsuleUpdated(event: Electron.IpcMainEvent, payload: unknown) {
  if (!state.windowManager.acceptsMainFrame(event)) return;
  const hint = CapsuleUpdateHintSchema.safeParse(payload);
  if (hint.success) state.capsuleRegistry?.notifyUpdated(hint.data.channel, hint.data.policySeq);
}
