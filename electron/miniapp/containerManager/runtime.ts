import { MiniAppInstallStage, MiniAppKind } from '../../../src/shared/business-enums';
import type { OfficialFloating } from '../../officialFloating';
import type { TrayPunchSummary, QuickPunchRequest, FloatingPunchResult } from '../../../src/shared/ipc';
import type { OfficialPet } from '../../officialPet';
import { verifyOfficialOverlay } from '../../officialOverlay';
import { MiniAppReminderScheduler } from '../../reminders/miniAppReminderScheduler';
import { createOverlay } from '../overlay';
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
} from '../../../src/shared/miniapp';
import type { LocalDB } from '../../storage/localDb';
import { safeSendToWindow } from '../../windows/safeSend';
import type { MiniAppPackageManager } from '../packageManager';
import {
  buildContainerSecurityHeaders,
  resolveAssetHeaders,
  resolveSafeBundleFile,
} from '../protocolHeaders';

import { MINIAPP_PROTOCOL_SCHEME, STANDALONE_HEADER_HEIGHT, registerMiniAppProtocolScheme, ActiveProtocolTarget, RunningMiniAppInstance, ContainerManagerDeps, isLocalhostDevUrl, ContainerHost } from './types';

export const runtimeRepo = {
  async confirmOverlay(this: ContainerHost, inst: RunningMiniAppInstance, message: string): Promise<boolean> {
    const win = inst.standaloneWindow;
    if (!win || win.isDestroyed() || this.instances.get(inst.appId) !== inst) return false;
    const result = await dialog.showMessageBox(win, {
      type: 'question', title: 'Orbit', message, buttons: ['取消', '确认'], defaultId: 0, cancelId: 0,
    });
    return result.response === 1 && !win.isDestroyed() && this.instances.get(inst.appId) === inst;
  },

  broadcastFloatingState(this: ContainerHost, state: TrayPunchSummary): void {
    const inst = this.instances.get('orbit-floating-ball');
    if (inst?.floating && this.ownsOverlay(inst) && !inst.view.webContents.isDestroyed()) {
      inst.view.webContents.send('orbit:sdk:event:floating', inst.floating.summarize(state));
    }
  },

  deliverBotMessage(this: ContainerHost, message: import('../../../src/shared/pet').DesktopPetMessageEvent): boolean {
    const inst = this.instances.get('orbit-desktop-pet');
    if (message.silent || inst?.botMessages !== true || !this.ownsOverlay(inst) || inst.loading || inst.error) return false;
    const wc = inst.view.webContents;
    if (wc.isDestroyed() || wc.isCrashed()) return false;
    const { title, level, mood } = message;
    const text = message.bubbleText || message.body || title;
    wc.send('orbit:sdk:event:botMessage', { title, level, mood, bubbleText: Array.from(text).slice(0, 120).join('') });
    return true;
  },

  notifyOfficialPetWalletChanged(this: ContainerHost): void {
    const inst = this.instances.get('orbit-desktop-pet');
    if (!inst?.overlayDispatch || !this.ownsOverlay(inst) || !inst.manifest.permissions.scopes.includes('pet.feed')) return;
    const wc = inst.view.webContents;
    if (!wc.isDestroyed() && !wc.isCrashed()) wc.send('orbit:sdk:event:petWalletChanged');
  },

  resolveEffectiveTheme(this: ContainerHost): 'light' | 'dark' {
    if (this.currentTheme === 'system') {
      return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    }
    return this.currentTheme;
  },

  onRuntimeChanged(this: ContainerHost, listener: (snapshot: MiniAppRuntimeSnapshot) => void): () => void {
    this.runtimeListeners.add(listener);
    return () => this.runtimeListeners.delete(listener);
  },

  getRuntimeSnapshot(this: ContainerHost): MiniAppRuntimeSnapshot {
    return {
      apps: [...this.instances.values()].map((inst) => this.toState(inst)),
    };
  },

  toState(this: ContainerHost, inst: RunningMiniAppInstance): RunningMiniAppState {
    return {
      appId: inst.appId,
      name: inst.manifest.name,
      type: inst.manifest.type,
      engine: inst.manifest.engine,
      version: inst.manifest.version,
      mode: inst.mode,
      supportedModes: inst.manifest.window.supportedModes,
      sidepanelWidth: inst.sidepanelWidth,
      source: inst.source,
      bundleSha256: inst.bundleSha256,
      crossOriginIsolated: inst.manifest.runtime.crossOriginIsolated,
      loading: inst.loading,
      error: inst.error,
      overlayHidden: this.overlayHidden,
      iconUrl: inst.iconUrl,
      devUrl: inst.devUrl,
      localDir: inst.localDir,
    };
  },

  emitRuntimeChanged(this: ContainerHost): void {
    const snapshot = this.getRuntimeSnapshot();
    for (const listener of this.runtimeListeners) {
      listener(snapshot);
    }
    for (const inst of this.instances.values()) {
      if (inst.standaloneWindow && !inst.standaloneWindow.isDestroyed()) {
        safeSendToWindow(inst.standaloneWindow, 'orbit:hub:runtimeChanged', snapshot);
      }
    }
  },

  syncTheme(this: ContainerHost, theme: ThemePreference): void {
    this.currentTheme = theme;
    const resolved = this.resolveEffectiveTheme();
    for (const inst of this.instances.values()) {
      if (!inst.view.webContents.isDestroyed()) {
        inst.view.webContents.send('orbit:sdk:event:themeChanged', resolved);
      }
      if (inst.standaloneWindow && !inst.standaloneWindow.isDestroyed()) {
        if (!inst.overlayDispatch && process.platform !== 'darwin' && typeof inst.standaloneWindow.setTitleBarOverlay === 'function') {
          inst.standaloneWindow.setTitleBarOverlay({
            color: '#00000000',
            symbolColor: resolved === 'dark' ? '#e2e8f0' : '#334155',
            height: STANDALONE_HEADER_HEIGHT,
          });
        }
      }
    }
  },

  setOverlayVisible(this: ContainerHost, visible: boolean): void {
    this.overlayHidden = visible;
    this.syncMainWindowHostedViews();
    this.emitRuntimeChanged();
  },

  setSidepanelBounds(this: ContainerHost, bounds: MiniAppBounds, width?: number): void {
    this.sidepanelBounds = bounds;
    if (typeof width === 'number' && width >= 320 && width <= 640) {
      const sideApp = this.findByMode(WorkspaceDisplayMode.Sidepanel);
      if (sideApp) {
        sideApp.sidepanelWidth = Math.round(width);
        this.deps.localDb.setAppPref(this.deps.getScopeKey(), sideApp.appId, {
          sidepanelWidth: sideApp.sidepanelWidth,
        });
      }
    }
    this.syncMainWindowHostedViews();
  },

  setWorkspaceBounds(this: ContainerHost, bounds: MiniAppBounds): void {
    this.workspaceBounds = bounds;
    this.syncMainWindowHostedViews();
  },

  dispatchRealtimeEvent(this: ContainerHost, payload: {
    appId: string;
    roomId?: string | null;
    event: string;
    payload?: unknown;
    ts?: number;
  }): void {
    const inst = this.instances.get(payload.appId);
    if (!inst || inst.view.webContents.isDestroyed()) return;
    // 平台级组队邀请回执事件（orbit.invite.responded）允许免 realtime.room 声明直接送达房主容器
    if (
      payload.event !== 'orbit.invite.responded' &&
      !inst.manifest.permissions.scopes.includes('realtime.room')
    ) {
      return;
    }
    inst.view.webContents.send('orbit:sdk:event:realtime', {
      roomId: payload.roomId ?? null,
      event: payload.event,
      payload: payload.payload ?? null,
      ts: payload.ts ?? Date.now(),
    });
  },
};

export type RuntimeRepo = typeof runtimeRepo;
