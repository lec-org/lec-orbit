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
import type { DocActionsRepo } from './docActions';
import type { DocAuthRepo } from './docAuth';
import type { DocLifecycleRepo } from './docLifecycle';
import type { DocStateRepo } from './docState';
import type { FloatingStateRepo } from './floatingState';
import type { FloatingWindowRepo } from './floatingWindow';
import type { MainWindowRepo } from './mainWindow';
import type { PetRepo } from './pet';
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

export interface WindowManagerDocAuthOptions {
  getSharedSession: () => Electron.Session;
  canAutoBridgeDocSignIn: () => boolean;
}

/** 浮窗尚未收到当前登录账号的考勤快照时使用的状态。 */
export const EMPTY_FLOATING_PUNCH_SUMMARY: Readonly<TrayPunchSummary> = {
  checkedIn: false,
  elapsedSeconds: 0,
  todaySeconds: 0,
  weekTargetSeconds: DEFAULT_WEEK_TARGET_SECONDS,
  networkAllowed: true,
  authenticated: false,
  statusLabel: '未打卡',
};

export interface WindowHost
  extends DocActionsRepo,
    DocAuthRepo,
    DocLifecycleRepo,
    DocStateRepo,
    FloatingStateRepo,
    FloatingWindowRepo,
    MainWindowRepo,
    PetRepo {
  blog: BlogBrowserView;
  mainWindow: BrowserWindow | null;
  mainWindowReady: boolean;
  approveWindow: BrowserWindow | null;
  petManager?: PetPackManager;
  petWindow: BrowserWindow | null;
  petReady: boolean;
  petIgnoreMouse: boolean;
  petCursorTimer?: ReturnType<typeof setInterval>;
  petPeekVisible: boolean;
  petPendingMessages: DesktopPetMessageEvent[];
  floatingWindow: BrowserWindow | null;
  floatingExpanded: boolean;
  floatingDockEdge: FloatingBallDockEdge | null;
  floatingTucked: boolean;
  floatingExpandedAt: number;
  floatingPreExpandOrigin: FloatingPoint | null;
  floatingBoundsAnimTimer: NodeJS.Timeout | null;
  floatingBoundsAnimTarget: FloatingRect | null;
  floatingIgnoreMouse: boolean;
  floatingDragOffset: FloatingDragOffset | null;
  cursorGazeTimer: NodeJS.Timeout | null;
  lastGazeDelta: { dx: number; dy: number } | null;
  healthTimer: HealthReminderTimer;
  floatingSummarySyncedAt: number;
  floatingSummary: TrayPunchSummary;
  docView: WebContentsView | null;
  docMount?: CapsuleMount;
  retiring?: { mount: CapsuleMount; wc?: Electron.WebContents; failed?: boolean };
  docQueue: Promise<void>;
  docEpoch: number;
  docReady: boolean;
  docPreparing: boolean;
  docRecovery: boolean;
  waitingForCapsule: boolean;
  docProgress?: CapsuleProgress;
  docAdmission?: ReturnType<CapsuleManager['admission']>;
  docFailure?: string;
  docStaged: string | null;
  docMessage?: string;
  docEditorBusy: boolean;
  docInnerOverlay: boolean;
  pendingReload?: { id: string; finish: (safe: boolean) => void };
  docActive: boolean;
  docOverlayHidden: boolean;
  docBounds: DocBounds;
  docLastAppliedBounds: DocBounds | null;
  docLastBorderRadius: number | null;
  docLastUrl: string;
  pendingDocUrl?: string;
  docTitle: string;
  docLoading: boolean;
  docHibernated: boolean;
  docAutoSsoAttempted: boolean;
  docOrbitBridgeAttempted: boolean;
  docOrbitBridgeInFlight: boolean;
  docSessionResetPending: boolean;
  docPageContext: DocPageContext | null;
  currentTheme: ThemePreference;
  hibernateTimer: NodeJS.Timeout | null;
  boundsSaveTimer: NodeJS.Timeout | null;
  isQuitting: boolean;
  officialBallActive: boolean;
  recordingShortcut: boolean;
  onShortcutRecordingChanged?: (recording: boolean) => void;
  docStateListeners: Set<(state: DocViewState) => void>;
  requestSafeReload(reason: 'reload' | 'recovery' | 'hibernate'): Promise<boolean>;
  readonly configStore: ConfigStore;
  readonly petPacks: PetPackManager;
  readonly localDb: LocalDB;
  readonly getScopeKey: () => string;
  readonly isAuthenticated: () => boolean;
  readonly preloadPath: string;
  readonly docPreloadPath: string;
  readonly localDocHost: LocalDocHost;
  readonly rendererEntry: { devUrl?: string; htmlPath: string; iconPath?: string };
  readonly approveInternalDocSignIn?: (challengeId: string) => Promise<boolean>;
  readonly docAuthOptions?: WindowManagerDocAuthOptions;
  readonly capsules?: CapsuleManager;
  readonly capsuleHealth?: CapsuleHealth;
  readonly onFloatingState?: (state: FloatingBallState) => void;
}
