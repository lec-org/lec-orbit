import { MiniAppInstallStage, MiniAppKind } from '../../../../src/shared/business-enums';
import type { OfficialFloating } from '../../../officialFloating';
import type { TrayPunchSummary, QuickPunchRequest, FloatingPunchResult } from '../../../../src/shared/ipc';
import { verifyOfficialOverlay } from '../../../officialOverlay';
import { hasExtensionCapability } from '../../../extensions/runtime';
import { createPetHostSdkIpc } from '../../../extensions/petHost';
import { MiniAppReminderScheduler } from '../../../reminders/miniAppReminderScheduler';
import { createOverlay } from '../../overlay';
import { WorkspaceDisplayMode } from '../../../../src/shared/business-enums';
/**
 * Orbit 工坊三态无损容器管理器（MiniAppContainerManager）：
 * - 独立会话分区：每个应用运行在 `persist:orbit-app-<appId>`，绝不共享 Orbit 主认证 Cookie
 * - 引擎级协议宿主：`orbit-app://<appId>/...` 自动处理 Unity `.br/.gz`、Godot 4 `SharedArrayBuffer` (COOP/COEP) 与 Cocos WebGL
 * - 三态无损切换：`sidepanel`（右侧伴随栏）↔ `workspace`（主区全幅）↔ `standalone`（独立窗口）
 *   基于 Electron 40 `WebContentsView` 跨窗迁宿（removeChildView -> addChildView），切换时零刷新、零进度丢失
 * - 基于 `event.sender.id` 的强隔离 SDK IPC 路由（防跨应用伪造 appId）
 */
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Notification,
  nativeTheme,
  protocol,
  session,
  shell,
  WebContentsView,
  type MessageBoxOptions,
} from 'electron';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { getOrbitEndpoints } from '../../../../src/shared/env';
import type { AuthState, ThemePreference } from '../../../../src/shared/ipc';
import {
  MINIAPP_ECONOMY_LIMITS,
  MINIAPP_INSTALL_CANCELLED_MESSAGE,
  MiniAppDisplayModeSchema,
  MiniAppSpendInputSchema,
  MiniAppTipInputSchema,
  MiniAppWagerCreateInputSchema,
  OrbitAppManifestSchema,
  type InstalledMiniAppRecord,
  type MiniAppBounds,
  type MiniAppDisplayMode,
  type MiniAppInstallProgress,
  type MiniAppLaunchDevUrlInput,
  type MiniAppLaunchInput,
  type MiniAppLaunchLocalDirInput,
  type MiniAppLaunchRoomContext,
  type MiniAppLaunchSource,
  type MiniAppRuntimeSnapshot,
  type OrbitAppManifest,
  type RunningMiniAppState,
} from '../../../../src/shared/miniapp';
import type { LocalDB } from '../../../storage/localDb';
import { safeSendToWindow } from '../../../windows/safeSend';
import type { MiniAppPackageManager } from '../../packageManager';
import {
  buildContainerSecurityHeaders,
  resolveAssetHeaders,
  resolveSafeBundleFile,
} from '../../protocolHeaders';
import { MINIAPP_PROTOCOL_SCHEME, STANDALONE_HEADER_HEIGHT, registerMiniAppProtocolScheme, ActiveProtocolTarget, RunningMiniAppInstance, ContainerManagerDeps, isLocalhostDevUrl, ContainerHost } from '../types';
import type { SdkShared } from './index';

export function registerCoreSdkIpc(this: ContainerHost, shared: SdkShared): void {
  const { resolveCaller, authorizedCaller } = shared;
  const petHost = createPetHostSdkIpc(this, shared);
    const floating = async (event: Electron.IpcMainInvokeEvent) => {
      const inst = authorizedCaller(event, 'attendance.punch');
      if (inst.floating) return inst.floating;
      const { OfficialFloating } = await import('../../../officialFloating');
      authorizedCaller(event, 'attendance.punch');
      return inst.floating ??= new OfficialFloating({
        getUserId: () => this.ownsOverlay(inst) ? this.currentUser() : null,
        getFloatingState: this.deps.getFloatingState,
        submitPunch: this.deps.submitPunch,
        showMainWindow: this.deps.showMainWindow,
        confirm: message => this.confirmOverlay(inst, message),
      });
    };
    ipcMain.handle('orbit:sdk:floating:legacy', async event => {
      const inst = authorizedCaller(event, 'reminders.schedule');
      if (!await this.confirmOverlay(inst, '预览这台设备的内置饮水和活动偏好？不导入历史计数，也不会开启提醒。')) return null;
      const { readLegacyHealth } = await import('../../../legacyHealth');
      authorizedCaller(event, 'reminders.schedule');
      return readLegacyHealth(app.getPath('userData'), this.deps.getLegacyConfig(), this.currentUser()!);
    });
    petHost.registerLegacyScriptHandlers();
    ipcMain.handle('orbit:sdk:floating:state', async event => (await floating(event)).getState());
    ipcMain.handle('orbit:sdk:floating:refresh', async event => (await floating(event)).refreshState());
    ipcMain.handle('orbit:sdk:floating:punch', async (event, action) => (await floating(event)).submitPunch(action));
    ipcMain.handle('orbit:sdk:floating:openMain', async event => (await floating(event)).openMain());

    petHost.registerBotMessageHandler();
    petHost.registerFeedHandlers();
    ipcMain.handle('orbit:sdk:overlay:close', event => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.overlayDispatch || !hasExtensionCapability(inst.extension, 'window.overlay') ||
          event.senderFrame !== event.sender.mainFrame || event.sender !== inst.view.webContents) {
        throw new Error('无权关闭悬浮窗口');
      }
      this.close(inst.appId);
    });

    ipcMain.handle('orbit:sdk:reminders:schedule', (event, raw) =>
      this.reminders.schedule(authorizedCaller(event, 'reminders.schedule').appId, raw));
    ipcMain.handle('orbit:sdk:reminders:cancel', (event, id) =>
      this.reminders.cancel(authorizedCaller(event, 'reminders.schedule').appId, id));

    ipcMain.handle('orbit:sdk:overlay', (event, command) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.overlayDispatch || !hasExtensionCapability(inst.extension, 'window.overlay') ||
          event.senderFrame !== event.sender.mainFrame || event.sender !== inst.view.webContents) {
        throw new Error('未授权的悬浮窗口调用');
      }
      return inst.overlayDispatch(command);
    });

    ipcMain.handle('orbit:sdk:env:getInfo', (event) => {
      const inst = resolveCaller(event.sender.id);
      return {
        appId: inst.appId,
        name: inst.manifest.name,
        version: inst.manifest.version,
        mode: inst.mode,
        platform: process.platform,
        theme: this.resolveEffectiveTheme(),
        crossOriginIsolated: inst.manifest.runtime.crossOriginIsolated,
        orbitVersion: app.getVersion(),
      };
    });

    ipcMain.handle('orbit:sdk:env:getTheme', (event) => {
      resolveCaller(event.sender.id);
      return this.resolveEffectiveTheme();
    });

    ipcMain.handle('orbit:sdk:user:getCurrent', (event) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.manifest.permissions.scopes.includes('user.profile')) {
        throw new Error('应用未在 manifest 中声明 user.profile 权限');
      }
      const auth = this.deps.getAuthState();
      if (!auth.authenticated || !auth.profile) return null;
      return {
        userId: auth.profile.subject,
        username: auth.profile.username,
        displayName: auth.profile.name || auth.profile.username || '工作室成员',
        avatar: auth.profile.avatar,
        isAdmin: auth.isAdmin,
      };
    });
}
