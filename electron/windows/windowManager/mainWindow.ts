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

export const mainWindowRepo = {
  syncTheme(this: WindowHost, theme: ThemePreference): void {
    this.currentTheme = theme;
    nativeTheme.themeSource = theme;
    this.localDocHost.setTheme(theme);
    this.applyTitleBarOverlay();
    this.applyThemeToDocView();
    this.emitFloatingState();
    this.emitDesktopPetState();
  },

  applyTitleBarOverlay(this: WindowHost): void {
    if (process.platform === 'darwin') return;
    const win = this.mainWindow;
    if (!win || win.isDestroyed()) return;
    const isDark = nativeTheme.shouldUseDarkColors;
    win.setBackgroundColor(isDark ? '#0d1117' : '#f3f6fb');
    if (typeof win.setTitleBarOverlay === 'function') {
      win.setTitleBarOverlay({
        color: '#00000000',
        symbolColor: isDark ? '#e2e8f0' : '#334155',
        height: 36,
      });
    }
  },

  applyThemeToDocView(this: WindowHost): void {
    const wc = this.docView?.webContents;
    if (!wc || wc.isDestroyed()) return;
    const currentUrl = wc.getURL();
    if (!this.isDocAppOrigin(currentUrl)) return;

    wc.send('orbit:doc-bridge:themeChanged', this.currentTheme);

    const getWindowTheme = () => {
      if (this.currentTheme === 'system') {
        if (nativeTheme.shouldUseDarkColors) {
          return 'dark';
        }
        return 'light';
      }
      return this.currentTheme;
    };
    const resolved = getWindowTheme();

    const script = buildDocThemeSyncScript(this.currentTheme, resolved);
    void wc.executeJavaScript(script).catch(() => undefined);
  },

  getMainWindow(this: WindowHost): BrowserWindow | null {
    return getAliveWindow(this.mainWindow);
  },

  getPetWindow(this: WindowHost): BrowserWindow | null {
    return getAliveWindow(this.petWindow);
  },

  getActivePetPackId(this: WindowHost): string {
    return this.petPacks.getPackById(this.configStore.get().desktopPetPackId).id;
  },

  markQuitting(this: WindowHost): void {
    this.isQuitting = true;
    this.destroyPetWindow();
    this.stopFloatingBoundsAnimation();
    this.stopFloatingCursorGaze();
    this.healthTimer.stop();
  },

  startHealthReminderTimer(this: WindowHost): void {
    this.healthTimer.start();
  },

  stopHealthReminderTimer(this: WindowHost): void {
    this.healthTimer.stop();
  },

  createMainWindow(this: WindowHost): BrowserWindow {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.showMainWindow();
      return this.mainWindow;
    }

    const cfg = this.configStore.get();
    const displays = screen.getAllDisplays().map((d) => d.workArea);
    const primary = screen.getPrimaryDisplay().workArea;
    const safeBounds = resolveSafeWindowBounds(cfg.windowBounds, displays, primary);
    const isMac = process.platform === 'darwin';

    const resolveBackgroundColor = () => {
      if (isMac) {
        return '#00000000';
      }
      if (nativeTheme.shouldUseDarkColors) {
        return '#0d1117';
      }
      return '#f3f6fb';
    };
    const resolveTitleBarOverlay = () => {
      if (!isMac) {
        return {
          color: '#00000000',
          symbolColor: nativeTheme.shouldUseDarkColors ? '#e2e8f0' : '#334155',
          height: 36,
        };
      }
      return undefined;
    };
    const win = new BrowserWindow({
      x: safeBounds.x,
      y: safeBounds.y,
      width: safeBounds.width,
      height: safeBounds.height,
      minWidth: MIN_MAIN_WIDTH,
      minHeight: MIN_MAIN_HEIGHT,
      show: false,
      title: 'Orbit · 伴程',
      icon: this.rendererEntry.iconPath,
      // Apple HIG：macOS 左侧红绿灯 + 液态玻璃原生 vibrancy；Windows 统一 36px 顶部标题栏 + 动态明暗三键
      titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
      trafficLightPosition: isMac ? { x: 16, y: 14 } : undefined,
      titleBarOverlay: resolveTitleBarOverlay(),
      vibrancy: isMac ? 'under-window' : undefined,
      visualEffectState: isMac ? 'active' : undefined,
      backgroundColor: resolveBackgroundColor(),
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    this.mainWindow = win;
    this.mainWindowReady = false;

    win.once('ready-to-show', () => {
      this.mainWindowReady = true;
      if (safeBounds.isMaximized) win.maximize();
      win.show();
      app.focus({ steal: true });
      win.focus();
      this.syncFloatingBallVisibility();
    });

    const syncFloating = () => this.syncFloatingBallVisibility();
    win.on('focus', syncFloating);
    win.on('focus', () => {
      if (this.docActive) this.capsules?.onFocus();
    });
    const pauseDoc = () => this.capsuleHealth?.setPaused('background', true);
    const resumeDoc = () => this.capsuleHealth?.setPaused('background', !this.docActive || win.isMinimized() || !win.isVisible());
    win.on('minimize', pauseDoc);
    win.on('hide', pauseDoc);
    win.on('show', resumeDoc);
    win.on('restore', resumeDoc);
    win.on('blur', () => this.setShortcutRecording(false));
    win.on('minimize', syncFloating);
    win.on('restore', syncFloating);
    win.on('show', syncFloating);
    win.on('hide', syncFloating);

    const scheduleSaveBounds = () => {
      if (this.boundsSaveTimer) clearTimeout(this.boundsSaveTimer);
      this.boundsSaveTimer = setTimeout(() => {
        if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
        const isMaximized = this.mainWindow.isMaximized();
        const b = isMaximized ? this.mainWindow.getNormalBounds() : this.mainWindow.getBounds();
        this.configStore.update({
          windowBounds: {
            x: b.x,
            y: b.y,
            width: Math.max(MIN_MAIN_WIDTH, b.width),
            height: Math.max(MIN_MAIN_HEIGHT, b.height),
            isMaximized,
          },
        });
      }, 500);
    };

    win.on('resize', scheduleSaveBounds);
    win.on('move', scheduleSaveBounds);

    win.on('close', (event) => {
      if (!this.isQuitting && this.configStore.get().closeToTray) {
        event.preventDefault();
        win.hide();
      }
    });

    const onNativeThemeUpdated = () => {
      this.applyTitleBarOverlay();
      this.applyThemeToDocView();
      this.emitFloatingState();
      this.emitDesktopPetState();
    };
    nativeTheme.on('updated', onNativeThemeUpdated);

    win.on('closed', () => {
      nativeTheme.off('updated', onNativeThemeUpdated);
      // 必须先置空主窗引用再销毁子视图，避免 destroyDocView -> emitDocState 向已销毁窗口发送 IPC 抛 Object has been destroyed
      this.mainWindow = null;
      this.mainWindowReady = false;
      this.setShortcutRecording(false);
      this.destroyDocView(false);
      this.blog.destroy();
      this.syncFloatingBallVisibility();
    });

    // 主渲染层刷新（如 Shift+F5 / Cmd+R）或重载前，必须主动收起原生 WebContentsView，
    // 防止重载后回到默认「今日专注」页时云文档子视图仍残留在顶层遮挡界面。
    win.webContents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      this.setShortcutRecording(false);
      if (this.docActive) this.deactivateDoc();
      this.blog.destroy();
    });
    win.webContents.on('render-process-gone', () => {
      this.setShortcutRecording(false);
      if (this.docActive) {
        this.deactivateDoc();
      }
      this.blog.destroy();
    });

    if (this.rendererEntry.devUrl) {
      win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
        if (level >= 2) {
          console.error(`[renderer:${level}] ${message} (${sourceId}:${line})`);
        }
      });
      void win.loadURL(this.rendererEntry.devUrl);
    } else {
      void win.loadFile(this.rendererEntry.htmlPath);
    }

    return win;
  },

  showMainWindow(this: WindowHost): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      this.createMainWindow();
      return;
    }
    if (this.mainWindow.isMinimized()) this.mainWindow.restore();
    this.mainWindow.show();
    app.focus({ steal: true });
    this.mainWindow.focus();
  },

  setShortcutRecording(this: WindowHost, recording: boolean): void {
    if (this.recordingShortcut === recording) return;
    const win = this.mainWindow;
    if (recording && (!win || win.isDestroyed() || !win.isFocused())) return;
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.setIgnoreMenuShortcuts(recording);
    this.recordingShortcut = recording;
    if (!this.isQuitting) this.onShortcutRecordingChanged?.(recording);
  },

  toggleMainWindow(this: WindowHost): void {
    // 录制期间忽略尚未派发的按键和仍在检测的多键组合。
    if (this.recordingShortcut || this.isQuitting) return;
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      this.createMainWindow();
      return;
    }
    if (this.mainWindow.isVisible() && this.mainWindow.isFocused()) {
      this.mainWindow.hide();
    } else {
      this.showMainWindow();
    }
  },

  showApproveChallengeWindow(this: WindowHost, event: ApproveChallengeEvent): void {
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const rect = centerOnDisplay(cursorDisplay, 400, 460);

    if (!this.approveWindow || this.approveWindow.isDestroyed()) {
      const isMac = process.platform === 'darwin';
      this.approveWindow = new BrowserWindow({
        ...rect,
        resizable: false,
        alwaysOnTop: true,
        frame: false,
        show: false,
        title: 'Orbit · 授权登录确认',
        icon: this.rendererEntry.iconPath,
        vibrancy: isMac ? 'popover' : undefined,
        backgroundColor: isMac ? '#00000000' : '#ffffff',
        webPreferences: {
          preload: this.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      const target = this.rendererEntry.devUrl
        ? `${this.rendererEntry.devUrl}#approve/${encodeURIComponent(event.challengeId)}`
        : `${path.basename(this.rendererEntry.htmlPath)}`;
      if (this.rendererEntry.devUrl) {
        void this.approveWindow.loadURL(target);
      } else {
        void this.approveWindow.loadFile(this.rendererEntry.htmlPath, {
          hash: `approve/${encodeURIComponent(event.challengeId)}`,
        });
      }
      this.approveWindow.once('ready-to-show', () => {
        this.approveWindow?.show();
        this.approveWindow?.focus();
      });
      this.approveWindow.on('closed', () => {
        this.approveWindow = null;
      });
      return;
    }

    this.approveWindow.setBounds(rect);
    safeSendToWindow(this.approveWindow, 'orbit:approve:challenge', event);
    this.approveWindow.show();
    this.approveWindow.focus();
  },

  closeApproveWindow(this: WindowHost): void {
    if (this.approveWindow && !this.approveWindow.isDestroyed()) {
      this.approveWindow.close();
      this.approveWindow = null;
    }
  },
};

export type MainWindowRepo = typeof mainWindowRepo;
