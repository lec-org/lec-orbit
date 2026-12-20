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

export const docAuthRepo = {
  getDocActiveOrigin(this: WindowHost): string {
    return this.localDocHost.getLocalOrigin() || getOrbitEndpoints().docWebUrl;
  },

  isDocAppOrigin(this: WindowHost, url: string): boolean {
    const origin = URL.parse(url)?.origin;
    return origin === this.getDocActiveOrigin();
  },

  updateDocPageContext(this: WindowHost, ctx: DocPageContext | null): void {
    if (ctx) {
      const wc = this.docView?.webContents;
      if (!wc || wc.isDestroyed() || this.docSessionResetPending) return;
      // SPA 切页时 did-stop-loading 可能已经拿到新地址，但窗口标题仍属于上一篇。
      // 只在 LecDoc 返回的页面标识与当前主框架一致时，将标题和链接一起写入。
      const url = wc.getURL();
      if (!ctx.pageSlug || !this.isDocAppOrigin(url) || docPageSlug(url) !== ctx.pageSlug) return;
      this.recordDocVisit(url, ctx);
    }
    this.docPageContext = ctx;
    this.emitDocState();
  },

  recordDocVisit(this: WindowHost, url: string, ctx: DocPageContext): void {
    if (!ctx.pageTitle?.trim()) return;
    try {
      this.localDb.recordDocVisit(this.getScopeKey(), this.localDocHost.toCanonicalUrl(url), ctx.pageTitle);
    } catch (error) {
      console.warn('[Orbit] 无法保存最近文档', error);
    }
  },

  onAuthSessionUpdated(this: WindowHost, authenticated: boolean): void {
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
  },

  resetDocSession(this: WindowHost): Promise<void> {
    this.docSessionResetPending = true;
    this.capsuleHealth?.newOpening();
    this.docFailure = undefined;
    const drained = this.localDocHost.invalidateSessionCookies();
    this.docLastUrl = getOrbitEndpoints().docWebUrl;
    this.docTitle = 'LecDoc';
    this.docPageContext = null;
    this.destroyDocView(false, false);
    return drained;
  },

  async maybeAutoBridgeDocSignIn(this: WindowHost, wc: Electron.WebContents, currentUrl: string): Promise<boolean> {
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
  },
};

export type DocAuthRepo = typeof docAuthRepo;
