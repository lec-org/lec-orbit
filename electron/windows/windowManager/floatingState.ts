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

export const floatingStateRepo = {
  getFloatingState(this: WindowHost): FloatingBallState {
    const cfg = this.configStore.get();
    const extraSec =
      this.floatingSummary.checkedIn && this.floatingSummarySyncedAt > 0
        ? Math.max(0, Math.floor((Date.now() - this.floatingSummarySyncedAt) / 1000))
        : 0;
    const todaySeconds =
      this.floatingSummary.todaySeconds !== undefined
        ? this.floatingSummary.todaySeconds + extraSec
        : undefined;
    const weekSeconds =
      this.floatingSummary.weekSeconds !== undefined
        ? this.floatingSummary.weekSeconds + extraSec
        : undefined;
    return {
      ...this.floatingSummary,
      elapsedSeconds: this.floatingSummary.elapsedSeconds + extraSec,
      todaySeconds,
      weekSeconds,
      expanded: this.floatingExpanded,
      autoHide: cfg.floatingBallAutoHide ?? true,
      dockEdge: this.floatingDockEdge,
      theme: this.currentTheme,
      visual: cfg.floatingBallVisual ?? 'companion',
      ballTheme: cfg.floatingBallTheme ?? 'auto',
      health: this.healthTimer.getSnapshot(),
    };
  },

  emitFloatingState(this: WindowHost): void {
    const state = this.getFloatingState();
    safeSendToWindow(this.floatingWindow, 'orbit:floating:stateChanged', state);
    this.onFloatingState?.(state);
  },

  handleHealthReminderDue(this: WindowHost, event: HealthReminderDueEvent): void {
    const floatingVisible = Boolean(
      this.floatingWindow &&
        !this.floatingWindow.isDestroyed() &&
        typeof this.floatingWindow.isVisible === 'function' &&
        this.floatingWindow.isVisible(),
    );
    if (floatingVisible) return;
    safeSendToWindow(this.mainWindow, 'orbit:system:healthReminderDue', event);
  },

  syncFloatingConfig(this: WindowHost): void {
    const cfg = this.configStore.get();
    const win = this.floatingWindow;
    if (!(cfg.floatingBallAutoHide ?? true)) {
      this.floatingDockEdge = null;
      this.setFloatingTucked(false);
      if (cfg.floatingBallDockEdge) this.configStore.update({ floatingBallDockEdge: null });
    } else if (win && !win.isDestroyed() && !this.floatingExpanded && !this.floatingDockEdge && !this.floatingDragOffset) {
      const origin = win.getBounds();
      const area = this.getFloatingDisplayWorkArea({ ...origin, ...FLOATING_BALL_CANVAS_SIZE });
      const edge = detectFloatingDockEdge(origin, area);
      if (edge) {
        this.stopFloatingBoundsAnimation();
        const target = computeFloatingDockedBounds(origin, edge, area);
        this.applyFloatingBounds(win, target);
        this.saveFloatingPosition(target, edge);
      }
    }
    this.healthTimer.updateConfig({
      hydrationReminderEnabled: cfg.hydrationReminderEnabled,
      hydrationReminderMinutes: cfg.hydrationReminderMinutes,
      hydrationDailyGoalMl: cfg.hydrationDailyGoalMl,
      hydrationCupMl: cfg.hydrationCupMl,
      sedentaryReminderEnabled: cfg.sedentaryReminderEnabled,
      sedentaryReminderMinutes: cfg.sedentaryReminderMinutes,
    });
    this.emitFloatingState();
    this.syncFloatingCursorGaze();
  },

  completeFloatingHealthAction(this: WindowHost, kind: FloatingHealthKind): void {
    this.healthTimer.completeAction(kind);
  },

  dismissFloatingAlert(this: WindowHost, kind: FloatingAlertKind): void {
    this.healthTimer.dismissAlert(kind);
  },

  resetFloatingPunchSummary(this: WindowHost, authenticated: boolean, clearHealthProgress: boolean): TrayPunchSummary {
    this.floatingSummary = { ...EMPTY_FLOATING_PUNCH_SUMMARY, authenticated };
    this.floatingSummarySyncedAt = 0;
    if (clearHealthProgress) {
      this.healthTimer.resetPunchSession();
    } else {
      this.emitFloatingState();
    }
    return this.floatingSummary;
  },

  updateFloatingPunchSummary(this: WindowHost, summary: TrayPunchSummary): void {
    this.floatingSummary = { ...this.floatingSummary, ...summary };
    this.floatingSummarySyncedAt = summary.checkedIn ? Date.now() : 0;
    this.healthTimer.updatePunchStatus(summary.checkedIn, summary.elapsedSeconds);
    this.emitFloatingState();
    this.syncFloatingCursorGaze();
  },

  setFloatingIgnoreMouseEvents(this: WindowHost, ignore: boolean): void {
    const win = this.floatingWindow;
    if (!win || win.isDestroyed()) return;
    if (this.floatingIgnoreMouse === ignore) return;
    this.floatingIgnoreMouse = ignore;
    if (typeof win.setIgnoreMouseEvents === 'function') {
      win.setIgnoreMouseEvents(ignore, { forward: true });
    }
    this.syncFloatingCursorGaze();
  },

  setFloatingTucked(this: WindowHost, tucked: boolean): void {
    if (this.floatingTucked === tucked) return;
    this.floatingTucked = tucked;
    this.syncFloatingCursorGaze();
  },

  stopFloatingCursorGaze(this: WindowHost): void {
    if (this.cursorGazeTimer) {
      clearInterval(this.cursorGazeTimer);
      this.cursorGazeTimer = null;
    }
    this.lastGazeDelta = null;
  },

  syncFloatingCursorGaze(this: WindowHost): void {
    const win = this.floatingWindow;
    const cfg = this.configStore.get();
    const winVisible = Boolean(
      win &&
        !win.isDestroyed() &&
        typeof win.isVisible === 'function' &&
        win.isVisible(),
    );
    const shouldPoll =
      !this.isQuitting &&
      winVisible &&
      !this.floatingExpanded &&
      !this.floatingTucked &&
      this.floatingIgnoreMouse &&
      (cfg.floatingBallVisual ?? 'companion') === 'companion' &&
      !this.healthTimer.hasActiveAlert();

    if (!shouldPoll) {
      this.stopFloatingCursorGaze();
      return;
    }
    if (this.cursorGazeTimer) return;

    this.cursorGazeTimer = setInterval(() => {
      const targetWin = this.floatingWindow;
      if (!targetWin || targetWin.isDestroyed()) {
        this.stopFloatingCursorGaze();
        return;
      }
      if (typeof screen.getCursorScreenPoint !== 'function') return;
      const cursor = screen.getCursorScreenPoint();
      const bounds = targetWin.getBounds();
      const dx = Math.round(cursor.x - (bounds.x + bounds.width / 2));
      const dy = Math.round(cursor.y - (bounds.y + bounds.height / 2));
      const prev = this.lastGazeDelta;
      if (prev && Math.abs(dx - prev.dx) < 1 && Math.abs(dy - prev.dy) < 1) {
        return;
      }
      this.lastGazeDelta = { dx, dy };
      safeSendToWindow(targetWin, 'orbit:floating:cursorGaze', { dx, dy });
    }, 33);
  },

  setOfficialBallActive(this: WindowHost, active: boolean): void {
    if (this.officialBallActive === active) return;
    this.officialBallActive = active;
    if (!this.isQuitting) this.syncFloatingBallVisibility();
  },

  shouldShowFloatingBall(this: WindowHost): boolean {
    if (this.officialBallActive || this.isQuitting || !this.configStore.get().floatingBallEnabled) return false;
    const main = this.mainWindow;
    if (main && !main.isDestroyed()) {
      // 主窗尚未首次就绪前暂不闪现悬浮球
      if (!this.mainWindowReady) return false;
      // 仅在主窗最小化或隐藏到托盘时显示悬浮球，主窗可见时（即使失焦）自动收起
      const mainVisibleOnDesktop = main.isVisible() && !main.isMinimized();
      return !mainVisibleOnDesktop;
    }
    return true;
  },

  syncFloatingBallVisibility(this: WindowHost): void {
    if (!this.configStore.get().floatingBallEnabled) {
      this.destroyFloatingBallWindow();
      return;
    }
    if (this.shouldShowFloatingBall()) {
      this.ensureFloatingBallWindow();
    } else if (this.floatingWindow && !this.floatingWindow.isDestroyed()) {
      this.floatingDragOffset = null;
      if (this.floatingExpanded) {
        this.setFloatingBallExpanded(false, { immediate: true });
      } else {
        this.flushFloatingBoundsAnimation();
      }
      this.floatingWindow.hide();
      this.stopFloatingCursorGaze();
    }
  },

  syncFloatingBallEnabled(this: WindowHost, enabled: boolean): void {
    if (enabled) {
      this.syncFloatingBallVisibility();
    } else {
      this.destroyFloatingBallWindow();
    }
  },
};

export type FloatingStateRepo = typeof floatingStateRepo;
