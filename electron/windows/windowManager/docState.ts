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

export const docStateRepo = {
  isAllowedDocUrl(this: WindowHost, rawUrl: string): boolean {
    try {
      const target = new URL(rawUrl);
      if (target.protocol !== 'https:' && target.protocol !== 'http:') return false;
      const localOrigin = this.localDocHost.getLocalOrigin();
      if (localOrigin && target.origin === localOrigin) return true;
      return getOrbitEndpoints().allowedOrigins.some((origin) => target.origin === origin);
    } catch {
      return false;
    }
  },

  acceptsMainFrame(this: WindowHost, event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
    const wc = this.getMainWindow()?.webContents;
    if (!wc || wc.isDestroyed() || event.sender !== wc) return false;
    const frame = event.senderFrame;
    return !!frame && frame === wc.mainFrame;
  },

  acceptsDocBridge(this: WindowHost, event: Electron.IpcMainEvent, boot: unknown, payload: unknown): boolean {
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
  },

  reportDocBoot(this: WindowHost, attemptId: string, ready: boolean, reason?: string) {
    if (this.docMount?.boot.attemptId !== attemptId || this.docMount.draining || this.docRecovery) return;
    if (this.capsuleHealth) {
      if (ready) this.capsuleHealth.reportReady({ attemptId });
      else this.capsuleHealth.reportBootFailed({ attemptId, reason });
      return;
    }
    if (!ready) return this.showDocRecovery('云文档启动失败，请重试');
    this.presentDoc();
  },

  presentDoc(this: WindowHost) {
    this.docReady = true;
    this.docPreparing = false;
    this.attachAndSyncDocBounds();
    this.emitDocState();
  },

  handleDocFailure(this: WindowHost, message: string, restore: boolean, gone: boolean) {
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
  },

  reportDocEditorState(this: WindowHost, busy: boolean) {
    this.docEditorBusy = busy;
  },

  reportDocOverlay(this: WindowHost, visible: boolean) {
    // 文档自身浮层属于编辑视图，不能套用宿主遮挡逻辑。
    if (this.docInnerOverlay !== visible) this.cancelDocReload();
    this.docInnerOverlay = visible;
  },

  checkCapsuleUpdate(this: WindowHost) {
    return this.capsules?.checkForUpdate();
  },

  syncCapsuleState(this: WindowHost) {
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
  },

  showDocRecovery(this: WindowHost, message: string, waitingForCapsule = false) {
    this.waitingForCapsule = waitingForCapsule;
    this.docPreparing = false;
    this.docRecovery = true;
    this.docAdmission = this.capsules?.admission?.();
    this.docMessage = message;
    this.attachAndSyncDocBounds();
    this.emitDocState();
  },

  emitDocState(this: WindowHost): void {
    const state = this.getDocState();
    for (const listener of this.docStateListeners) {
      listener(state);
    }
  },

  getDocState(this: WindowHost): DocViewState {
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
  },

  onDocStateChanged(this: WindowHost, listener: (state: DocViewState) => void): () => void {
    this.docStateListeners.add(listener);
    return () => this.docStateListeners.delete(listener);
  },
};

export type DocStateRepo = typeof docStateRepo;
