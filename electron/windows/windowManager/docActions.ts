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

export const docActionsRepo = {
  clearHibernateTimer(this: WindowHost): void {
    if (this.hibernateTimer) {
      clearTimeout(this.hibernateTimer);
      this.hibernateTimer = null;
    }
  },

  cancelDocReload(this: WindowHost) {
    this.pendingReload?.finish(false);
  },

  confirmDocReload(this: WindowHost, requestId: string, safe: boolean) {
    const pending = this.pendingReload;
    if (pending?.id === requestId) pending.finish(safe);
  },

  currentDocPolicy(this: WindowHost) {
    try {
      const state = this.capsules?.getState().channel;
      if (state) return { sequence: state.highestPolicySeq, staged: state.stagedArtifactId };
    } catch {
      // 无法复核时保留编辑视图，不阻断登出或账号切换。
    }
  },

  requestSafeReload(this: WindowHost, reason: 'reload' | 'recovery' | 'hibernate'): Promise<boolean> {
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
  },

  scheduleHibernate(this: WindowHost): void {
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
  },

  destroyDocView(this: WindowHost, markHibernated: boolean, preserveUrl = true, rebuilding = false): void {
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
  },

  activateDoc(this: WindowHost, bounds: DocBounds, url?: string): DocViewState {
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
  },

  deactivateDoc(this: WindowHost): void {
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
  },

  setDocBounds(this: WindowHost, bounds: DocBounds): void {
    this.docBounds = bounds;
    this.attachAndSyncDocBounds();
  },

  setOverlayVisible(this: WindowHost, visible: boolean): void {
    if (visible !== this.docOverlayHidden) this.cancelDocReload();
    this.docOverlayHidden = visible;
    this.attachAndSyncDocBounds();
    this.blog.setOverlayVisible(visible);
    this.emitDocState();
  },

  activateBlog(this: WindowHost, bounds: DocBounds, url?: URL): BlogViewState {
    if (this.docActive) this.deactivateDoc();
    return this.blog.activate(bounds, url);
  },

  navigateDoc(this: WindowHost, url: string): void {
    if (!this.isAllowedDocUrl(url)) {
      void shell.openExternal(url);
      return;
    }
    if (this.docSessionResetPending) return;
    const mapped = this.localDocHost.toLocalUrl(url);
    this.ensureDocView(mapped);
  },

  docGoBack(this: WindowHost): void {
    if (this.docView && !this.docView.webContents.isDestroyed() && this.docView.webContents.navigationHistory.canGoBack()) {
      this.docView.webContents.navigationHistory.goBack();
    }
  },

  docGoForward(this: WindowHost): void {
    if (this.docView && !this.docView.webContents.isDestroyed() && this.docView.webContents.navigationHistory.canGoForward()) {
      this.docView.webContents.navigationHistory.goForward();
    }
  },

  rebuildDocView(this: WindowHost, reason: 'reload' | 'recovery') {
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
  },

  async docReload(this: WindowHost): Promise<void> {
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
  },

  openDocExternal(this: WindowHost): void {
    if (this.capsules && (this.docRecovery || !this.docView)) {
      if (!this.docRecovery || !this.capsules.admission()?.remoteAllowed) return;
      const url = this.getDocState().url;
      const doc = getOrbitEndpoints().docWebUrl;
      void shell.openExternal(URL.parse(url)?.origin === doc ? url : doc);
      return;
    }
    void shell.openExternal(this.getDocState().url);
  },
};

export type DocActionsRepo = typeof docActionsRepo;
