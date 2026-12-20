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
import { currentScopeKey, sendToMainWindow, settlePendingQuickPunch, state } from './state';
import { FloatingPunchActionSchema, submitQuickPunch } from './quickPunch';

export function registerPetFloatingIpcHandlers(): void {
  const petId = OrbitPetPackManifestSchema.shape.id;
  // 校验桌宠 IPC 发送方，严格限定主窗口或桌宠窗口的主帧，阻止沙箱 iframe 或未知窗口越权调用
  const assertPetIpcSender = (
    event: Electron.IpcMainInvokeEvent,
    role: 'main' | 'pet' | 'mainOrPet',
  ): void => {
    const matchesMainFrame = (win: BrowserWindow | null) =>
      Boolean(
        win &&
          !win.isDestroyed() &&
          event.sender === win.webContents &&
          event.senderFrame === win.webContents.mainFrame,
      );
    const allowed =
      (role === 'main' && matchesMainFrame(state.windowManager.getMainWindow())) ||
      (role === 'pet' && matchesMainFrame(state.windowManager.getPetWindow())) ||
      (role === 'mainOrPet' &&
        (matchesMainFrame(state.windowManager.getMainWindow()) ||
          matchesMainFrame(state.windowManager.getPetWindow())));
    if (!allowed) {
      throw new Error('拒绝来自未授权窗口或子帧的桌宠 IPC 调用');
    }
  };
  ipcMain.handle('orbit:pet:getState', (event) => {
    assertPetIpcSender(event, 'mainOrPet');
    return state.windowManager.getDesktopPetState();
  });
  ipcMain.handle('orbit:pet:listPacks', (event) => {
    assertPetIpcSender(event, 'mainOrPet');
    return state.windowManager.listPetPacks();
  });
  ipcMain.handle('orbit:pet:importPack', async (event) => {
    assertPetIpcSender(event, 'main');
    const choice = await dialog.showOpenDialog({
      title: '导入桌宠包',
      properties: ['openFile'],
      filters: [{ name: '桌宠包 ZIP 或 pet.json', extensions: ['zip', 'json'] }],
    });
    if (choice.canceled || !choice.filePaths.length) return { ok: false, canceled: true };
    return state.windowManager.importPetPackFromPath(choice.filePaths[0]);
  });
  ipcMain.handle('orbit:pet:removePack', (event, raw) => {
    assertPetIpcSender(event, 'main');
    return state.windowManager.removePetPack(petId.parse(raw));
  });
  ipcMain.handle('orbit:pet:selectPack', (event, raw) => {
    assertPetIpcSender(event, 'main');
    return state.windowManager.selectPetPack(petId.parse(raw));
  });
  ipcMain.handle('orbit:pet:pushMessage', (event, raw) => {
    assertPetIpcSender(event, 'main');
    return state.windowManager.pushDesktopPetMessage(DesktopPetMessageSchema.parse(raw));
  });
  ipcMain.handle('orbit:pet:notifyBubbleIdle', (event) => {
    assertPetIpcSender(event, 'pet');
    return state.windowManager.handlePetBubbleIdle();
  });
  ipcMain.handle('orbit:pet:notifyWalletChanged', (event) => {
    assertPetIpcSender(event, 'mainOrPet');
    state.miniAppContainerManager.notifyOfficialPetWalletChanged();
    return state.windowManager.notifyPetWalletChanged();
  });
  ipcMain.handle('orbit:pet:setIgnoreMouseEvents', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    return state.windowManager.setPetIgnoreMouseEvents(z.boolean().parse(raw));
  });
  ipcMain.handle('orbit:pet:saveAnchorX', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    return state.windowManager.savePetAnchorX(z.number().finite().parse(raw));
  });
  ipcMain.handle('orbit:pet:startDrag', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    return state.windowManager.startPetDrag(FloatingPositionSchema.parse(raw));
  });
  ipcMain.handle('orbit:pet:dragMove', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    return state.windowManager.movePetDrag(FloatingPositionSchema.parse(raw));
  });
  ipcMain.handle('orbit:pet:endDrag', (event) => {
    assertPetIpcSender(event, 'pet');
    return state.windowManager.endPetDrag();
  });
  ipcMain.handle('orbit:pet:openInbox', (event) => {
    assertPetIpcSender(event, 'pet');
    return state.windowManager.openMainToTab('inbox');
  });
  ipcMain.handle('orbit:pet:openSettings', (event) => {
    assertPetIpcSender(event, 'pet');
    return state.windowManager.openMainToTab('settings');
  });
  ipcMain.handle('orbit:pet:openExternalUrl', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    const url = new URL(z.string().max(2048).parse(raw));
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('仅允许 HTTPS 链接');
    return shell.openExternal(url.href);
  });

  ipcMain.handle('orbit:floating:getState', () => state.windowManager.getFloatingState());
  ipcMain.handle('orbit:floating:setExpanded', (_e, raw) =>
    state.windowManager.setFloatingBallExpanded(z.boolean().parse(raw)),
  );
  ipcMain.handle('orbit:floating:setIgnoreMouseEvents', (_e, raw) =>
    state.windowManager.setFloatingIgnoreMouseEvents(z.boolean().parse(raw)),
  );
  ipcMain.handle('orbit:floating:setTucked', (_e, raw) =>
    state.windowManager.setFloatingTucked(z.boolean().parse(raw)),
  );
  ipcMain.handle('orbit:floating:completeHealthAction', (_e, raw) =>
    state.windowManager.completeFloatingHealthAction(z.enum(['water', 'sit']).parse(raw)),
  );
  ipcMain.handle('orbit:floating:dismissAlert', (_e, raw) =>
    state.windowManager.dismissFloatingAlert(z.enum(['checkout', 'water', 'sit']).parse(raw)),
  );
  const FloatingPointSchema = z.object({
    x: z.number().finite(),
    y: z.number().finite(),
  });
  const EndFloatingDragSchema = z
    .union([
      z.boolean(),
      z.object({
        commit: z.boolean().optional(),
        point: FloatingPointSchema.optional(),
        visualOffset: FloatingPointSchema.optional(),
      }),
    ])
    .optional();

  ipcMain.handle('orbit:floating:startDrag', (_e, raw) => {
    const point = FloatingPointSchema.optional().parse(raw);
    state.windowManager.startFloatingBallDrag(point);
  });
  ipcMain.handle('orbit:floating:dragMove', (_e, raw) => {
    const point = FloatingPointSchema.optional().parse(raw);
    state.windowManager.dragFloatingBall(point);
  });
  ipcMain.handle('orbit:floating:endDrag', (_e, raw) => {
    const parsed = EndFloatingDragSchema.parse(raw);
    if (typeof parsed === 'boolean') {
      state.windowManager.endFloatingBallDrag(parsed);
    } else {
      state.windowManager.endFloatingBallDrag(parsed?.commit ?? true, parsed?.point, parsed?.visualOffset);
    }
  });
  ipcMain.handle('orbit:floating:moveTo', (_e, raw) => {
    const pos = z.object({ x: z.number(), y: z.number() }).parse(raw);
    state.windowManager.moveFloatingBall(pos.x, pos.y);
  });
  ipcMain.handle('orbit:floating:snapToEdge', (_e, raw) =>
    state.windowManager.snapFloatingBallToEdge(undefined, FloatingPointSchema.optional().parse(raw)),
  );
  const QuickPunchResultSchema = z.object({
    requestId: z.string().min(1).max(64),
    ok: z.boolean(),
    checkedIn: z.boolean().optional(),
    message: z.string().transform((message) => message.slice(0, 400)).optional(),
  });
  ipcMain.on('orbit:system:quickPunchResult', (event, raw) => {
    const mainWin = state.windowManager.getMainWindow();
    if (!mainWin || event.sender !== mainWin.webContents) return;
    const parsed = QuickPunchResultSchema.safeParse(raw);
    if (!parsed.success) return;
    settlePendingQuickPunch(parsed.data.requestId, {
      ok: parsed.data.ok,
      checkedIn: parsed.data.checkedIn,
      message: parsed.data.message,
    });
  });

  ipcMain.handle('orbit:floating:submitPunch', (_event, raw) => submitQuickPunch(FloatingPunchActionSchema.parse(raw)));
  ipcMain.handle('orbit:floating:openMain', () => {
    state.windowManager.setFloatingBallExpanded(false, { immediate: true });
    state.windowManager.showMainWindow();
  });

}
