/**
 * 集中式窗口管理器与布局协调器（借鉴 VS Code WindowsMainService + AFFiNE WebContentsView + Ferdium 休眠机制）：
 * - 管理主工作台窗口（自适应 macOS hiddenInset / Windows titleBarOverlay）
 * - 管理内嵌 LecDoc 的 WebContentsView（共享登录会话、闲置休眠、域名白名单）
 * - 解决 Electron 经典痛点：渲染层打开 Cmd+K / Dialog / Sheet 时自动隐藏 WebContentsView 避免层级遮挡
 * - 预热 Stage 2 独立全机 SSO 授权浮窗，做到光标所在显示器 <50ms 居中弹出
 */
import { app, BrowserWindow, nativeTheme, screen, session, shell, WebContentsView } from 'electron';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CapsuleHealth } from '../capsules/capsuleHealth';
import type { CapsuleManager, CapsuleMount, CapsuleProgress } from '../capsules/capsuleManager';
import { DocHostMode } from '../../src/shared/business-enums';
import { getOrbitEndpoints } from '../../src/shared/env';
import type {
  ApproveChallengeEvent,
  BlogViewState,
  DocBounds,
  DocPageContext,
  DocViewState,
  ThemePreference,
} from '../../src/shared/ipc';
import { ORBIT_SHARED_PARTITION } from '../auth/authService';
import { buildDocThemeSyncScript, docPageSlug } from '../doc/docRoute';
import type { LocalDocHost } from '../doc/localDocHost';
import type { ConfigStore } from '../storage/configStore';
import type { LocalDB } from '../storage/localDb';
import { BlogBrowserView } from './blogView';
import { getAliveWindow, safeSendToWindow } from './safeSend';
import {
  centerOnDisplay,
  MIN_MAIN_HEIGHT,
  MIN_MAIN_WIDTH,
  resolveSafeWindowBounds,
} from './windowState';
import { type WindowManagerDocAuthOptions, type WindowHost } from './windowManager/types';
import { docAuthRepo, type DocAuthRepo } from './windowManager/docAuth';
import { docStateRepo, type DocStateRepo } from './windowManager/docState';
import { docLifecycleRepo, type DocLifecycleRepo } from './windowManager/docLifecycle';
import { docActionsRepo, type DocActionsRepo } from './windowManager/docActions';
import { mainWindowRepo, type MainWindowRepo } from './windowManager/mainWindow';

/** 拆分后的对外入口：实现位于 ./windowManager/*，对外 API 与行为保持兼容。 */
export class WindowManager {
  readonly blog: BlogBrowserView;
  mainWindow: BrowserWindow | null = null;
  mainWindowReady = false;
  manageOverlayReady = false;
  pendingOverlaySection: 'pet' | 'reminders' | null = null;
  approveWindow: BrowserWindow | null = null;
  docView: WebContentsView | null = null;
  docMount?: CapsuleMount;
  retiring?: { mount: CapsuleMount; wc?: Electron.WebContents; failed?: boolean };
  docQueue = Promise.resolve();
  docEpoch = 0;
  docReady = false;
  docOpening = false;
  docPreparing = false;
  docRecovery = false;
  /** 只有因缺少目标而阻塞的打开才随暂存完成继续，登录失败和内存不足须等用户重试。 */
  waitingForCapsule = false;
  docProgress?: CapsuleProgress;
  docAdmission?: ReturnType<CapsuleManager['admission']>;
  docFailure?: string;
  docStaged: string | null = null;
  docMessage?: string;
  docEditorBusy = false;
  docInnerOverlay = false;
  pendingReload?: { id: string; finish: (safe: boolean) => void };
  docActive = false;
  docOverlayHidden = false;
  docBounds: DocBounds = { x: 0, y: 0, width: 0, height: 0 };
  docLastAppliedBounds: DocBounds | null = null;
  docLastBorderRadius: number | null = null;
  docLastUrl: string;
  pendingDocUrl?: string;
  docTitle = 'LecDoc';
  docLoading = false;
  docHibernated = false;
  docAutoSsoAttempted = false;
  docOrbitBridgeAttempted = false;
  docOrbitBridgeInFlight = false;
  docSessionResetPending = false;
  docPageContext: DocPageContext | null = null;
  currentTheme: ThemePreference = 'system';
  hibernateTimer: NodeJS.Timeout | null = null;
  boundsSaveTimer: NodeJS.Timeout | null = null;
  isQuitting = false;
  recordingShortcut = false;
  onShortcutRecordingChanged?: (recording: boolean) => void;
  readonly docStateListeners = new Set<(state: DocViewState) => void>();


  constructor(
    public readonly configStore: ConfigStore,
    public readonly localDb: LocalDB,
    public readonly getScopeKey: () => string,
    public readonly isAuthenticated: () => boolean,
    public readonly preloadPath: string,
    public readonly docPreloadPath: string,
    public readonly localDocHost: LocalDocHost,
    public readonly rendererEntry: { devUrl?: string; htmlPath: string; iconPath?: string },
    public readonly approveInternalDocSignIn?: (challengeId: string) => Promise<boolean>,
    public readonly docAuthOptions?: WindowManagerDocAuthOptions,
    public readonly capsules?: CapsuleManager,
    public readonly capsuleHealth?: CapsuleHealth,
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
  }

  get isRecordingShortcut(): boolean { return this.recordingShortcut; }

  get hasDocDialog(): boolean { return this.docActive && this.docInnerOverlay; }

}

export interface WindowManager
  extends DocAuthRepo,
    DocStateRepo,
    DocLifecycleRepo,
    DocActionsRepo,
    MainWindowRepo {}

Object.assign(
  WindowManager.prototype,
  docAuthRepo,
  docStateRepo,
  docLifecycleRepo,
  docActionsRepo,
  mainWindowRepo,
);
