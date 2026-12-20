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

export const docLifecycleRepo = {
  ensureDocView(this: WindowHost, targetUrl?: string): void {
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
  },

  async drainDocMount(this: WindowHost): Promise<boolean> {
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
  },

  isDocLogin(this: WindowHost, url: string) {
    const parsed = URL.parse(url);
    return !!parsed && parsed.origin === this.getDocActiveOrigin() && /^\/login(\/|$)/.test(parsed.pathname);
  },

  isDocAuthorization(this: WindowHost, url: string) {
    const parsed = URL.parse(url);
    if (!parsed) return false;
    if (parsed.origin === new URL(getOrbitEndpoints().ssoEndpoint).origin) return true;
    return (parsed.origin === this.localDocHost.getLocalOrigin() || parsed.origin === getOrbitEndpoints().docWebUrl) &&
      /^\/api\/auth(\/|$)/.test(parsed.pathname);
  },

  isDocSignIn(this: WindowHost, url: string) {
    return this.isDocLogin(url) || this.isDocAuthorization(url);
  },

  syncDocNavigation(this: WindowHost, url: string) {
    if (this.docPageContext && (!this.isDocAppOrigin(url) || docPageSlug(url) !== this.docPageContext.pageSlug)) {
      this.docPageContext = null;
    }
    this.capsuleHealth?.setPaused('login', this.isDocLogin(url));
    this.capsuleHealth?.setPaused('authorization', this.isDocAuthorization(url) || !this.isDocAppOrigin(url));
    this.attachAndSyncDocBounds();
  },

  createOrNavigateDocView(this: WindowHost, targetUrl?: string): WebContentsView {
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
      if (event.defaultPrevented || this.docView !== view || input.type !== 'keyDown') return;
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
        // 同一页的锚点或查询参数变化不一定触发新上报。不同文档的上下文已由 syncDocNavigation 清除。
        if (this.docPageContext && wc.getURL() === currentUrl) this.recordDocVisit(currentUrl, this.docPageContext);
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
  },

  attachAndSyncDocBounds(this: WindowHost): void {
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
  },
};

export type DocLifecycleRepo = typeof docLifecycleRepo;
