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

export const floatingWindowRepo = {
  ensureFloatingBallWindow(this: WindowHost): void {
    if (this.floatingWindow && !this.floatingWindow.isDestroyed()) {
      this.floatingWindow.showInactive();
      this.emitFloatingState();
      this.syncFloatingCursorGaze();
      return;
    }
    // 全程使用固定 264×264 DIP 透明画布，消除展开/收起改窗尺寸导致的 Windows DirectComposition 频闪
    const CANVAS = FLOATING_BALL_CANVAS_SIZE;
    const primary = screen.getPrimaryDisplay().workArea;
    const cfg = this.configStore.get();
    const { position: { x, y }, dockEdge } = resolveSavedFloatingBallState(
      cfg.floatingBallPosition,
      screen.getAllDisplays(),
      primary,
      cfg.floatingBallDockEdge,
      cfg.floatingBallAutoHide ?? true,
    );

    this.floatingDockEdge = dockEdge;
    this.floatingTucked = false;
    if (cfg.floatingBallDockEdge && !dockEdge) {
      this.configStore.update({ floatingBallDockEdge: null });
    }
    this.floatingExpanded = false;
    this.floatingIgnoreMouse = true;
    const win = new BrowserWindow({
      x,
      y,
      width: CANVAS.width,
      height: CANVAS.height,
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
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    if (typeof win.setIgnoreMouseEvents === 'function') {
      win.setIgnoreMouseEvents(true, { forward: true });
    }

    if (process.platform === 'win32') {
      const initialTarget: FloatingRect = {
        x,
        y,
        width: CANVAS.width,
        height: CANVAS.height,
      };
      if (hasFloatingBoundsDrift(win.getBounds(), initialTarget)) {
        win.setBounds(initialTarget, false);
      }
    }

    win.setAlwaysOnTop(true, 'floating');
    if (process.platform === 'darwin') {
      // 禁止传 visibleOnFullScreen: true：Electron 会将整个进程切为 UIElement/Accessory 模式，
      // 导致 macOS Dock 图标消失、Cmd+Tab 不可见且聚焦窗口时左上角菜单栏不显示 Orbit。
      win.setVisibleOnAllWorkspaces(true, { skipTransformProcessType: true });
    }

    this.floatingWindow = win;
    if (this.rendererEntry.devUrl) {
      void win.loadURL(`${this.rendererEntry.devUrl}#floating-ball`);
    } else {
      void win.loadFile(this.rendererEntry.htmlPath, { hash: 'floating-ball' });
    }

    win.once('ready-to-show', () => {
      if (this.shouldShowFloatingBall()) {
        win.showInactive();
      }
      this.emitFloatingState();
      this.syncFloatingCursorGaze();
    });
    win.on('focus', () => {
      if (typeof win.setSkipTaskbar === 'function') {
        win.setSkipTaskbar(true);
      }
    });
    win.on('blur', () => {
      if (!this.floatingExpanded || this.floatingDragOffset) return;
      if (Date.now() - this.floatingExpandedAt < 120) return;
      this.setFloatingBallExpanded(false);
    });
    win.on('closed', () => {
      if (this.floatingWindow !== win) return;
      this.stopFloatingBoundsAnimation();
      this.stopFloatingCursorGaze();
      this.floatingWindow = null;
      this.floatingDockEdge = null;
      this.floatingTucked = false;
      this.floatingExpanded = false;
      this.floatingExpandedAt = 0;
      this.floatingPreExpandOrigin = null;
      this.floatingIgnoreMouse = false;
      this.floatingDragOffset = null;
    });
  },

  destroyFloatingBallWindow(this: WindowHost): void {
    this.stopFloatingBoundsAnimation();
    this.stopFloatingCursorGaze();
    this.floatingDockEdge = null;
    this.floatingTucked = false;
    this.floatingDragOffset = null;
    this.floatingPreExpandOrigin = null;
    this.floatingIgnoreMouse = false;
    if (this.floatingWindow && !this.floatingWindow.isDestroyed()) {
      this.floatingWindow.destroy();
      this.floatingWindow = null;
      this.floatingExpanded = false;
    }
  },

  getFloatingDisplayWorkArea(this: WindowHost, rect: FloatingRect): FloatingRect {
    return resolveFloatingDisplayWorkArea(
      rect,
      screen.getAllDisplays(),
      screen.getPrimaryDisplay().workArea,
    );
  },

  applyFloatingBounds(this: WindowHost, win: BrowserWindow, target: FloatingRect): void {
    win.setBounds(target, false);
    if (process.platform === 'win32' && hasFloatingBoundsDrift(win.getBounds(), target)) {
      win.setBounds(target, false);
    }
  },

  stopFloatingBoundsAnimation(this: WindowHost): void {
    if (this.floatingBoundsAnimTimer) {
      clearInterval(this.floatingBoundsAnimTimer);
      this.floatingBoundsAnimTimer = null;
    }
    this.floatingBoundsAnimTarget = null;
  },

  flushFloatingBoundsAnimation(this: WindowHost): void {
    const target = this.floatingBoundsAnimTarget;
    this.stopFloatingBoundsAnimation();
    const win = this.floatingWindow;
    if (target && win && !win.isDestroyed()) {
      this.applyFloatingBounds(win, target);
    }
  },

  animateFloatingBounds(
    this: WindowHost,
    win: BrowserWindow,
    from: FloatingRect,
    target: FloatingRect,
    immediate = false,
  ): void {
    this.stopFloatingBoundsAnimation();
    const posChanged = from.x !== target.x || from.y !== target.y;
    const sizeDrifted =
      Math.abs(from.width - target.width) > 2 || Math.abs(from.height - target.height) > 2;
    if (!posChanged) {
      if (sizeDrifted) {
        this.applyFloatingBounds(win, target);
      }
      return;
    }
    if (immediate) {
      this.applyFloatingBounds(win, target);
      return;
    }

    const startOrigin: FloatingPoint = { x: from.x, y: from.y };
    const startMs = Date.now();
    let lastX = from.x;
    let lastY = from.y;
    this.floatingBoundsAnimTarget = { ...target };

    const step = () => {
      if (this.floatingWindow !== win || win.isDestroyed()) {
        this.stopFloatingBoundsAnimation();
        return;
      }
      const elapsed = Math.max(0, Date.now() - startMs);
      const rawT = Math.min(1, elapsed / FLOATING_BALL_EXPAND_ANIMATION_MS);
      const eased = evaluateFloatingExpandEase(rawT);
      const next = interpolateFloatingBounds(startOrigin, target, eased);
      if (rawT >= 1) {
        this.stopFloatingBoundsAnimation();
        if (lastX !== target.x || lastY !== target.y || sizeDrifted) {
          this.applyFloatingBounds(win, target);
        }
        return;
      }
      if (next.x !== lastX || next.y !== lastY) {
        lastX = next.x;
        lastY = next.y;
        this.applyFloatingBounds(win, next);
      }
    };

    this.floatingBoundsAnimTimer = setInterval(step, FLOATING_BALL_ANIMATION_TICK_MS);
  },

  setFloatingBallExpanded(this: WindowHost, expanded: boolean, options?: { immediate?: boolean }): void {
    const win = this.floatingWindow;
    if (!win || win.isDestroyed()) return;
    if (this.floatingExpanded === expanded) return;
    this.floatingDragOffset = null;
    const prev = win.getBounds();
    const prevSize = getFloatingBallTargetSize(this.floatingExpanded);
    const pendingCollapseTarget = !this.floatingExpanded ? this.floatingBoundsAnimTarget : null;
    this.stopFloatingBoundsAnimation();
    const anchorOrigin: FloatingPoint = expanded
      ? (pendingCollapseTarget ?? prev)
      : (this.floatingPreExpandOrigin ?? prev);
    const display = this.getFloatingDisplayWorkArea({
      x: anchorOrigin.x,
      y: anchorOrigin.y,
      width: prevSize.width,
      height: prevSize.height,
    });
    const nextBounds = computeFloatingExpandedBounds(anchorOrigin, expanded, display);
    if (expanded) {
      this.floatingPreExpandOrigin =
        nextBounds.x !== anchorOrigin.x || nextBounds.y !== anchorOrigin.y
          ? { x: anchorOrigin.x, y: anchorOrigin.y }
          : null;
    } else {
      this.floatingPreExpandOrigin = null;
    }
    this.floatingExpanded = expanded;
    if (expanded) {
      // 展开态临时允许聚焦，便于监听点击大圆外任意桌面/应用区域触发 blur 自动收起，同时支持 Esc 收起；
      // Windows 下 Electron 的 setFocusable(true) 内部会调用 SetSkipTaskbar(false)，需紧随重设 skipTaskbar 避免任务栏冒出标签页
      this.floatingExpandedAt = Date.now();
      if (typeof win.setFocusable === 'function') {
        win.setFocusable(true);
      }
      if (typeof win.setSkipTaskbar === 'function') {
        win.setSkipTaskbar(true);
      }
      if (typeof win.focus === 'function') {
        win.focus();
      }
    } else {
      this.floatingExpandedAt = 0;
      if (typeof win.blur === 'function') {
        win.blur();
      }
      if (typeof win.setFocusable === 'function') {
        win.setFocusable(false);
      }
      if (typeof win.setSkipTaskbar === 'function') {
        win.setSkipTaskbar(true);
      }
    }
    this.emitFloatingState();
    this.animateFloatingBounds(win, prev, nextBounds, options?.immediate);
    this.syncFloatingCursorGaze();
  },

  startFloatingBallDrag(this: WindowHost, point?: FloatingPoint): void {
    const win = this.floatingWindow;
    if (!win || win.isDestroyed()) return;
    const pointer = point ?? screen.getCursorScreenPoint();
    this.floatingDragOffset = computeFloatingDragOffset(pointer, win.getBounds());
  },

  dragFloatingBall(this: WindowHost, point?: FloatingPoint): void {
    const win = this.floatingWindow;
    if (!win || win.isDestroyed()) return;
    const pointer = point ?? screen.getCursorScreenPoint();
    this.stopFloatingBoundsAnimation();
    this.floatingDragOffset ??= computeFloatingDragOffset(pointer, win.getBounds());
    const next = computeFloatingDragBounds(pointer, this.floatingDragOffset, this.floatingExpanded);
    if (this.floatingPreExpandOrigin) {
      const { x, y } = win.getBounds();
      if (next.x === x && next.y === y) return;
      this.floatingPreExpandOrigin = null;
    }
    this.applyFloatingBounds(win, next);
  },

  endFloatingBallDrag(this: WindowHost, commit = true, point?: FloatingPoint, visualOffset?: FloatingPoint): void {
    const win = this.floatingWindow;
    const activeOffset = this.floatingDragOffset;
    this.floatingDragOffset = null;
    if (!commit || !win || win.isDestroyed()) return;
    this.stopFloatingBoundsAnimation();
    const origin =
      activeOffset && point
        ? computeFloatingDragBounds(point, activeOffset, this.floatingExpanded)
        : undefined;
    this.snapFloatingBallToEdge(origin, visualOffset);
  },

  moveFloatingBall(this: WindowHost, x: number, y: number): void {
    const win = this.floatingWindow;
    if (!win || win.isDestroyed()) return;
    this.stopFloatingBoundsAnimation();
    this.floatingPreExpandOrigin = null;
    const { width, height } = getFloatingBallTargetSize(this.floatingExpanded);
    this.applyFloatingBounds(win, { x: Math.round(x), y: Math.round(y), width, height });
  },

  saveFloatingPosition(this: WindowHost, { x, y }: FloatingPoint, dockEdge: FloatingBallDockEdge | null): void {
    const writeEdge = dockEdge !== null || this.floatingDockEdge !== null;
    this.floatingDockEdge = dockEdge;
    if (!dockEdge) this.setFloatingTucked(false);
    this.configStore.update({
      floatingBallPosition: { x, y },
      ...(writeEdge ? { floatingBallDockEdge: dockEdge } : {}),
    });
  },

  snapFloatingBallToEdge(this: WindowHost, originOverride?: FloatingPoint, visualOffset?: FloatingPoint): void {
    const win = this.floatingWindow;
    if (!win || win.isDestroyed()) return;
    const cur = win.getBounds();
    const base = originOverride ?? cur;
    const origin = {
      x: base.x + (visualOffset?.x ?? 0),
      y: base.y + (visualOffset?.y ?? 0),
    };
    const display = this.getFloatingDisplayWorkArea({ ...origin, ...FLOATING_BALL_CANVAS_SIZE });
    const dockEdge = !this.floatingExpanded && (this.configStore.get().floatingBallAutoHide ?? true)
      ? detectFloatingDockEdge(origin, display, undefined, this.floatingDockEdge)
      : null;
    const clamped = dockEdge
      ? computeFloatingDockedBounds(origin, dockEdge, display)
      : clampFloatingBoundsToWorkArea(origin, this.floatingExpanded, display);
    // 拖拽达到阈值后可能在首帧移动前被打断，此时仍保留原贴边位置（若贴边展开动画仍在进行亦不覆盖）。
    if (
      this.floatingPreExpandOrigin &&
      originOverride === undefined &&
      (this.floatingBoundsAnimTimer !== null || (clamped.x === cur.x && clamped.y === cur.y))
    ) {
      return;
    }
    this.stopFloatingBoundsAnimation();
    this.floatingPreExpandOrigin = null;
    if (
      originOverride !== undefined ||
      clamped.x !== cur.x ||
      clamped.y !== cur.y ||
      Math.abs(cur.width - clamped.width) > 2 ||
      Math.abs(cur.height - clamped.height) > 2
    ) {
      this.applyFloatingBounds(win, clamped);
    }
    const notify = dockEdge !== null || this.floatingDockEdge !== null;
    this.saveFloatingPosition(clamped, dockEdge);
    if (notify) this.emitFloatingState();
  },
};

export type FloatingWindowRepo = typeof floatingWindowRepo;
