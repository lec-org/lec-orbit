/**
 * 集中式窗口管理器与布局协调器（借鉴 VS Code WindowsMainService + AFFiNE WebContentsView + Ferdium 休眠机制）：
 * - 管理主工作台窗口（自适应 macOS hiddenInset / Windows titleBarOverlay）
 * - 管理内嵌 LecDoc 的 WebContentsView（共享登录会话、闲置休眠、域名白名单）
 * - 解决 Electron 经典痛点：渲染层打开 Cmd+K / Dialog / Sheet 时自动隐藏 WebContentsView 避免层级遮挡
 * - 预热 Stage 2 独立全机 SSO 授权浮窗，做到光标所在显示器 <50ms 居中弹出
 */
import type { DesktopPetMessageEvent, DesktopPetWindowState, ImportPetPackResult } from '../../src/shared/pet';
import { PetPackManager } from '../pet/petPackManager';
import { isAllowedPetFrameNavigation } from '../pet/petProtocol';
import {
  clampPetAnchorX, computePetStageBounds,
} from '../pet/desktopPetGeometry';
import { app, BrowserWindow, nativeTheme, screen, session, shell, WebContentsView } from 'electron';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CapsuleHealth } from '../capsules/capsuleHealth';
import type { CapsuleManager, CapsuleMount, CapsuleProgress } from '../capsules/capsuleManager';
import { DocHostMode } from '../../src/shared/business-enums';
import type { GlobalShortcutAction } from '../../src/shared/shortcuts';
import { focusForCommandPalette } from './commandPalette';
import { getOrbitEndpoints } from '../../src/shared/env';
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
} from '../../src/shared/ipc';
import { DEFAULT_WEEK_TARGET_SECONDS } from '../../src/shared/punch';
import { ORBIT_SHARED_PARTITION } from '../auth/authService';
import { buildDocThemeSyncScript, docPageSlug } from '../doc/docRoute';
import type { LocalDocHost } from '../doc/localDocHost';
import { HealthReminderTimer } from '../reminders/healthReminderTimer';
import type { ConfigStore } from '../storage/configStore';
import type { LocalDB } from '../storage/localDb';
import { BlogBrowserView } from './blogView';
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
import { getAliveWindow, safeSendToWindow } from './safeSend';
import {
  centerOnDisplay,
  MIN_MAIN_HEIGHT,
  MIN_MAIN_WIDTH,
  resolveSafeWindowBounds,
} from './windowState';

interface WindowManagerDocAuthOptions {
  getSharedSession: () => Electron.Session;
  canAutoBridgeDocSignIn: () => boolean;
}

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

export class WindowManager {
  readonly blog: BlogBrowserView;
  private mainWindow: BrowserWindow | null = null;
  private mainWindowReady = false;
  private approveWindow: BrowserWindow | null = null;
  private petManager?: PetPackManager;
  private petWindow: BrowserWindow | null = null;
  private petReady = false;
  private petIgnoreMouse = false;
  private petCursorTimer?: ReturnType<typeof setInterval>;
  private petPeekVisible = false;
  private petPendingMessages: DesktopPetMessageEvent[] = [];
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
  private docView: WebContentsView | null = null;
  private docMount?: CapsuleMount;
  private retiring?: { mount: CapsuleMount; wc?: Electron.WebContents; failed?: boolean };
  private docQueue = Promise.resolve();
  private docEpoch = 0;
  private docReady = false;
  private docPreparing = false;
  private docRecovery = false;
  /** 只有因缺少目标而阻塞的打开才随暂存完成继续，登录失败和内存不足须等用户重试。 */
  private waitingForCapsule = false;
  private docProgress?: CapsuleProgress;
  private docAdmission?: ReturnType<CapsuleManager['admission']>;
  private docFailure?: string;
  private docStaged: string | null = null;
  private docMessage?: string;
  private docEditorBusy = false;
  private docInnerOverlay = false;
  private pendingReload?: { id: string; finish: (safe: boolean) => void };
  private docActive = false;
  private docOverlayHidden = false;
  private docBounds: DocBounds = { x: 0, y: 0, width: 0, height: 0 };
  private docLastAppliedBounds: DocBounds | null = null;
  private docLastBorderRadius: number | null = null;
  private docLastUrl: string;
  private pendingDocUrl?: string;
  private docTitle = 'LecDoc';
  private docLoading = false;
  private docHibernated = false;
  private docAutoSsoAttempted = false;
  private docOrbitBridgeAttempted = false;
  private docOrbitBridgeInFlight = false;
  private docSessionResetPending = false;
  private docPageContext: DocPageContext | null = null;
  private currentTheme: ThemePreference = 'system';
  private hibernateTimer: NodeJS.Timeout | null = null;
  private boundsSaveTimer: NodeJS.Timeout | null = null;
  private isQuitting = false;
  private recordingShortcut = false;
  private globalShortcutReady = false;
  private pendingShortcut?: GlobalShortcutAction;
  private readonly docStateListeners = new Set<(state: DocViewState) => void>();

  constructor(
    private readonly configStore: ConfigStore,
    private readonly localDb: LocalDB,
    private readonly getScopeKey: () => string,
    private readonly isAuthenticated: () => boolean,
    private readonly preloadPath: string,
    private readonly docPreloadPath: string,
    private readonly localDocHost: LocalDocHost,
    private readonly rendererEntry: { devUrl?: string; htmlPath: string; iconPath?: string },
    private readonly approveInternalDocSignIn?: (challengeId: string) => Promise<boolean>,
    private readonly docAuthOptions?: WindowManagerDocAuthOptions,
    healthStorageDir?: string,
    private readonly capsules?: CapsuleManager,
    private readonly capsuleHealth?: CapsuleHealth,
    private readonly onFloatingState?: (state: FloatingBallState) => void,
  ) {
    this.docLastUrl = getOrbitEndpoints().docWebUrl;
    if (capsules) {
      this.syncCapsuleState();
      capsules.onProgress((event) => {
        const previousBytes = this.docProgress?.bytes;
        this.docProgress = event;
        if (event.phase === 'Downloading' && event.bytes && event.bytes !== previousBytes) {
          if (this.docRecovery) this.emitDocState();
          return;
        }
        this.syncCapsuleState();
        if (event.phase === 'Staged' && this.waitingForCapsule && this.docRecovery && this.docActive && !this.docView &&
            !this.capsuleHealth?.failedAttempts.includes(event.artifactId ?? '') && !this.retiring) {
          this.ensureDocView();
        }
      });
    }
    this.blog = new BlogBrowserView(
      () => this.getMainWindow(),
      () => this.configStore.get().docHibernateMinutes,
      (state) => safeSendToWindow(this.mainWindow, 'orbit:blog:stateChanged', state),
    );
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

  private getDocActiveOrigin(): string {
    return this.localDocHost.getLocalOrigin() || getOrbitEndpoints().docWebUrl;
  }

  private isDocAppOrigin(url: string): boolean {
    const origin = URL.parse(url)?.origin;
    return origin === this.getDocActiveOrigin();
  }

  updateDocPageContext(ctx: DocPageContext | null): void {
    if (ctx) {
      const wc = this.docView?.webContents;
      if (!wc || wc.isDestroyed() || this.docSessionResetPending) return;
      // SPA 切页时 did-stop-loading 可能已经拿到新地址，但窗口标题仍属于上一篇。
      // 只在 LecDoc 返回的页面标识与当前主框架一致时，将标题和链接一起写入。
      const url = wc.getURL();
      if (!ctx.pageSlug || !this.isDocAppOrigin(url) || docPageSlug(url) !== ctx.pageSlug) return;
      if (ctx.pageTitle?.trim()) {
        try {
          this.localDb.recordDocVisit(this.getScopeKey(), this.localDocHost.toCanonicalUrl(url), ctx.pageTitle);
        } catch (error) {
          console.warn('[Orbit] 无法保存最近文档', error);
        }
      }
    }
    this.docPageContext = ctx;
    this.emitDocState();
  }

  onAuthSessionUpdated(authenticated: boolean): void {
    this.docAutoSsoAttempted = false;
    this.docOrbitBridgeAttempted = false;
    if (!authenticated) this.blog.destroy();
    if (this.docSessionResetPending) {
      this.docSessionResetPending = false;
      if (this.docActive) {
        this.ensureDocView();
        this.attachAndSyncDocBounds();
        this.emitDocState();
      }
      return;
    }
    if (authenticated && this.docView && !this.docView.webContents.isDestroyed()) {
      const url = this.docView.webContents.getURL();
      const canonical = this.localDocHost.toCanonicalUrl(url);
      const endpoints = getOrbitEndpoints();
      if (canonical.startsWith(`${endpoints.docWebUrl}/login`)) {
        this.docAutoSsoAttempted = true;
        void this.docView.webContents.loadURL(
          `${endpoints.docWebUrl}/api/auth/lec-sso/login?redirect=/`,
        );
      } else if (url.startsWith(`${endpoints.ssoEndpoint}/sign-in`)) {
        void this.maybeAutoBridgeDocSignIn(this.docView.webContents, url);
      }
    }
  }

  /** 账号重置优先销毁旧视图，仅等待已发出的会话写入。 */
  resetDocSession(): Promise<void> {
    this.docSessionResetPending = true;
    this.capsuleHealth?.newOpening();
    this.docFailure = undefined;
    const drained = this.localDocHost.invalidateSessionCookies();
    this.docLastUrl = getOrbitEndpoints().docWebUrl;
    this.docTitle = 'LecDoc';
    this.docPageContext = null;
    this.destroyDocView(false, false);
    return drained;
  }

  /**
   * 自愈式静默 SSO 桥接：当内嵌 LecDoc 跳到 sso.lecspace.top/sign-in（例如 _session 过期、升级前未同步或 Cookie 丢失）
   * 且 Orbit 主进程本身已持有有效 LecSSO 凭证时，复用线上已启用的 /api/lec/orbit-auth/challenges 机制
   * 仅针对 doc.lecspace.top 自动完成静默签发与消费，免去用户二次输入密码，同时顺带刷新共享会话的 _session。
   */
  private async maybeAutoBridgeDocSignIn(wc: Electron.WebContents, currentUrl: string): Promise<boolean> {
    const endpoints = getOrbitEndpoints();
    if (
      this.docOrbitBridgeAttempted ||
      this.docOrbitBridgeInFlight ||
      !this.isAuthenticated() ||
      this.docAuthOptions?.canAutoBridgeDocSignIn() === false ||
      !this.approveInternalDocSignIn ||
      !currentUrl.startsWith(`${endpoints.ssoEndpoint}/sign-in`)
    ) {
      return false;
    }

    this.docOrbitBridgeAttempted = true;
    this.docOrbitBridgeInFlight = true;
    try {
      const challenge = (await wc.executeJavaScript(
        `(async () => {
          const res = await fetch('/api/lec/orbit-auth/challenges', {
            method: 'POST',
            credentials: 'include',
            headers: { Accept: 'application/json' },
          });
          if (!res.ok) return null;
          return await res.json();
        })()`,
      )) as { challengeId?: string; clientHost?: string; riskLevel?: string } | null;

      if (!challenge?.challengeId || this.docView?.webContents !== wc || wc.isDestroyed()) {
        return false;
      }

      // 严格校验挑战目标必须是内嵌 LecDoc（doc.lecspace.top）且非高危应用，绝不静默批准其他站点
      const expectedDocHost = new URL(endpoints.docWebUrl).host;
      if (challenge.clientHost !== expectedDocHost || challenge.riskLevel !== 'normal') {
        console.warn('[orbit:doc-sso] skipped auto-bridge for unexpected target:', {
          clientHost: challenge.clientHost,
          riskLevel: challenge.riskLevel,
        });
        return false;
      }

      const approved = await this.approveInternalDocSignIn(challenge.challengeId);
      if (!approved || this.docView?.webContents !== wc || wc.isDestroyed()) {
        return false;
      }

      const consumed = (await wc.executeJavaScript(
        `(async () => {
          const res = await fetch('/api/lec/orbit-auth/challenges/${encodeURIComponent(challenge.challengeId)}/consume', {
            method: 'POST',
            credentials: 'include',
            headers: { Accept: 'application/json' },
          });
          if (!res.ok) return null;
          return await res.json();
        })()`,
      )) as { status?: string; redirectTo?: string } | null;

      if (consumed?.status === 'approved' && consumed.redirectTo && this.docView?.webContents === wc && !wc.isDestroyed()) {
        console.info('[orbit:doc-sso] silently bridged LecDoc SSO via Orbit desktop token');
        void wc.loadURL(consumed.redirectTo);
        return true;
      }
      return false;
    } catch (err) {
      console.error('[orbit:doc-sso] silent SSO bridge failed:', err);
      return false;
    } finally {
      if (this.docView?.webContents === wc) this.docOrbitBridgeInFlight = false;
    }
  }

  /** 将 Orbit 的浅色 / 深色 / 跟随系统偏好同步给 Electron nativeTheme、Windows 标题栏三键、内嵌 LecDoc 及悬浮球。 */
  syncTheme(theme: ThemePreference): void {
    this.currentTheme = theme;
    nativeTheme.themeSource = theme;
    this.localDocHost.setTheme(theme);
    this.applyTitleBarOverlay();
    this.applyThemeToDocView();
    this.emitFloatingState();
    this.emitDesktopPetState();
  }

  private applyTitleBarOverlay(): void {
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
  }

  private applyThemeToDocView(): void {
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
  }

  getMainWindow(): BrowserWindow | null {
    return getAliveWindow(this.mainWindow);
  }

  getPetWindow(): BrowserWindow | null {
    return getAliveWindow(this.petWindow);
  }

  getActivePetPackId(): string {
    return this.petPacks.getPackById(this.configStore.get().desktopPetPackId).id;
  }

  markQuitting(): void {
    this.isQuitting = true;
    this.destroyPetWindow();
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

  onDocStateChanged(listener: (state: DocViewState) => void): () => void {
    this.docStateListeners.add(listener);
    return () => this.docStateListeners.delete(listener);
  }

  private emitDocState(): void {
    const state = this.getDocState();
    for (const listener of this.docStateListeners) {
      listener(state);
    }
  }

  getDocState(): DocViewState {
    const wc = this.docView?.webContents;
    const progress = this.docProgress;
    const downloading = progress && ['Downloading', 'Verifying', 'Extracting'].includes(progress.phase);
    const rawUrl = wc && !wc.isDestroyed() ? wc.getURL() || this.docLastUrl : this.docLastUrl;
    return {
      active: this.docActive,
      mounted: Boolean(this.docView),
      hibernated: this.docHibernated,
      overlayHidden: this.docOverlayHidden,
      url: this.localDocHost.toCanonicalUrl(rawUrl),
      title: this.docPageContext?.pageTitle || this.docTitle,
      canGoBack: Boolean(wc && !wc.isDestroyed() && wc.navigationHistory.canGoBack()),
      canGoForward: Boolean(wc && !wc.isDestroyed() && wc.navigationHistory.canGoForward()),
      loading: this.docLoading || this.docPreparing,
      capsulePreparing: this.docPreparing && !this.isDocSignIn(rawUrl),
      capsuleRecovery: this.docRecovery,
      capsuleDownload: this.docRecovery && downloading && progress.total
        ? { bytes: progress.bytes ?? progress.total, total: progress.total } : undefined,
      capsuleUpgrade: this.docRecovery && this.docAdmission?.upgrade,
      capsuleRemoteAllowed: this.docRecovery && this.docAdmission?.remoteAllowed,
      capsuleUpdateReady: !!this.docStaged && this.docStaged !== this.docMount?.artifactId,
      capsuleUpdatingMessage: this.docMessage,
      hostMode: this.localDocHost.getMode(),
      pageContext: this.docPageContext,
    };
  }

  createMainWindow(): BrowserWindow {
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
      this.recordingShortcut = false;
      this.globalShortcutReady = false;
      this.pendingShortcut = undefined;
      this.destroyDocView(false);
      this.blog.destroy();
      this.syncFloatingBallVisibility();
    });

    // 主渲染层刷新（如 Shift+F5 / Cmd+R）或重载前，必须主动收起原生 WebContentsView，
    // 防止重载后回到默认「今日专注」页时云文档子视图仍残留在顶层遮挡界面。
    win.webContents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      this.globalShortcutReady = false;
      this.setShortcutRecording(false);
      if (this.docActive) this.deactivateDoc();
      this.blog.destroy();
    });
    win.webContents.on('render-process-gone', () => {
      this.globalShortcutReady = false;
      this.pendingShortcut = undefined;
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
  }

  showMainWindow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      this.createMainWindow();
      return;
    }
    if (this.mainWindow.isMinimized()) this.mainWindow.restore();
    this.mainWindow.show();
    app.focus({ steal: true });
    this.mainWindow.focus();
  }

  setShortcutRecording(recording: boolean): void {
    if (this.recordingShortcut === recording) return;
    const win = this.mainWindow;
    if (!win || win.isDestroyed() || (recording && !win.isFocused())) return;
    win.webContents.setIgnoreMenuShortcuts(recording);
    if (recording) this.pendingShortcut = undefined;
    this.recordingShortcut = recording;
  }

  triggerGlobalShortcut(action: GlobalShortcutAction): void {
    // 录制期间仍保留原键的系统注册，但不执行其动作。
    if (this.recordingShortcut || this.isQuitting) return;
    if (action === 'toggleMainWindow') {
      this.pendingShortcut = undefined;
      this.toggleMainWindow();
      return;
    }
    this.showMainWindow();
    // 新建窗口的 ready-to-show 可能早于工作台初始化，等主渲染层订阅后再发送最后一次请求。
    this.pendingShortcut = action;
    this.deliverGlobalShortcut();
  }

  setGlobalShortcutReady(ready: boolean): void {
    this.globalShortcutReady = ready;
    if (ready) this.deliverGlobalShortcut();
  }

  private deliverGlobalShortcut(): void {
    if (!this.globalShortcutReady || !this.pendingShortcut) return;
    const action = this.pendingShortcut;
    this.pendingShortcut = undefined;
    if (action === 'openCommandPalette' && this.mainWindow) focusForCommandPalette(this.mainWindow);
    safeSendToWindow(this.mainWindow, 'orbit:system:globalShortcut', action);
  }

  private toggleMainWindow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      this.createMainWindow();
      return;
    }
    if (this.mainWindow.isVisible() && this.mainWindow.isFocused()) {
      this.mainWindow.hide();
    } else {
      this.showMainWindow();
    }
  }

  private isAllowedDocUrl(rawUrl: string): boolean {
    try {
      const target = new URL(rawUrl);
      if (target.protocol !== 'https:' && target.protocol !== 'http:') return false;
      const localOrigin = this.localDocHost.getLocalOrigin();
      if (localOrigin && target.origin === localOrigin) return true;
      return getOrbitEndpoints().allowedOrigins.some((origin) => target.origin === origin);
    } catch {
      return false;
    }
  }

  acceptsMainFrame(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
    const wc = this.getMainWindow()?.webContents;
    if (!wc || wc.isDestroyed() || event.sender !== wc) return false;
    const frame = event.senderFrame;
    return !!frame && frame === wc.mainFrame;
  }

  /** 主进程按创建视图时的身份核对每条消息，页面上报的标识不能单独作为凭据。 */
  acceptsDocBridge(event: Electron.IpcMainEvent, boot: unknown, payload: unknown): boolean {
    const wc = this.docView?.webContents;
    const local = this.localDocHost.getLocalOrigin();
    // 仅未打包且未启用胶囊的开发环境可回退到配置的 LecDoc 远端源。
    if (!local && (app.isPackaged || this.capsules || this.localDocHost.getMode() !== DocHostMode.Remote)) return false;
    if (!wc || this.docSessionResetPending || wc.isDestroyed() || event.sender !== wc) return false;
    try {
      const frame = event.senderFrame;
      if (!frame || frame !== wc.mainFrame || !this.isDocAppOrigin(frame.url) || this.isDocAuthorization(frame.url)) return false;
    } catch {
      return false;
    }
    const mount = this.docMount;
    if (!mount) return !this.capsules && boot === undefined;
    if (mount.draining || !boot || typeof boot !== 'object' || !('attemptId' in boot) || !('mountId' in boot) ||
        boot.attemptId !== mount.boot.attemptId || boot.mountId !== mount.mountId) return false;
    if (payload && typeof payload === 'object') {
      if ('attemptId' in payload && payload.attemptId !== boot.attemptId) return false;
      if ('mountId' in payload && payload.mountId !== boot.mountId) return false;
    }
    return true;
  }

  reportDocBoot(attemptId: string, ready: boolean, reason?: string) {
    if (this.docMount?.boot.attemptId !== attemptId || this.docMount.draining || this.docRecovery) return;
    if (this.capsuleHealth) {
      if (ready) this.capsuleHealth.reportReady({ attemptId });
      else this.capsuleHealth.reportBootFailed({ attemptId, reason });
      return;
    }
    if (!ready) return this.showDocRecovery('云文档启动失败，请重试');
    this.presentDoc();
  }

  private presentDoc() {
    this.docReady = true;
    this.docPreparing = false;
    this.attachAndSyncDocBounds();
    this.emitDocState();
  }

  /** 只有尚未展示或渲染进程已经退出的视图可以直接释放。 */
  private handleDocFailure(message: string, restore: boolean, gone: boolean) {
    this.docFailure = message;
    if ((this.docReady || this.docEditorBusy) && !gone) {
      this.docMessage = message + '，请先同步编辑内容';
      this.emitDocState();
      if (restore) void this.requestSafeReload('recovery');
      return;
    }
    this.destroyDocView(false, false, true);
    if (restore && this.docActive) this.ensureDocView();
    else this.showDocRecovery(message);
  }

  /** 编辑状态只用于解释等待原因，不能代替本次确认。 */
  reportDocEditorState(busy: boolean) {
    this.docEditorBusy = busy;
  }

  reportDocOverlay(visible: boolean) {
    // 文档自身浮层属于编辑视图，不能套用宿主遮挡逻辑。
    if (this.docInnerOverlay !== visible) this.cancelDocReload();
    this.docInnerOverlay = visible;
  }

  checkCapsuleUpdate() {
    return this.capsules?.checkForUpdate();
  }

  private syncCapsuleState() {
    let state;
    try {
      state = this.capsules?.getState().channel;
    } catch {
      // 持久层异常不能阻止主窗口创建，选源时会进入原生恢复页。
      this.docAdmission = undefined;
      this.docStaged = null;
      return;
    }
    this.docAdmission = this.capsules?.admission?.();
    if (this.docRecovery && this.docProgress?.error) this.docMessage = '更新失败，请检查网络连接和可用磁盘空间后重试';
    const staged = state?.stagedArtifactId ?? null;
    if (this.docStaged !== staged && !this.docRecovery) this.docMessage = undefined;
    this.docStaged = staged;
    if (this.docMount && this.docAdmission?.force && this.docAdmission.targetId !== this.docMount.artifactId && !staged) {
      this.docMessage = '云文档需要更新，请先同步编辑内容';
    }
    this.emitDocState();
  }

  private showDocRecovery(message: string, waitingForCapsule = false) {
    this.waitingForCapsule = waitingForCapsule;
    this.docPreparing = false;
    this.docRecovery = true;
    this.docAdmission = this.capsules?.admission?.();
    this.docMessage = message;
    this.attachAndSyncDocBounds();
    this.emitDocState();
  }

  /** 所有挂载操作串行，切走或登出后异步拿到的挂载只能释放。 */
  private ensureDocView(targetUrl?: string): void {
    if (targetUrl && !this.isAllowedDocUrl(targetUrl)) return;
    if (this.docView?.webContents.isDestroyed()) this.destroyDocView(false);
    const manager = this.capsules;
    if (!manager || this.docView) {
      this.createOrNavigateDocView(targetUrl);
      return;
    }
    if (targetUrl) this.docLastUrl = this.localDocHost.toCanonicalUrl(targetUrl);
    if (!this.docActive || this.docPreparing || this.docSessionResetPending) return;
    const retryDrain = this.retiring?.failed;
    const epoch = ++this.docEpoch;
    this.docPreparing = true;
    this.docRecovery = false;
    this.waitingForCapsule = false;
    this.docMessage = undefined;
    this.emitDocState();
    this.docQueue = this.docQueue.then(async () => {
      if (epoch !== this.docEpoch) return;
      if (this.retiring && (!retryDrain || !await this.drainDocMount())) {
        if (epoch === this.docEpoch) this.showDocRecovery('旧版云文档仍在退出，请稍后重试');
        return;
      }
      if (epoch !== this.docEpoch) return;
      if (!this.localDocHost.getLocalOrigin()) {
        await this.localDocHost.start();
        if (epoch !== this.docEpoch) return;
        if (!this.localDocHost.getLocalOrigin()) return this.showDocRecovery('云文档本地服务尚未启动，请稍后重试');
      }
      const result = await manager.prepareMount(this.capsuleHealth?.failedAttempts);
      if (result.kind !== 'local') {
        if (epoch !== this.docEpoch) return;
        let message = this.docFailure ?? '暂无可用的云文档版本，请稍后重试';
        if (result.reason === 'force') message = '云文档需要强制更新，旧版本已停用';
        if (this.docProgress?.error) message = '更新失败，请检查网络连接和可用磁盘空间后重试';
        this.showDocRecovery(message, result.shouldDownload || result.reason === 'untrusted');
        return;
      }
      const { mount } = result;
      if (epoch !== this.docEpoch) {
        await manager.releaseMount(mount.mountId);
        return;
      }
      this.docMount = mount;
      this.docReady = false;
      this.localDocHost.mountCapsule(mount, () => manager.retainRequest(mount.mountId), () => {
        if (this.docMount !== mount) return;
        if (this.capsuleHealth) this.capsuleHealth.invalidAsset(mount.mountId);
        else this.showDocRecovery('云文档资源校验失败，请重试');
      }, () => this.capsuleHealth?.serviceFailed(mount.mountId));
      this.createOrNavigateDocView();
      this.attachAndSyncDocBounds();
      this.syncCapsuleState();
    }).catch(() => {
      if (epoch !== this.docEpoch) return;
      if (this.docMount && !this.docView) this.destroyDocView(false);
      this.showDocRecovery('云文档加载失败，请稍后重试');
    });
  }

  /** 先等原生视图销毁，再释放管理器租约。任一阶段超时都保留引用供下次重试。 */
  private async drainDocMount(): Promise<boolean> {
    const retired = this.retiring;
    if (!retired || !this.capsules) return true;
    const { wc, mount } = retired;
    if (wc && !wc.isDestroyed()) {
      const closed = await new Promise<boolean>((resolve) => {
        const onClosed = () => {
          clearTimeout(timer);
          resolve(true);
        };
        const timer = setTimeout(() => {
          wc.off('destroyed', onClosed);
          resolve(false);
        }, 5000);
        wc.once('destroyed', onClosed);
      });
      if (!closed) return false;
    }
    await this.capsules.releaseMount(mount.mountId);
    if (!await this.localDocHost.unmountCapsule(mount.mountId)) return false;
    this.retiring = undefined;
    return true;
  }

  private isDocLogin(url: string) {
    const parsed = URL.parse(url);
    return !!parsed && parsed.origin === this.getDocActiveOrigin() && /^\/login(\/|$)/.test(parsed.pathname);
  }

  private isDocAuthorization(url: string) {
    const parsed = URL.parse(url);
    if (!parsed) return false;
    if (parsed.origin === new URL(getOrbitEndpoints().ssoEndpoint).origin) return true;
    return (parsed.origin === this.localDocHost.getLocalOrigin() || parsed.origin === getOrbitEndpoints().docWebUrl) &&
      /^\/api\/auth(\/|$)/.test(parsed.pathname);
  }

  private isDocSignIn(url: string) {
    return this.isDocLogin(url) || this.isDocAuthorization(url);
  }

  private syncDocNavigation(url: string) {
    if (this.docPageContext && (!this.isDocAppOrigin(url) || docPageSlug(url) !== this.docPageContext.pageSlug)) {
      this.docPageContext = null;
    }
    this.capsuleHealth?.setPaused('login', this.isDocLogin(url));
    this.capsuleHealth?.setPaused('authorization', this.isDocAuthorization(url) || !this.isDocAppOrigin(url));
    this.attachAndSyncDocBounds();
  }

  private createOrNavigateDocView(targetUrl?: string): WebContentsView {
    const mappedTarget = targetUrl ? this.localDocHost.toLocalUrl(targetUrl) : undefined;
    if (this.docView && !this.docView.webContents.isDestroyed()) {
      const wc = this.docView.webContents;
      // getURL() 只反映已提交的地址。A → B 尚在加载时回选 A，也要取代在途的 B。
      if (mappedTarget && this.pendingDocUrl && this.pendingDocUrl !== mappedTarget &&
          mappedTarget.split('#')[0] === wc.getURL().split('#')[0]) {
        this.pendingDocUrl = undefined;
        wc.stop();
      }
      if (mappedTarget && mappedTarget !== wc.getURL() && mappedTarget !== this.pendingDocUrl) {
        this.pendingDocUrl = mappedTarget;
        void wc.loadURL(mappedTarget).catch((error) => {
          if (this.docView?.webContents !== wc || wc.isDestroyed() || error?.code === 'ERR_ABORTED') return;
          if (error?.code === 'ERR_FAILED' && this.pendingDocUrl !== mappedTarget) return;
          if (this.pendingDocUrl === mappedTarget) this.pendingDocUrl = undefined;
          console.warn('[Orbit] 云文档导航失败', error);
        });
      }
      return this.docView;
    }

    const boot = this.docMount?.boot;
    const additionalArguments = boot ? [`--orbit-doc-boot=${encodeURIComponent(JSON.stringify({
      attemptId: boot.attemptId, mountId: boot.mountId,
    }))}`] : [];
    const view = new WebContentsView({
      webPreferences: {
        session: this.docAuthOptions?.getSharedSession() ?? session.fromPartition(ORBIT_SHARED_PARTITION),
        // 仅挂载胶囊生命周期与云文档专属桥接，绝不暴露 Orbit 特权 Preload
        preload: this.docPreloadPath,
        additionalArguments,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.docView = view;
    this.docHibernated = false;

    const wc = view.webContents;
    if (boot && this.capsuleHealth) {
      this.capsuleHealth.watch(boot, wc, this.getDocActiveOrigin(), {
        ready: () => { if (this.docView === view) this.presentDoc(); },
        failed: (message, restore, gone) => {
          if (this.docView === view) this.handleDocFailure(message, restore, gone);
        },
      });
    }
    if (this.rendererEntry.devUrl) {
      wc.on('console-message', (_event, level, message, line, sourceId) => {
        if (level >= 2) {
          console.error(`[doc-view:${level}] ${message} (${sourceId}:${line})`);
        }
      });
    }
    wc.on('before-input-event', (event, input) => {
      if (this.docView !== view || input.type !== 'keyDown') return;
      if (input.key !== 'F5' && !((input.meta || input.control) && input.key.toLowerCase() === 'r')) return;
      event.preventDefault();
      if (!input.isAutoRepeat) void this.docReload();
    });
    wc.setWindowOpenHandler(({ url }) => {
      if (this.docView !== view) return { action: 'deny' };
      if (this.isAllowedDocUrl(url)) {
        void wc.loadURL(this.localDocHost.toLocalUrl(url));
      } else {
        void shell.openExternal(this.localDocHost.toCanonicalUrl(url));
      }
      return { action: 'deny' };
    });

    wc.on('will-navigate', (event, url) => {
      if (this.docView !== view) {
        event.preventDefault();
        return;
      }
      if (!this.isAllowedDocUrl(url)) {
        event.preventDefault();
        void shell.openExternal(this.localDocHost.toCanonicalUrl(url));
        return;
      }
      // 线上 SSO 回调完成后若跳回 https://doc.lecspace.top/<前端路由>，自动切回本地前端托管源
      const remapped = this.localDocHost.toLocalUrl(url);
      if (remapped !== url) {
        event.preventDefault();
        void wc.loadURL(remapped);
      }
    });

    wc.on('did-start-navigation', (details) => {
      if (this.docView !== view || !details.isMainFrame || details.isSameDocument) return;
      this.pendingDocUrl = details.url;
      this.cancelDocReload();
      if (!this.docMount) return;
      if (this.isDocAuthorization(details.url)) this.capsuleHealth?.setPaused('authorization', true);
      this.docReady = false;
      this.docPreparing = !this.docRecovery;
      this.attachAndSyncDocBounds();
    });
    wc.on('did-navigate', (_event, _url, status) => {
      if (this.docView !== view) return;
      this.pendingDocUrl = undefined;
      const url = wc.getURL();
      if (this.docMount && (status === 401 || status === 403 || status >= 500)) {
        this.capsuleHealth?.serviceFailed(this.docMount.mountId);
      }
      this.syncDocNavigation(url);
      this.emitDocState();
    });
    wc.on('did-start-loading', () => {
      if (this.docView !== view) return;
      this.docLoading = true;
      this.emitDocState();
    });

    const maybeAutoTriggerDocSso = (currentUrl: string): boolean => {
      const docOrigin = getOrbitEndpoints().docWebUrl;
      if (
        !this.docAutoSsoAttempted &&
        this.isAuthenticated() &&
        this.isDocLogin(currentUrl)
      ) {
        this.docAutoSsoAttempted = true;
        void wc.loadURL(`${docOrigin}/api/auth/lec-sso/login?redirect=/`);
        return true;
      }
      return false;
    };

    const maybeRedirectRemoteToLocal = (currentUrl: string): boolean => {
      const remapped = this.localDocHost.toLocalUrl(currentUrl);
      if (remapped !== currentUrl) {
        void wc.loadURL(remapped);
        return true;
      }
      return false;
    };

    wc.on('did-navigate-in-page', (_event, currentUrl, isMainFrame) => {
      if (this.docView !== view || !isMainFrame) return;
      this.cancelDocReload();
      this.syncDocNavigation(currentUrl);
      if (maybeAutoTriggerDocSso(currentUrl)) return;
      if (currentUrl && !this.isDocSignIn(currentUrl)) {
        this.docLastUrl = this.localDocHost.toCanonicalUrl(currentUrl);
      }
      this.emitDocState();
    });

    wc.on('did-stop-loading', () => {
      if (this.docView !== view) return;
      this.pendingDocUrl = undefined;
      this.docLoading = false;
      const currentUrl = wc.getURL();
      this.syncDocNavigation(currentUrl);
      const title = wc.getTitle();
      if (currentUrl && maybeRedirectRemoteToLocal(currentUrl)) return;
      if (currentUrl && maybeAutoTriggerDocSso(currentUrl)) return;
      if (currentUrl && currentUrl.startsWith(`${getOrbitEndpoints().ssoEndpoint}/sign-in`)) {
        void this.maybeAutoBridgeDocSignIn(wc, currentUrl);
      }
      if (currentUrl && !this.isDocSignIn(currentUrl)) {
        this.docLastUrl = this.localDocHost.toCanonicalUrl(currentUrl);
      }
      if (title) this.docTitle = title;
      if (currentUrl && this.isDocAppOrigin(currentUrl)) {
        this.applyThemeToDocView();
      }
      this.emitDocState();
    });

    wc.on('page-title-updated', (_e, title) => {
      if (this.docView !== view) return;
      this.docTitle = title || 'LecDoc';
      this.emitDocState();
    });

    const loadTarget =
      mappedTarget || this.localDocHost.toLocalUrl(this.docLastUrl) || this.getDocActiveOrigin();
    void wc.loadURL(loadTarget).catch((error) => {
      if (this.docView === view && this.docMount && !this.capsuleHealth && error?.code !== 'ERR_ABORTED') {
        this.showDocRecovery('云文档加载失败，请重试');
      }
    });
    return view;
  }

  private attachAndSyncDocBounds(): void {
    const win = this.mainWindow;
    if (!win || win.isDestroyed() || !this.docView) return;
    if (this.docView.webContents.isDestroyed()) return;
    const canPresent = !this.docMount || this.docReady || this.isDocSignIn(this.docView.webContents.getURL());
    const shouldShow = canPresent && this.docActive && !this.docOverlayHidden && this.docBounds.width > 0 && this.docBounds.height > 0;
    const children = win.contentView.children;
    const alreadyAttached = children.includes(this.docView);

    if (shouldShow) {
      if (!alreadyAttached) {
        win.contentView.addChildView(this.docView);
        this.docLastAppliedBounds = null;
        this.docLastBorderRadius = null;
      }
      // 严格按 addChildView → setBorderRadius(13) → setBounds → setVisible(true) 顺序执行，并以 JS 侧缓存去重防 DPI 舍入抖动
      if (typeof this.docView.setBorderRadius === 'function' && this.docLastBorderRadius !== 13) {
        this.docView.setBorderRadius(13);
        this.docLastBorderRadius = 13;
      }
      const prevBounds = this.docLastAppliedBounds;
      if (
        !prevBounds ||
        prevBounds.x !== this.docBounds.x ||
        prevBounds.y !== this.docBounds.y ||
        prevBounds.width !== this.docBounds.width ||
        prevBounds.height !== this.docBounds.height
      ) {
        this.docView.setBounds(this.docBounds);
        this.docLastAppliedBounds = { ...this.docBounds };
      }
      this.docView.setVisible(true);
    } else {
      this.docView.setVisible(false);
      if (alreadyAttached) {
        win.contentView.removeChildView(this.docView);
      }
      this.docLastAppliedBounds = null;
      this.docLastBorderRadius = null;
    }
  }

  private clearHibernateTimer(): void {
    if (this.hibernateTimer) {
      clearTimeout(this.hibernateTimer);
      this.hibernateTimer = null;
    }
  }

  private cancelDocReload() {
    this.pendingReload?.finish(false);
  }

  confirmDocReload(requestId: string, safe: boolean) {
    const pending = this.pendingReload;
    if (pending?.id === requestId) pending.finish(safe);
  }

  /** 同摘要更新可能复用下载任务，不能只依据最近一次进度事件判断策略。 */
  private currentDocPolicy() {
    try {
      const state = this.capsules?.getState().channel;
      if (state) return { sequence: state.highestPolicySeq, staged: state.stagedArtifactId };
    } catch {
      // 无法复核时保留编辑视图，不阻断登出或账号切换。
    }
  }

  /** 一次性确认只适用于同一视图、同一路由、同一策略和同一次激活状态。 */
  requestSafeReload(reason: 'reload' | 'recovery' | 'hibernate'): Promise<boolean> {
    const view = this.docView;
    const wc = view?.webContents;
    const mount = this.docMount;
    const hibernate = reason === 'hibernate';
    const expectedActive = !hibernate;
    if (!view || !wc || wc.isDestroyed() || this.docSessionResetPending || this.pendingReload ||
        this.docActive !== expectedActive) return Promise.resolve(false);
    const id = randomUUID();
    const deadline = performance.now() + 3000;
    const url = wc.getURL();
    const policy = mount && this.currentDocPolicy();
    return new Promise((resolve) => {
      const finish = (safe: boolean) => {
        if (this.pendingReload?.id !== id) return;
        clearTimeout(timer);
        this.pendingReload = undefined;
        const latest = safe && mount ? this.currentDocPolicy() : policy;
        const unchanged = !mount || (policy && latest?.sequence === policy.sequence && latest.staged === policy.staged);
        const valid = this.docView === view && !wc.isDestroyed() && !this.docSessionResetPending &&
          this.docActive === expectedActive && this.docMount === mount && !mount?.draining &&
          wc.getURL() === url && unchanged;
        if (!safe || !valid || performance.now() > deadline) {
          if (!hibernate && this.docView === view) {
            this.docMessage = undefined;
            if (this.docRecovery) this.docMessage = '云文档暂时无法安全刷新，请稍后重试';
            else if (valid) this.docMessage = '正在同步编辑内容，稍后刷新';
            this.emitDocState();
          }
          resolve(false);
          return;
        }
        if (hibernate) {
          this.docLastUrl = this.localDocHost.toCanonicalUrl(url);
          this.destroyDocView(true, false);
        } else this.rebuildDocView(reason);
        resolve(true);
      };
      const timer = setTimeout(() => finish(false), 3000);
      this.pendingReload = { id, finish };
      if (!hibernate) {
        this.docMessage = this.docEditorBusy ? '正在同步编辑内容…' : '正在确认编辑状态…';
        this.emitDocState();
      }
      try {
        wc.send('orbit:doc-bridge:prepareForReload', id);
      } catch {
        finish(false);
      }
    });
  }

  private scheduleHibernate(): void {
    this.clearHibernateTimer();
    const minutes = this.configStore.get().docHibernateMinutes;
    this.hibernateTimer = setTimeout(() => {
      if (!this.docActive && this.docView) {
        const view = this.docView;
        void this.requestSafeReload('hibernate').then((closed) => {
          if (!closed && !this.docActive && this.docView === view) this.scheduleHibernate();
        });
      }
    }, minutes * 60 * 1000);
  }

  private destroyDocView(markHibernated: boolean, preserveUrl = true, rebuilding = false): void {
    this.clearHibernateTimer();
    ++this.docEpoch;
    const view = this.docView;
    this.docView = null;
    this.pendingDocUrl = undefined;
    this.cancelDocReload();
    this.capsuleHealth?.cancel();
    if (this.docMount) {
      this.localDocHost.pauseCapsule(this.docMount.mountId);
      this.retiring = { mount: this.docMount, wc: view?.webContents };
      this.docMount = undefined;
      this.docQueue = this.docQueue.then(async () => {
        if (!await this.drainDocMount()) throw new Error('旧版云文档未退出');
      }).catch(() => {
        if (this.retiring) this.retiring.failed = true;
      });
    }
    this.docReady = false;
    this.docRecovery = false;
    this.waitingForCapsule = false;
    this.docPreparing = false;
    this.docMessage = undefined;
    this.docEditorBusy = false;
    this.docInnerOverlay = false;
    this.docPageContext = null;
    if (view) {
      const win = this.mainWindow;
      if (win && !win.isDestroyed() && win.contentView.children.includes(view)) {
        view.setVisible(false);
        win.contentView.removeChildView(view);
      }
      const wc = view.webContents;
      if (!wc.isDestroyed()) {
        const currentUrl = preserveUrl ? wc.getURL() : '';
        if (currentUrl && !this.isDocSignIn(currentUrl)) this.docLastUrl = this.localDocHost.toCanonicalUrl(currentUrl);
        wc.close({ waitForBeforeUnload: false });
      }
    }
    this.docOrbitBridgeInFlight = false;
    this.docLastAppliedBounds = null;
    this.docLastBorderRadius = null;
    this.docHibernated = markHibernated;
    this.docLoading = false;
    if (!rebuilding) this.emitDocState();
  }

  activateDoc(bounds: DocBounds, url?: string): DocViewState {
    this.blog.deactivate();
    this.clearHibernateTimer();
    const reactivated = !this.docActive;
    this.docActive = true;
    if (reactivated) {
      this.cancelDocReload();
      if (!this.docView) {
        this.capsuleHealth?.newOpening();
        this.docFailure = undefined;
      }
      const win = this.mainWindow;
      if (this.capsuleHealth) this.capsuleHealth.setPaused('background', !win || win.isMinimized() || !win.isVisible());
      this.capsules?.onFocus?.();
    }
    this.docBounds = bounds;
    if (!this.docSessionResetPending) this.ensureDocView(url);
    this.attachAndSyncDocBounds();
    this.emitDocState();
    return this.getDocState();
  }

  deactivateDoc(): void {
    this.docActive = false;
    this.capsuleHealth?.setPaused('background', true);
    this.cancelDocReload();
    if (!this.docView) {
      ++this.docEpoch;
      this.docPreparing = false;
    }
    this.attachAndSyncDocBounds();
    if (this.docView) {
      this.scheduleHibernate();
    }
    this.emitDocState();
  }

  setDocBounds(bounds: DocBounds): void {
    this.docBounds = bounds;
    this.attachAndSyncDocBounds();
  }

  /**
   * 关键布局协调：当主壳打开 Cmd+K / Dialog / Sheet / LoginModal 时隐藏原生 WebContentsView，
   * 彻底消除 Electron 原生子视图遮挡 React DOM 弹窗的经典问题。
   */
  setOverlayVisible(visible: boolean): void {
    if (visible !== this.docOverlayHidden) this.cancelDocReload();
    this.docOverlayHidden = visible;
    this.attachAndSyncDocBounds();
    this.blog.setOverlayVisible(visible);
    this.emitDocState();
  }

  activateBlog(bounds: DocBounds, url?: URL): BlogViewState {
    if (this.docActive) this.deactivateDoc();
    return this.blog.activate(bounds, url);
  }

  navigateDoc(url: string): void {
    if (!this.isAllowedDocUrl(url)) {
      void shell.openExternal(url);
      return;
    }
    if (this.docSessionResetPending) return;
    const mapped = this.localDocHost.toLocalUrl(url);
    this.ensureDocView(mapped);
  }

  docGoBack(): void {
    if (this.docView && !this.docView.webContents.isDestroyed() && this.docView.webContents.navigationHistory.canGoBack()) {
      this.docView.webContents.navigationHistory.goBack();
    }
  }

  docGoForward(): void {
    if (this.docView && !this.docView.webContents.isDestroyed() && this.docView.webContents.navigationHistory.canGoForward()) {
      this.docView.webContents.navigationHistory.goForward();
    }
  }

  /** 手动刷新成功才开始新一轮，故障恢复沿用本次打开的失败名单和次数。 */
  private rebuildDocView(reason: 'reload' | 'recovery') {
    if (reason === 'reload') {
      this.capsuleHealth?.newOpening();
      this.docFailure = undefined;
    }
    this.docPreparing = true;
    this.docMessage = undefined;
    this.emitDocState();
    this.destroyDocView(false, true, true);
    this.docAutoSsoAttempted = false;
    this.docOrbitBridgeAttempted = false;
    this.ensureDocView();
    this.attachAndSyncDocBounds();
    this.emitDocState();
  }

  async docReload(): Promise<void> {
    if (!this.docActive || this.docSessionResetPending || this.pendingReload) return;
    if (!this.docView && this.docRecovery) {
      this.capsuleHealth?.newOpening();
      this.docFailure = undefined;
      if (this.capsuleHealth) void this.checkCapsuleUpdate()?.catch(() => {});
      this.ensureDocView();
      return;
    }
    const wc = this.docView?.webContents;
    if (!wc || wc.isDestroyed()) return;
    if (!this.isDocAppOrigin(wc.getURL()) || this.isDocAuthorization(wc.getURL())) {
      wc.reloadIgnoringCache();
      return;
    }
    if (!this.docReady && !this.docEditorBusy) return this.rebuildDocView('reload');
    await this.requestSafeReload('reload');
  }

  openDocExternal(): void {
    if (this.capsules && (this.docRecovery || !this.docView)) {
      if (!this.docRecovery || !this.capsules.admission()?.remoteAllowed) return;
      const url = this.getDocState().url;
      const doc = getOrbitEndpoints().docWebUrl;
      void shell.openExternal(URL.parse(url)?.origin === doc ? url : doc);
      return;
    }
    void shell.openExternal(this.getDocState().url);
  }

  /** Stage 2 预留：在光标所在显示器弹出独立全机 LecSSO 授权确认浮窗。 */
  showApproveChallengeWindow(event: ApproveChallengeEvent): void {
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
  }

  closeApproveWindow(): void {
    if (this.approveWindow && !this.approveWindow.isDestroyed()) {
      this.approveWindow.close();
      this.approveWindow = null;
    }
  }

  private get petPacks(): PetPackManager {
    return this.petManager ??= new PetPackManager(app.getPath('userData'));
  }

  listPetPacks() {
    return this.petPacks.listPacks();
  }

  getDesktopPetState(): DesktopPetWindowState {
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
  }

  emitDesktopPetState(): void {
    if (!this.mainWindow && !this.petWindow) return;
    const state = this.getDesktopPetState();
    safeSendToWindow(this.mainWindow, 'orbit:pet:stateChanged', state);
    safeSendToWindow(this.petWindow, 'orbit:pet:stateChanged', state);
  }

  selectPetPack(id: string): DesktopPetWindowState {
    this.configStore.update({ desktopPetPackId: this.petPacks.getPackById(id).id });
    this.emitDesktopPetState();
    return this.getDesktopPetState();
  }

  importPetPackFromPath(file: string): ImportPetPackResult {
    try {
      const pack = this.petPacks.importFromFile(file);
      this.emitDesktopPetState();
      return { ok: true, pack, message: pack.compatibilityNote };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  removePetPack(id: string): { ok: boolean; message?: string } {
    try {
      this.petPacks.removePack(id);
      if (this.configStore.get().desktopPetPackId === id) this.selectPetPack(id);
      else this.emitDesktopPetState();
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  isDesktopPetRenderer(id: number | undefined): boolean {
    return id !== undefined && getAliveWindow(this.petWindow)?.webContents.id === id;
  }

  resolvePetPackAsset(packId: string, relPath: string) {
    return this.petPacks.resolvePackAssetPath(packId, relPath);
  }

  savePetAnchorX(ratio: number): void {
    this.configStore.update({ desktopPetAnchorX: clampPetAnchorX(ratio) });
  }

  private syncDesktopPetCursorGaze(): void {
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
  }

  ensurePetWindow(): void {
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
  }

  // 切号后丢弃上一账号的气泡、待发消息和投喂状态，保留本机形象与显示偏好。
  resetDesktopPetSession(): void {
    this.destroyPetWindow();
    this.syncDesktopPetVisibility();
  }

  private destroyPetWindow(): void {
    clearInterval(this.petCursorTimer);
    this.petCursorTimer = undefined;
    this.petPendingMessages = [];
    this.petPeekVisible = false;
    getAliveWindow(this.petWindow)?.destroy();
  }

  syncDesktopPetVisibility(): void {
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
  }

  pushDesktopPetMessage(message: DesktopPetMessageEvent): void {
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
  }

  handlePetBubbleIdle(): void {
    if (this.configStore.get().desktopPetDisplayMode !== 'on_push') return;
    this.petPeekVisible = false;
    this.petWindow?.hide();
    this.emitDesktopPetState();
  }

  notifyPetWalletChanged(): void {
    safeSendToWindow(this.mainWindow, 'orbit:pet:walletChanged');
    safeSendToWindow(this.petWindow, 'orbit:pet:walletChanged');
  }

  setPetIgnoreMouseEvents(ignore: boolean): void {
    if (!this.petWindow || ignore === this.petIgnoreMouse) return;
    this.petWindow.setIgnoreMouseEvents(ignore, { forward: true });
    this.petIgnoreMouse = ignore;
  }

  // Legacy IPC callers must never move the transparent stage.
  startPetDrag(_cursor: FloatingPoint): void {}
  movePetDrag(_cursor: FloatingPoint): void {}
  endPetDrag(): void {}

  openMainToTab(tab: 'inbox' | 'settings'): void {
    this.showMainWindow();
    const win = this.mainWindow;
    const navigate = () => safeSendToWindow(win, 'orbit:pet:navigateMain', tab);
    if (this.mainWindowReady) navigate();
    else win?.once('ready-to-show', navigate);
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
      theme: this.currentTheme,
      visual: cfg.floatingBallVisual ?? 'companion',
      ballTheme: cfg.floatingBallTheme ?? 'auto',
      health: this.healthTimer.getSnapshot(),
    };
  }

  private emitFloatingState(): void {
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
    safeSendToWindow(this.mainWindow, 'orbit:system:healthReminderDue', event);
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

  setOfficialBallActive(active: boolean): void {
    if (this.officialBallActive === active) return;
    this.officialBallActive = active;
    if (!this.isQuitting) this.syncFloatingBallVisibility();
  }

  private shouldShowFloatingBall(): boolean {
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
  }

  syncFloatingBallVisibility(): void {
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
  }

  syncFloatingBallEnabled(enabled: boolean): void {
    if (enabled) {
      this.syncFloatingBallVisibility();
    } else {
      this.destroyFloatingBallWindow();
    }
  }

  ensureFloatingBallWindow(): void {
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
  }

  destroyFloatingBallWindow(): void {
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
