import { MiniAppInstallStage, MiniAppKind } from '../../../src/shared/business-enums';
import type { TrayPunchSummary, QuickPunchRequest, FloatingPunchResult } from '../../../src/shared/ipc';
import { MiniAppReminderScheduler } from '../../reminders/miniAppReminderScheduler';
import type { createOverlay } from '../overlay';
import { WorkspaceDisplayMode } from '../../../src/shared/business-enums';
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
import { getOrbitEndpoints } from '../../../src/shared/env';
import type { AuthState, ThemePreference } from '../../../src/shared/ipc';
import {
  MINIAPP_ECONOMY_LIMITS,
  MINIAPP_INSTALL_CANCELLED_MESSAGE,
  MiniAppDisplayModeSchema,
  MiniAppPermissionScopeSchema,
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
  type MiniAppPermissionScope,
  type MiniAppRuntimeSnapshot,
  type MiniAppUserPref,
  type OrbitAppManifest,
  type RunningMiniAppState,
} from '../../../src/shared/miniapp';
import type { ExtensionGrantState } from '../../../src/shared/extension';
import type { LocalDB } from '../../storage/localDb';
import { safeSendToWindow } from '../../windows/safeSend';
import type { MiniAppPackageManager } from '../packageManager';
import {
  buildContainerSecurityHeaders,
  resolveAssetHeaders,
  resolveSafeBundleFile,
} from '../protocolHeaders';

import { MINIAPP_PROTOCOL_SCHEME, STANDALONE_HEADER_HEIGHT, registerMiniAppProtocolScheme, ActiveProtocolTarget, RunningMiniAppInstance, ContainerManagerDeps, isLocalhostDevUrl, ContainerHost } from './types';

function toGrantState(appId: string, pref: MiniAppUserPref): ExtensionGrantState {
  return {
    appId,
    enabled: pref.enabled !== false,
    grantedScopes: pref.grantedScopes ?? [],
  };
}

export const lifecycleRepo = {
  async reportPresence(this: ContainerHost, appId: string, appName: string, appType: string): Promise<void> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return;
      const base = getOrbitEndpoints().orbitApiBase;
      await fetch(`${base}/api/v1/apps/${encodeURIComponent(appId)}/presence`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ appName, appType }),
      });
    } catch {
      // 静默忽略网络抖动，不影响本地运行
    }
  },

  async clearPresence(this: ContainerHost, appId: string): Promise<void> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return;
      const base = getOrbitEndpoints().orbitApiBase;
      await fetch(`${base}/api/v1/apps/${encodeURIComponent(appId)}/presence`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // 静默忽略
    }
  },

  async endPlaySession(this: ContainerHost, appId: string, durationSeconds: number): Promise<void> {
    try {
      const token = await this.deps.getOrbitApiToken();
      if (!token) return;
      const base = getOrbitEndpoints().orbitApiBase;
      await fetch(`${base}/api/v1/apps/${encodeURIComponent(appId)}/play-session/end`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ durationSeconds }),
      });
    } catch {
      // 静默忽略
    }
  },

  getExtensionState(this: ContainerHost, appId: string): ExtensionGrantState {
    const pref = this.deps.localDb.getAppPref(this.deps.getScopeKey(), appId);
    return toGrantState(appId, pref);
  },

  grantExtensionScopes(
    this: ContainerHost,
    appId: string,
    scopes: MiniAppPermissionScope[],
  ): ExtensionGrantState {
    const validated = MiniAppPermissionScopeSchema.array().parse(scopes);
    const scopeKey = this.deps.getScopeKey();
    const current = this.deps.localDb.getAppPref(scopeKey, appId);
    const merged = new Set<MiniAppPermissionScope>(current.grantedScopes ?? []);
    for (const scope of validated) merged.add(scope);
    const next = this.deps.localDb.setAppPref(scopeKey, appId, { grantedScopes: [...merged] });
    const inst = this.instances.get(appId);
    if (inst && inst.grantScopeKey === scopeKey) {
      inst.grantedScopes = next.grantedScopes ?? [];
    }
    if (validated.includes('reminders.schedule')) this.reminders.refresh();
    return toGrantState(appId, next);
  },

  revokeExtensionScopes(
    this: ContainerHost,
    appId: string,
    scopes: MiniAppPermissionScope[],
  ): ExtensionGrantState {
    const validated = MiniAppPermissionScopeSchema.array().parse(scopes);
    const scopeKey = this.deps.getScopeKey();
    const current = this.deps.localDb.getAppPref(scopeKey, appId);
    const removed = new Set<MiniAppPermissionScope>(validated);
    const next = this.deps.localDb.setAppPref(scopeKey, appId, {
      grantedScopes: (current.grantedScopes ?? []).filter((scope) => !removed.has(scope)),
    });
    const inst = this.instances.get(appId);
    if (inst && inst.grantScopeKey === scopeKey) {
      inst.grantedScopes = next.grantedScopes ?? [];
      if (inst.overlayDispatch && !this.hasInstanceCapability(inst, 'window.overlay')) {
        this.close(appId);
      }
    }
    if (validated.includes('reminders.schedule')) this.reminders.refresh();
    return toGrantState(appId, next);
  },

  setExtensionGrantedScopes(
    this: ContainerHost,
    appId: string,
    scopes: MiniAppPermissionScope[],
  ): ExtensionGrantState {
    const validated = MiniAppPermissionScopeSchema.array().parse(scopes);
    const scopeKey = this.deps.getScopeKey();
    const current = this.deps.localDb.getAppPref(scopeKey, appId);
    const next = this.deps.localDb.setAppPref(scopeKey, appId, { grantedScopes: validated });
    const inst = this.instances.get(appId);
    if (inst && inst.grantScopeKey === scopeKey) {
      inst.grantedScopes = next.grantedScopes ?? [];
      if (inst.overlayDispatch && !this.hasInstanceCapability(inst, 'window.overlay')) {
        this.close(appId);
      }
    }
    if (
      (current.grantedScopes ?? []).includes('reminders.schedule') ||
      validated.includes('reminders.schedule')
    ) {
      this.reminders.refresh();
    }
    return toGrantState(appId, next);
  },

  setExtensionEnabled(this: ContainerHost, appId: string, enabled: boolean): ExtensionGrantState {
    const scopeKey = this.deps.getScopeKey();
    const next = this.deps.localDb.setAppPref(scopeKey, appId, { enabled });
    this.rememberExtensionEnabled(appId, enabled);
    if (!enabled) {
      if (typeof this.deps.packageManager.cancelInstall === 'function') {
        this.deps.packageManager.cancelInstall(appId);
      }
      const check = this.overlayChecks.get(appId);
      check?.abort(new Error(MINIAPP_INSTALL_CANCELLED_MESSAGE));
      this.close(appId);
    }
    this.reminders.refresh();
    return toGrantState(appId, next);
  },

  close(this: ContainerHost, appId: string): void {
    const inst = this.instances.get(appId);
    if (!inst) return;
    this.instances.delete(appId);
    this.protocolTargets.delete(appId);

    const localWatcher = inst.localWatcher;
    inst.localWatcher = undefined;
    try {
      localWatcher?.stop();
    } catch {
      // 忽略监听器关闭异常
    }

    if (inst.presenceTimer) {
      clearInterval(inst.presenceTimer);
      inst.presenceTimer = undefined;
      // 仅结算启动过在玩心跳的会话。
      if (inst.source === 'installed') {
        const durationSeconds = Math.max(0, Math.round((Date.now() - inst.startedAt) / 1000));
        void this.endPlaySession(appId, durationSeconds);
      } else if (inst.source === 'builtin') {
        void this.clearPresence(appId);
      }
    }

    const wc = inst.view.webContents;
    if (!wc.isDestroyed()) {
      this.webContentsToAppId.delete(wc.id);
    }

    const mainWin = this.deps.getMainWindow();
    if (mainWin && !mainWin.isDestroyed()) {
      try {
        mainWin.contentView.removeChildView(inst.view);
      } catch {
        // 忽略
      }
    }

    const oldWin = inst.standaloneWindow;
    if (oldWin && !oldWin.isDestroyed()) {
      inst.standaloneWindow = null;
      this.closingForReparent.add(oldWin);
      try {
        oldWin.contentView.removeChildView(inst.view);
      } catch {
        // 忽略
      }
      if (!inst.overlayDispatch) oldWin.destroy();
    }

    try {
      if (!wc.isDestroyed()) {
        wc.close();
      }
    } catch {
      // 忽略关闭异常
    }

    if (inst.source === 'installed') {
      void this.deps.packageManager.releaseInstalledDir(appId).catch((error) =>
        console.warn('[orbit:hub] obsolete build cleanup failed', error));
    }
    // 让内置窗口先接回显示，避免最后一个悬浮窗销毁时 Electron 提前退出。
    try {
      this.emitRuntimeChanged();
    } finally {
      if (inst.overlayDispatch && oldWin && !oldWin.isDestroyed()) oldWin.destroy();
    }
  },

  destroyMainWindowHostedApps(this: ContainerHost): void {
    for (const inst of [...this.instances.values()]) {
      if (!inst.standaloneWindow) {
        this.close(inst.appId);
      }
    }
  },

  closeOverlays(this: ContainerHost): void {
    this.overlaySession++;
    for (const appId of this.overlayInstalls.keys()) this.deps.packageManager.cancelInstall(appId);
    this.overlayInstalls.clear();
    for (const check of this.overlayChecks.values()) check.abort(new Error(MINIAPP_INSTALL_CANCELLED_MESSAGE));
    for (const inst of this.instances.values()) if (inst.overlayDispatch) this.close(inst.appId);
  },

  destroyAll(this: ContainerHost): void {
    this.closeOverlays();
    for (const appId of [...this.instances.keys()]) {
      this.close(appId);
    }
  },
};

export type LifecycleRepo = typeof lifecycleRepo;
