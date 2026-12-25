import { MiniAppInstallStage, MiniAppKind } from '../../../../src/shared/business-enums';
import type { OfficialFloating } from '../../../officialFloating';
import type { TrayPunchSummary, QuickPunchRequest, FloatingPunchResult } from '../../../../src/shared/ipc';
import type { OfficialPet } from '../../../officialPet';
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
    const floating = async (event: Electron.IpcMainInvokeEvent) => {
      const inst = officialCaller(event, 'orbit-floating-ball', 'attendance.punch');
      if (inst.floating) return inst.floating;
      const { OfficialFloating } = await import('../../../officialFloating');
      officialCaller(event, inst.appId, 'attendance.punch');
      return inst.floating ??= new OfficialFloating({
        getUserId: () => this.ownsOverlay(inst) ? this.currentUser() : null,
        getFloatingState: this.deps.getFloatingState,
        submitPunch: this.deps.submitPunch,
        showMainWindow: this.deps.showMainWindow,
        confirm: message => this.confirmOverlay(inst, message),
      });
    };
    ipcMain.handle('orbit:sdk:floating:legacy', async event => {
      const inst = officialCaller(event, 'orbit-floating-ball', 'reminders.schedule');
      if (!await this.confirmOverlay(inst, '预览这台设备的内置饮水和活动偏好？不导入历史计数，也不会开启提醒。')) return null;
      const { readLegacyHealth } = await import('../../../legacyHealth');
      officialCaller(event, inst.appId, 'reminders.schedule');
      return readLegacyHealth(app.getPath('userData'), this.deps.getLegacyConfig(), this.currentUser()!);
    });
    ipcMain.handle('orbit:sdk:pet:scriptOff', event => {
      const inst = officialCaller(event, 'orbit-desktop-pet', 'pet.feed');
      inst.scriptPack = undefined;
      inst.scriptPending = undefined;
    });
    ipcMain.handle('orbit:sdk:pet:script', async (event, id) => {
      const inst = officialCaller(event, 'orbit-desktop-pet', 'pet.feed');
      if (inst.scriptPending || typeof id !== 'string') return null;
      const pending = Symbol();
      inst.scriptPending = pending;
      try {
        const { snapshotPetScript } = await import('../../../pet/petPackManager');
        if (inst.scriptPending !== pending) return null;
        let pack;
        try {
          pack = await snapshotPetScript(app.getPath('userData'), id);
        } catch {
          throw new Error('旧版交互包不可用');
        }
        if (inst.scriptPending !== pending || !this.ownsOverlay(inst)) return null;
        if (!await this.confirmOverlay(inst, `仅本次运行「${pack.name}」（${id}）的本地脚本？请只启用可信皮肤。`)) return null;
        if (inst.scriptPending !== pending) return null;
        officialCaller(event, inst.appId, 'pet.feed');
        inst.scriptPack = pack;
        return { id, name: pack.name, entryUrl: pack.entryUrl };
      } finally {
        if (inst.scriptPending === pending) inst.scriptPending = undefined;
      }
    });
    ipcMain.handle('orbit:sdk:pet:legacy', async event => {
      const inst = officialCaller(event, 'orbit-desktop-pet', 'pet.feed');
      const { readLegacyPet, listLegacyPets } = await import('../../../legacyPet');
      const root = app.getPath('userData');
      const packs = await listLegacyPets(root);
      const check = () => {
        if (officialCaller(event, inst.appId, 'pet.feed') !== inst || !inst.standaloneWindow ||
            inst.standaloneWindow.isDestroyed()) throw new Error('桌宠窗口已关闭');
        return inst.standaloneWindow;
      };
      check();
      if (!packs.length) throw new Error('未找到可导入的旧版皮肤');
      const config = this.deps.getLegacyConfig();
      let index = Math.max(0, packs.findIndex(pack => pack.id === config.desktopPetPackId));
      if (packs.length > 1) {
        let offset = 0;
        while (true) {
          const page = packs.slice(offset, offset + 4);
          const buttons = ['取消', ...page.map(pack => `${pack.name} (${pack.id})`)];
          if (packs.length > 4) buttons.push(offset + 4 < packs.length ? '下一页' : '回到首页');
          const { response } = await dialog.showMessageBox(check(), {
            title: 'Orbit', message: '选择要复制的旧版皮肤', buttons, cancelId: 0, defaultId: 0,
          });
          if (response <= 0) throw new Error('已取消导入');
          if (response <= page.length) {
            index = offset + response - 1;
            break;
          }
          offset = offset + 4 < packs.length ? offset + 4 : 0;
        }
      }
      check();
      const { name, id } = packs[index];
      if (!await this.confirmOverlay(inst, `将「${name}」（${id}）复制到当前账号？保留原文件，不运行脚本。`)) {
        throw new Error('已取消导入');
      }
      check();
      const result = await readLegacyPet(root, { ...config, desktopPetPackId: id });
      check();
      return result;
    });
    ipcMain.handle('orbit:sdk:floating:state', async event => (await floating(event)).getState());
    ipcMain.handle('orbit:sdk:floating:refresh', async event => (await floating(event)).refreshState());
    ipcMain.handle('orbit:sdk:floating:punch', async (event, action) => (await floating(event)).submitPunch(action));
    ipcMain.handle('orbit:sdk:floating:openMain', async event => (await floating(event)).openMain());

    ipcMain.handle('orbit:sdk:events:bot', async (event, raw) => {
      const inst = officialCaller(event, 'orbit-desktop-pet', 'events.bot');
      if (typeof inst.botMessages === 'symbol') throw new Error('正在确认消息授权');
      if (!z.boolean().parse(raw)) {
        inst.botMessages = false;
        return false;
      }
      if (inst.botMessages) return true;
      const pending = Symbol();
      inst.botMessages = pending;
      try {
        const confirmed = await this.confirmOverlay(inst, '允许官方桌宠在本次运行期间显示机器人消息摘要？');
        if (inst.botMessages !== pending) return false;
        inst.botMessages = confirmed;
        return inst.botMessages;
      } finally {
        if (inst.botMessages === pending) inst.botMessages = false;
      }
    });

    const pet = async (event: Electron.IpcMainInvokeEvent) => {
      const inst = officialCaller(event, 'orbit-desktop-pet', 'pet.feed');
      if (inst.pet) return inst.pet;
      const { OfficialPet } = await import('../../../officialPet');
      officialCaller(event, inst.appId, 'pet.feed');
      return inst.pet ??= new OfficialPet({
        getUserId: () => this.ownsOverlay(inst) ? this.currentUser() : null,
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
    ipcMain.handle('orbit:sdk:pet:profile', async event => (await pet(event)).getPetProfile());
    ipcMain.handle('orbit:sdk:pet:feed', async (event, food, key, retry) =>
      (await pet(event)).feedPet(food, key, retry === true));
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
