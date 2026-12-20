import type { DesktopPetMessageEvent, DesktopPetWindowState, ImportPetPackResult } from '../../../src/shared/pet';
import { PetPackManager } from '../../pet/petPackManager';
import { isAllowedPetFrameNavigation } from '../../pet/petProtocol';
import {
  clampPetAnchorX, computePetStageBounds,
} from '../../pet/desktopPetGeometry';
import { app, BrowserWindow, nativeTheme, screen, session, shell, WebContentsView } from 'electron';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CapsuleHealth } from '../../capsules/capsuleHealth';
import type { CapsuleManager, CapsuleMount, CapsuleProgress } from '../../capsules/capsuleManager';
import { DocHostMode } from '../../../src/shared/business-enums';
import { getOrbitEndpoints } from '../../../src/shared/env';
import type {
  ApproveChallengeEvent,
  BlogViewState,
  DocBounds,
  DocPageContext,
  DocViewState,
  FloatingAlertKind,
  FloatingBallDockEdge,
  FloatingBallState,
  FloatingHealthKind,
  HealthReminderDueEvent,
  ThemePreference,
  TrayPunchSummary,
} from '../../../src/shared/ipc';
import { DEFAULT_WEEK_TARGET_SECONDS } from '../../../src/shared/punch';
import { ORBIT_SHARED_PARTITION } from '../../auth/authService';
import { buildDocThemeSyncScript, docPageSlug } from '../../doc/docRoute';
import type { LocalDocHost } from '../../doc/localDocHost';
import { HealthReminderTimer } from '../../reminders/healthReminderTimer';
import type { ConfigStore } from '../../storage/configStore';
import type { LocalDB } from '../../storage/localDb';
import { BlogBrowserView } from '../blogView';
import {
  FLOATING_BALL_ANIMATION_TICK_MS,
  FLOATING_BALL_CANVAS_SIZE,
  FLOATING_BALL_EXPAND_ANIMATION_MS,
  clampFloatingBoundsToWorkArea,
  computeFloatingDockedBounds,
  computeFloatingDragBounds,
  computeFloatingDragOffset,
  computeFloatingExpandedBounds,
  detectFloatingDockEdge,
  evaluateFloatingExpandEase,
  getFloatingBallTargetSize,
  hasFloatingBoundsDrift,
  interpolateFloatingBounds,
  resolveFloatingDisplayWorkArea,
  resolveSavedFloatingBallState,
  type FloatingDragOffset,
  type FloatingPoint,
  type FloatingRect,
} from '../floatingBallGeometry';
import { getAliveWindow, safeSendToWindow } from '../safeSend';
import {
  centerOnDisplay,
  MIN_MAIN_HEIGHT,
  MIN_MAIN_WIDTH,
  resolveSafeWindowBounds,
} from '../windowState';
import { EMPTY_FLOATING_PUNCH_SUMMARY, type WindowHost } from './types';

export const petRepo = {
  listPetPacks(this: WindowHost) {
    return this.petPacks.listPacks();
  },

  getDesktopPetState(this: WindowHost): DesktopPetWindowState {
    const cfg = this.configStore.get();
    return {
      scale: cfg.desktopPetScale,
      petTheme: cfg.desktopPetTheme,
      roamEnabled: cfg.desktopPetRoamEnabled,
      anchorX: cfg.desktopPetAnchorX,
      enabled: cfg.desktopPetEnabled,
      displayMode: cfg.desktopPetDisplayMode,
      pack: this.petPacks.getPackById(cfg.desktopPetPackId),
      theme: this.currentTheme,
      visible: getAliveWindow(this.petWindow)?.isVisible() ?? false,
    };
  },

  emitDesktopPetState(this: WindowHost): void {
    if (!this.mainWindow && !this.petWindow) return;
    const state = this.getDesktopPetState();
    safeSendToWindow(this.mainWindow, 'orbit:pet:stateChanged', state);
    safeSendToWindow(this.petWindow, 'orbit:pet:stateChanged', state);
  },

  selectPetPack(this: WindowHost, id: string): DesktopPetWindowState {
    this.configStore.update({ desktopPetPackId: this.petPacks.getPackById(id).id });
    this.emitDesktopPetState();
    return this.getDesktopPetState();
  },

  importPetPackFromPath(this: WindowHost, file: string): ImportPetPackResult {
    try {
      const pack = this.petPacks.importFromFile(file);
      this.emitDesktopPetState();
      return { ok: true, pack, message: pack.compatibilityNote };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },

  removePetPack(this: WindowHost, id: string): { ok: boolean; message?: string } {
    try {
      this.petPacks.removePack(id);
      if (this.configStore.get().desktopPetPackId === id) this.selectPetPack(id);
      else this.emitDesktopPetState();
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },

  isDesktopPetRenderer(this: WindowHost, id: number | undefined): boolean {
    return id !== undefined && getAliveWindow(this.petWindow)?.webContents.id === id;
  },

  resolvePetPackAsset(this: WindowHost, packId: string, relPath: string) {
    return this.petPacks.resolvePackAssetPath(packId, relPath);
  },

  savePetAnchorX(this: WindowHost, ratio: number): void {
    this.configStore.update({ desktopPetAnchorX: clampPetAnchorX(ratio) });
  },

  syncDesktopPetCursorGaze(this: WindowHost): void {
    clearInterval(this.petCursorTimer);
    this.petCursorTimer = undefined;
    const win = getAliveWindow(this.petWindow);
    if (this.isQuitting || !win?.isVisible() || win.isMinimized()) return;
    let previous: FloatingPoint | undefined;
    const poll = () => {
      if (win.isDestroyed()) return;
      const point = screen.getCursorScreenPoint();
      if (point.x === previous?.x && point.y === previous.y) return;
      previous = point;
      const { x, y, width, height } = win.getBounds();
      safeSendToWindow(win, 'orbit:pet:cursor', {
        screenX: point.x, screenY: point.y, winX: x, winY: y, winWidth: width, winHeight: height,
      });
    };
    poll();
    this.petCursorTimer = setInterval(poll, 1000 / 30);
  },

  ensurePetWindow(this: WindowHost): void {
    if (this.isQuitting || getAliveWindow(this.petWindow)) return;
    const win = new BrowserWindow({
      ...computePetStageBounds(screen.getPrimaryDisplay().workArea),
      type: process.platform === 'win32' ? 'toolbar' : undefined,
      frame: false,
      transparent: true,
      hasShadow: false,
      roundedCorners: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      focusable: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: this.preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true,
      },
    });
    this.petWindow = win;
    if (process.platform === 'win32') {
      win.on('focus', () => {
        if (typeof win.setSkipTaskbar === 'function') win.setSkipTaskbar(true);
      });
    }
    this.petReady = false;
    this.setPetIgnoreMouseEvents(true);
    const syncCursor = () => this.syncDesktopPetCursorGaze();
    win.on('show', syncCursor);
    win.on('hide', syncCursor);
    win.on('minimize', syncCursor);
    win.on('restore', syncCursor);
    const syncBounds = () => {
      if (win.isDestroyed()) return;
      const bounds = computePetStageBounds(screen.getPrimaryDisplay().workArea);
      const current = win.getBounds();
      if (current.x !== bounds.x || current.y !== bounds.y || current.width !== bounds.width || current.height !== bounds.height) {
        win.setBounds(bounds, false);
        syncCursor();
      }
    };
    screen.on('display-added', syncBounds);
    screen.on('display-removed', syncBounds);
    screen.on('display-metrics-changed', syncBounds);
    win.webContents.on('will-frame-navigate', (event) => {
      if (!event.isMainFrame && !isAllowedPetFrameNavigation(event.url, this.getActivePetPackId())) {
        event.preventDefault();
      }
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.once('ready-to-show', () => {
      if (this.petWindow !== win) return;
      this.petReady = true;
      this.syncDesktopPetVisibility();
      this.emitDesktopPetState();
      for (const message of this.petPendingMessages.splice(0)) {
        safeSendToWindow(win, 'orbit:pet:message', message);
      }
    });
    win.once('closed', () => {
      // 无论当前 petWindow 是否已被新窗口替换，都先解绑本窗口注册的 screen 监听器，防止监听器泄漏
      screen.off('display-added', syncBounds);
      screen.off('display-removed', syncBounds);
      screen.off('display-metrics-changed', syncBounds);
      if (this.petWindow !== win) return;
      this.petWindow = null;
      this.petReady = this.petIgnoreMouse = this.petPeekVisible = false;
      syncCursor();
      this.petPendingMessages = [];
    });
    const load = this.rendererEntry.devUrl
      ? win.loadURL(this.rendererEntry.devUrl + '#desktop-pet')
      : win.loadFile(this.rendererEntry.htmlPath, { hash: 'desktop-pet' });
    void load.catch(error => {
      console.error('桌宠窗口加载失败', error);
      if (this.petWindow === win) this.destroyPetWindow();
    });
  },

  resetDesktopPetSession(this: WindowHost): void {
    this.destroyPetWindow();
    this.syncDesktopPetVisibility();
  },

  destroyPetWindow(this: WindowHost): void {
    clearInterval(this.petCursorTimer);
    this.petCursorTimer = undefined;
    this.petPendingMessages = [];
    this.petPeekVisible = false;
    getAliveWindow(this.petWindow)?.destroy();
  },

  syncDesktopPetVisibility(this: WindowHost): void {
    const cfg = this.configStore.get();
    if (this.isQuitting || !this.isAuthenticated() || !cfg.desktopPetEnabled) return this.destroyPetWindow();
    if (cfg.desktopPetDisplayMode === 'always') this.petPeekVisible = false;
    else if (!this.petPeekVisible) {
      this.petWindow?.hide();
      return;
    }
    this.ensurePetWindow();
    if (!this.petReady || !this.petWindow) return;
    if (!this.petWindow.isVisible()) this.petWindow.showInactive();
  },

  pushDesktopPetMessage(this: WindowHost, message: DesktopPetMessageEvent): void {
    const cfg = this.configStore.get();
    if (this.isQuitting || !this.isAuthenticated() || !cfg.desktopPetEnabled) return;
    if (cfg.desktopPetDisplayMode === 'on_push') this.petPeekVisible = true;
    const wasVisible = this.petWindow?.isVisible();
    if (!wasVisible) this.syncDesktopPetVisibility();
    if (!this.petReady) this.petPendingMessages.push(message);
    else {
      safeSendToWindow(this.petWindow, 'orbit:pet:message', message);
      if (!wasVisible) this.emitDesktopPetState();
    }
  },

  handlePetBubbleIdle(this: WindowHost): void {
    if (this.configStore.get().desktopPetDisplayMode !== 'on_push') return;
    this.petPeekVisible = false;
    this.petWindow?.hide();
    this.emitDesktopPetState();
  },

  notifyPetWalletChanged(this: WindowHost): void {
    safeSendToWindow(this.mainWindow, 'orbit:pet:walletChanged');
    safeSendToWindow(this.petWindow, 'orbit:pet:walletChanged');
  },

  setPetIgnoreMouseEvents(this: WindowHost, ignore: boolean): void {
    if (!this.petWindow || ignore === this.petIgnoreMouse) return;
    this.petWindow.setIgnoreMouseEvents(ignore, { forward: true });
    this.petIgnoreMouse = ignore;
  },

  startPetDrag(this: WindowHost, _cursor: FloatingPoint): void {},

  movePetDrag(this: WindowHost, _cursor: FloatingPoint): void {},

  endPetDrag(this: WindowHost): void {},

  openMainToTab(this: WindowHost, tab: 'inbox' | 'settings'): void {
    this.showMainWindow();
    const win = this.mainWindow;
    const navigate = () => safeSendToWindow(win, 'orbit:pet:navigateMain', tab);
    if (this.mainWindowReady) navigate();
    else win?.once('ready-to-show', navigate);
  },
};

export type PetRepo = typeof petRepo;
