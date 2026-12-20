import { MiniAppInstallStage, MiniAppKind } from '../../../../src/shared/business-enums';
import { OfficialFloating } from '../../../officialFloating';
import type { FloatingBallState, QuickPunchRequest, FloatingPunchResult } from '../../../../src/shared/ipc';
import { OfficialPet } from '../../../officialPet';
import { verifyOfficialOverlay } from '../../../officialOverlay';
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
  dialog,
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
import { z } from 'zod';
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
  const { resolveCaller, officialCaller } = shared;
    const floating = (event: Electron.IpcMainInvokeEvent) => {
      const inst = officialCaller(event, 'orbit-floating-ball', 'attendance.punch');
      return inst.floating ??= new OfficialFloating({
        getUserId: () => this.instances.get(inst.appId) === inst ? this.currentUser() : null,
        getFloatingState: this.deps.getFloatingState,
        submitPunch: this.deps.submitPunch,
        showMainWindow: this.deps.showMainWindow,
        confirm: message => this.confirmOverlay(inst, message),
      });
    };
    ipcMain.handle('orbit:sdk:floating:state', event => floating(event).getState());
    ipcMain.handle('orbit:sdk:floating:refresh', event => floating(event).refreshState());
    ipcMain.handle('orbit:sdk:floating:punch', (event, action) => floating(event).submitPunch(action));
    ipcMain.handle('orbit:sdk:floating:openMain', event => floating(event).openMain());

    const pet = (event: Electron.IpcMainInvokeEvent) => {
      const inst = officialCaller(event, 'orbit-desktop-pet', 'pet.feed');
      return inst.pet ??= new OfficialPet({
        getUserId: () => this.instances.get(inst.appId) === inst ? this.currentUser() : null,
        getOrbitApiToken: this.deps.getOrbitApiToken,
        confirm: message => this.confirmOverlay(inst, message),
        onWalletChanged: (userId) => {
          if (this.currentUser() !== userId) return;
          this.deps.notifyPetWalletChanged();
          // A replacement window may have loaded its profile while the request was still in flight.
          if (this.instances.get(inst.appId) !== inst) this.notifyOfficialPetWalletChanged();
        },
      });
    };
    ipcMain.handle('orbit:sdk:pet:profile', event => pet(event).getPetProfile());
    ipcMain.handle('orbit:sdk:pet:feed', (event, food, key, retry) =>
      pet(event).feedPet(food, key, retry === true));
    ipcMain.handle('orbit:sdk:overlay:close', event => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.overlayDispatch || event.senderFrame !== event.sender.mainFrame || event.sender !== inst.view.webContents) {
        throw new Error('无权关闭悬浮窗口');
      }
      this.close(inst.appId);
    });

    ipcMain.handle('orbit:sdk:reminders:schedule', (event, raw) =>
      this.reminders.schedule(officialCaller(event, 'orbit-floating-ball', 'reminders.schedule').appId, raw));
    ipcMain.handle('orbit:sdk:reminders:cancel', (event, id) =>
      this.reminders.cancel(officialCaller(event, 'orbit-floating-ball', 'reminders.schedule').appId, id));

    ipcMain.handle('orbit:sdk:overlay', (event, command) => {
      const inst = resolveCaller(event.sender.id);
      if (!inst.overlayDispatch || event.senderFrame !== event.sender.mainFrame || event.sender !== inst.view.webContents) {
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
