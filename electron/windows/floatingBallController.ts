import { BrowserWindow, screen } from 'electron';
import type {
  FloatingAlertKind, FloatingBallDockEdge, FloatingBallState, FloatingHealthKind,
  HealthReminderDueEvent, ThemePreference, TrayPunchSummary,
} from '../../src/shared/ipc';
import type { RunningMiniAppState } from '../../src/shared/miniapp';
import { DEFAULT_WEEK_TARGET_SECONDS } from '../../src/shared/punch';
import { HealthReminderTimer } from '../reminders/healthReminderTimer';
import type { ConfigStore } from '../storage/configStore';
import { safeSendToWindow } from './safeSend';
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
} from './floatingBallGeometry';

/** 浮窗尚未收到当前登录账号的考勤快照时使用的状态。 */
const EMPTY_FLOATING_PUNCH_SUMMARY: Readonly<TrayPunchSummary> = {
  checkedIn: false,
  elapsedSeconds: 0,
  todaySeconds: 0,
  weekTargetSeconds: DEFAULT_WEEK_TARGET_SECONDS,
  networkAllowed: true,
  authenticated: false,
  statusLabel: '未打卡',
};

export class FloatingBallController {
  private isQuitting = false;
  private floatingWindow: BrowserWindow | null = null;
  private floatingExpanded = false;
  private floatingDockEdge: FloatingBallDockEdge | null = null;
  private floatingTucked = false;
  private floatingExpandedAt = 0;
  private floatingPreExpandOrigin: FloatingPoint | null = null;
  private floatingBoundsAnimTimer: NodeJS.Timeout | null = null;
  private floatingBoundsAnimTarget: FloatingRect | null = null;
  private floatingIgnoreMouse = false;
  private floatingDragOffset: FloatingDragOffset | null = null;
  private cursorGazeTimer: NodeJS.Timeout | null = null;
  private lastGazeDelta: { dx: number; dy: number } | null = null;
  private readonly healthTimer: HealthReminderTimer;
  private floatingSummarySyncedAt = 0;
  private floatingSummary: TrayPunchSummary = { ...EMPTY_FLOATING_PUNCH_SUMMARY };

  constructor(
    private readonly configStore: ConfigStore,
    private readonly preloadPath: string,
    private readonly rendererEntry: { devUrl?: string; htmlPath: string },
    private readonly getMainWindow: () => BrowserWindow | null,
    private readonly isMainWindowReady: () => boolean,
    private readonly getTheme: () => ThemePreference,
    healthStorageDir?: string,
    private readonly onFloatingState?: (state: FloatingBallState) => void,
  ) {
    const cfg = typeof this.configStore?.get === 'function' ? this.configStore.get() : undefined;
    this.healthTimer = new HealthReminderTimer(
      {
        hydrationReminderEnabled: cfg?.hydrationReminderEnabled,
        hydrationReminderMinutes: cfg?.hydrationReminderMinutes,
        hydrationDailyGoalMl: cfg?.hydrationDailyGoalMl,
        hydrationCupMl: cfg?.hydrationCupMl,
        sedentaryReminderEnabled: cfg?.sedentaryReminderEnabled,
        sedentaryReminderMinutes: cfg?.sedentaryReminderMinutes,
      },
      {
        storageDir: healthStorageDir,
        onChange: () => {
          this.emitFloatingState();
          this.syncFloatingCursorGaze();
        },
        onReminderDue: (event) => this.handleHealthReminderDue(event),
      },
    );
  }

  markQuitting(): void {
    this.isQuitting = true;
    this.stopFloatingBoundsAnimation();
    this.stopFloatingCursorGaze();
    this.healthTimer.stop();
  }

  /** 启动主进程健康提醒纯计时器（应用就绪后调用）。 */
  startHealthReminderTimer(): void {
    this.healthTimer.start();
  }

  /** 停止主进程健康提醒纯计时器。 */
  stopHealthReminderTimer(): void {
    this.healthTimer.stop();
  }

  setExternalReminders(ids: readonly string[]): void {
    this.healthTimer.setExternalReminders(ids);
  }

  getFloatingState(): FloatingBallState {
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
      theme: this.getTheme(),
      visual: cfg.floatingBallVisual ?? 'companion',
      ballTheme: cfg.floatingBallTheme ?? 'auto',
      health: this.healthTimer.getSnapshot(),
    };
  }

  emitFloatingState(): void {
    const state = this.getFloatingState();
    safeSendToWindow(this.floatingWindow, 'orbit:floating:stateChanged', state);
    this.onFloatingState?.(state);
  }

  /** 当浮窗隐藏且主窗可见时，将到期的喝水/久坐提醒转发给主窗轻 Toast。 */
  private handleHealthReminderDue(event: HealthReminderDueEvent): void {
    const floatingVisible = Boolean(
      this.floatingWindow &&
        !this.floatingWindow.isDestroyed() &&
        typeof this.floatingWindow.isVisible === 'function' &&
        this.floatingWindow.isVisible(),
    );
    if (floatingVisible) return;
    safeSendToWindow(this.getMainWindow(), 'orbit:system:healthReminderDue', event);
  }

  /** 同步设置页修改后的浮窗样式、配色与健康提醒配置。 */
  syncFloatingConfig(): void {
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
  }

  /** 记录浮窗喝一口或起身了操作，重置对应纯计时器并累加当日统计。 */
  completeFloatingHealthAction(kind: FloatingHealthKind): void {
    this.healthTimer.completeAction(kind);
  }

  /** 关闭浮窗 106px 提醒接管层（喝水/久坐不重置计时，即将超时本会话静默）。 */
  dismissFloatingAlert(kind: FloatingAlertKind): void {
    this.healthTimer.dismissAlert(kind);
  }

  /** 切换登录身份时移除旧会话数据，并暂停健康计时。 */
  resetFloatingPunchSummary(authenticated: boolean, clearHealthProgress: boolean): TrayPunchSummary {
    this.floatingSummary = { ...EMPTY_FLOATING_PUNCH_SUMMARY, authenticated };
    this.floatingSummarySyncedAt = 0;
    if (clearHealthProgress) {
      this.healthTimer.resetPunchSession();
    } else {
      this.emitFloatingState();
    }
    return this.floatingSummary;
  }

  /** 同步当前账号的考勤快照与健康计时。 */
  updateFloatingPunchSummary(summary: TrayPunchSummary): void {
    this.floatingSummary = { ...this.floatingSummary, ...summary };
    this.floatingSummarySyncedAt = summary.checkedIn ? Date.now() : 0;
    this.healthTimer.updatePunchStatus(summary.checkedIn, summary.elapsedSeconds);
    this.emitFloatingState();
    this.syncFloatingCursorGaze();
  }

  /** 切换浮窗透明外圈的点击穿透状态（带去重防频繁调用系统 API）。 */
  setFloatingIgnoreMouseEvents(ignore: boolean): void {
    const win = this.floatingWindow;
    if (!win || win.isDestroyed()) return;
    if (this.floatingIgnoreMouse === ignore) return;
    this.floatingIgnoreMouse = ignore;
    if (typeof win.setIgnoreMouseEvents === 'function') {
      win.setIgnoreMouseEvents(ignore, { forward: true });
    }
    this.syncFloatingCursorGaze();
  }

  /** 记录渲染层耳标缩进态，缩进期间暂停 30Hz 光标眼神轮询（不切换 focusable，避免 Windows 任务栏闪烁或抢焦点）。 */
  setFloatingTucked(tucked: boolean): void {
    if (this.floatingTucked === tucked) return;
    this.floatingTucked = tucked;
    this.syncFloatingCursorGaze();
  }

  /** 停止主进程全局光标眼神采样定时器。 */
  private stopFloatingCursorGaze(): void {
    if (this.cursorGazeTimer) {
      clearInterval(this.cursorGazeTimer);
      this.cursorGazeTimer = null;
    }
    this.lastGazeDelta = null;
  }

  /** 仅在浮窗可见且处于精灵常态时，以 30Hz 采样全局光标并按变化推送相对球心偏移。 */
  private syncFloatingCursorGaze(): void {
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
  }

  private officialBallActive = false;

  syncOfficialBall(apps: readonly Pick<RunningMiniAppState, 'appId' | 'mode' | 'loading' | 'error'>[]): void {
    const ball = apps.find(item => item.appId === 'orbit-floating-ball' && item.mode === 'overlay');
    // 首次启动成功后才接管；重载时沿用现状，失败或关闭时才交回。
    if (ball?.loading && !ball.error) return;
    const active = !!ball && !ball.error;
    if (this.officialBallActive === active) return;
    this.officialBallActive = active;
    if (!this.isQuitting) this.syncFloatingBallVisibility();
  }

  private shouldShowFloatingBall(): boolean {
    if (this.officialBallActive || this.isQuitting || !this.configStore.get().floatingBallEnabled) return false;
    const main = this.getMainWindow();
    if (main && !main.isDestroyed()) {
      // 主窗尚未首次就绪前暂不闪现悬浮球
      if (!this.isMainWindowReady()) return false;
      // 仅在主窗最小化或隐藏到托盘时显示悬浮球，主窗可见时（即使失焦）自动收起
      const mainVisibleOnDesktop = main.isVisible() && !main.isMinimized();
      return !mainVisibleOnDesktop;
    }
    return true;
  }

  syncFloatingBallVisibility(): void {
    if (this.officialBallActive || !this.configStore.get().floatingBallEnabled) {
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
  }

  syncFloatingBallEnabled(enabled: boolean): void {
    if (enabled) {
      this.syncFloatingBallVisibility();
    } else {
      this.destroyFloatingBallWindow();
    }
  }

  ensureFloatingBallWindow(): void {
    if (this.officialBallActive || this.isQuitting) return;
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
    const load = this.rendererEntry.devUrl
      ? win.loadURL(`${this.rendererEntry.devUrl}#floating-ball`)
      : win.loadFile(this.rendererEntry.htmlPath, { hash: 'floating-ball' });
    void load.catch(error => {
      if (this.floatingWindow !== win || win.isDestroyed()) return;
      console.error('内置悬浮球加载失败', error);
      this.destroyFloatingBallWindow();
    });

    win.once('ready-to-show', () => {
      if (this.floatingWindow !== win || win.isDestroyed()) return;
      if (this.shouldShowFloatingBall()) {
        win.showInactive();
      }
      this.emitFloatingState();
      this.syncFloatingCursorGaze();
    });
    win.on('focus', () => {
      if (this.floatingWindow !== win || win.isDestroyed()) return;
      if (typeof win.setSkipTaskbar === 'function') {
        win.setSkipTaskbar(true);
      }
    });
    win.on('blur', () => {
      if (this.floatingWindow !== win || win.isDestroyed()) return;
      if (!this.floatingExpanded || this.floatingDragOffset) return;
      if (Date.now() - this.floatingExpandedAt < 120) return;
      this.setFloatingBallExpanded(false);
    });
    win.once('closed', () => {
      if (this.floatingWindow === win) this.releaseWindow();
    });
  }

  private releaseWindow(): void {
    this.floatingWindow = null;
    this.stopFloatingBoundsAnimation();
    this.stopFloatingCursorGaze();
    this.floatingDockEdge = null;
    this.floatingTucked = false;
    this.floatingExpanded = false;
    this.floatingExpandedAt = 0;
    this.floatingDragOffset = null;
    this.floatingPreExpandOrigin = null;
    this.floatingIgnoreMouse = false;
  }

  destroyFloatingBallWindow(): void {
    const win = this.floatingWindow;
    this.releaseWindow();
    if (win && !win.isDestroyed()) win.destroy();
  }

  /** 纯 DIP 坐标解析悬浮球所属显示器的 workArea，绕过 Windows 混 DPI 下 screen.getDisplayMatching 误匹配主屏。 */
  private getFloatingDisplayWorkArea(rect: FloatingRect): FloatingRect {
    return resolveFloatingDisplayWorkArea(
      rect,
      screen.getAllDisplays(),
      screen.getPrimaryDisplay().workArea,
    );
  }

  /** 应用悬浮球目标矩形；Windows 跨 DPI 显示器触发 WM_DPICHANGED 导致落点/尺寸漂移时补设一次。 */
  private applyFloatingBounds(win: BrowserWindow, target: FloatingRect): void {
    win.setBounds(target, false);
    if (process.platform === 'win32' && hasFloatingBoundsDrift(win.getBounds(), target)) {
      win.setBounds(target, false);
    }
  }

  /** 停止正在进行的悬浮球贴边展开/收起位置缓动定时器。 */
  private stopFloatingBoundsAnimation(): void {
    if (this.floatingBoundsAnimTimer) {
      clearInterval(this.floatingBoundsAnimTimer);
      this.floatingBoundsAnimTimer = null;
    }
    this.floatingBoundsAnimTarget = null;
  }

  /** 若存在未完成的贴边缓动，立即落位到最终目标坐标并停止定时器（用于隐藏浮窗等场景）。 */
  private flushFloatingBoundsAnimation(): void {
    const target = this.floatingBoundsAnimTarget;
    this.stopFloatingBoundsAnimation();
    const win = this.floatingWindow;
    if (target && win && !win.isDestroyed()) {
      this.applyFloatingBounds(win, target);
    }
  }

  /**
   * 沿与 CSS `var(--ease)` 相同的 320ms 缓动曲线平移浮窗位置（宽高恒定 264×264，零 resize 频闪）：
   * - `immediate = true` 或坐标未变化时直接落位；
   * - 按整数 DIP 去重调用 `applyFloatingBounds`，并支持随时被反向切态或拖拽平滑打断。
   */
  private animateFloatingBounds(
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
  }

  /** 切换悬浮球展开/收起态；贴边发生防裁切内移或回原位时以 320ms 缓动平移，隐藏浮窗时可传 immediate 立即落位。 */
  setFloatingBallExpanded(expanded: boolean, options?: { immediate?: boolean }): void {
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
  }

  /** 按下时记录指针偏移，以便真正拖动时保留起始位移和原贴边位置。 */
  startFloatingBallDrag(point?: FloatingPoint): void {
    const win = this.floatingWindow;
    if (!win || win.isDestroyed()) return;
    const pointer = point ?? screen.getCursorScreenPoint();
    this.floatingDragOffset = computeFloatingDragOffset(pointer, win.getBounds());
  }

  /** 拖拽过程中按事件 DIP 坐标与常量目标尺寸更新窗口，兼顾鼠标/触屏/触控笔并杜绝 Windows DPI 逐帧膨胀。 */
  dragFloatingBall(point?: FloatingPoint): void {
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
  }

  /** 结束拖拽：正常松手按松开事件坐标一次性裁剪持久化，避免延迟 IPC 读到松手后移走的光标；未传坐标时保留当前窗口位置。 */
  endFloatingBallDrag(commit = true, point?: FloatingPoint, visualOffset?: FloatingPoint): void {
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
  }

  moveFloatingBall(x: number, y: number): void {
    const win = this.floatingWindow;
    if (!win || win.isDestroyed()) return;
    this.stopFloatingBoundsAnimation();
    this.floatingPreExpandOrigin = null;
    const { width, height } = getFloatingBallTargetSize(this.floatingExpanded);
    this.applyFloatingBounds(win, { x: Math.round(x), y: Math.round(y), width, height });
  }

  /** 位置和方向一次落盘，自由模式沿用原来的坐标补丁。 */
  private saveFloatingPosition({ x, y }: FloatingPoint, dockEdge: FloatingBallDockEdge | null): void {
    const writeEdge = dockEdge !== null || this.floatingDockEdge !== null;
    this.floatingDockEdge = dockEdge;
    if (!dockEdge) this.setFloatingTucked(false);
    this.configStore.update({
      floatingBallPosition: { x, y },
      ...(writeEdge ? { floatingBallDockEdge: dockEdge } : {}),
    });
  }

  /** 松手时先还原真实球心，再判断屏幕归属与吸附方向。 */
  snapFloatingBallToEdge(originOverride?: FloatingPoint, visualOffset?: FloatingPoint): void {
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
  }
}
