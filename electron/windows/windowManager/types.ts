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
  ThemePreference,
} from '../../../src/shared/ipc';
import { ORBIT_SHARED_PARTITION } from '../../auth/authService';
import { buildDocThemeSyncScript, docPageSlug } from '../../doc/docRoute';
import type { LocalDocHost } from '../../doc/localDocHost';
import type { ConfigStore } from '../../storage/configStore';
import type { DocActionsRepo } from './docActions';
import type { DocAuthRepo } from './docAuth';
import type { DocLifecycleRepo } from './docLifecycle';
import type { DocStateRepo } from './docState';
import type { MainWindowRepo } from './mainWindow';
import type { LocalDB } from '../../storage/localDb';
import { BlogBrowserView } from '../blogView';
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

export interface WindowHost
  extends DocActionsRepo,
    DocAuthRepo,
    DocLifecycleRepo,
    DocStateRepo,
    MainWindowRepo {
  blog: BlogBrowserView;
  mainWindow: BrowserWindow | null;
  mainWindowReady: boolean;
  manageOverlayReady: boolean;
  pendingOverlaySection: 'pet' | 'reminders' | null;
  approveWindow: BrowserWindow | null;
  docView: WebContentsView | null;
  docMount?: CapsuleMount;
  retiring?: { mount: CapsuleMount; wc?: Electron.WebContents; failed?: boolean };
  docQueue: Promise<void>;
  docEpoch: number;
  docReady: boolean;
  docOpening: boolean;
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
  recordingShortcut: boolean;
  onShortcutRecordingChanged?: (recording: boolean) => void;
  docStateListeners: Set<(state: DocViewState) => void>;
  requestSafeReload(reason: 'reload' | 'recovery' | 'hibernate'): Promise<boolean>;
  readonly configStore: ConfigStore;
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
}
