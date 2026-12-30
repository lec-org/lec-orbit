import { MiniAppInstallStage, MiniAppKind } from '../../../src/shared/business-enums';
import type { MiniAppPermissionScope } from '../../../src/shared/miniapp';
import type { FloatingPunchService } from '../../extensions/floatingPunchService';
import type { TrayPunchSummary, QuickPunchRequest, FloatingPunchResult } from '../../../src/shared/ipc';
import { MiniAppReminderScheduler } from '../../reminders/miniAppReminderScheduler';
import type { createOverlay } from '../overlay';
import { WorkspaceDisplayMode } from '../../../src/shared/business-enums';
import type { ExtensionDescriptor } from '../../../src/shared/extension';
import { petHostPrivilegedSchemes } from '../../extensions/petHost';
/**
 * Orbit 工坊三态无损容器管理器（MiniAppContainerManager）：
 * - 独立会话分区：每个应用运行在 `persist:orbit-app-<appId>`，绝不共享 Orbit 主认证 Cookie
 * - 引擎级协议宿主：`orbit-app://<appId>/...` 自动处理 Unity `.br/.gz`、Godot 4 `SharedArrayBuffer` (COOP/COEP) 与 Cocos WebGL
 * - 三态无损切换：`sidepanel`（右侧伴随栏）↔ `workspace`（主区全幅）↔ `standalone`（独立窗口）
 *   基于 Electron 40 `WebContentsView` 跨窗迁宿（removeChildView -> addChildView），切换时零刷新、零进度丢失
 * - 基于 `event.sender.id` 的强隔离 SDK IPC 路由（防跨应用伪造 appId）
 */
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Notification,
  nativeTheme,
  protocol,
  session,
  shell,
  WebContentsView,
  type MessageBoxOptions,
} from 'electron';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { getOrbitEndpoints } from '../../../src/shared/env';
import type { AuthState, ThemePreference } from '../../../src/shared/ipc';
import {
  MINIAPP_ECONOMY_LIMITS,
  MINIAPP_INSTALL_CANCELLED_MESSAGE,
  MiniAppDisplayModeSchema,
  MiniAppSpendInputSchema,
  MiniAppTipInputSchema,
  MiniAppWagerCreateInputSchema,
  OrbitAppManifestSchema,
  type InstalledMiniAppRecord,
  type MiniAppBounds,
  type MiniAppDisplayMode,
  type MiniAppInstallProgress,
  type MiniAppLaunchDevUrlInput,
  type MiniAppLaunchInput,
  type MiniAppLaunchLocalDirInput,
  type MiniAppLaunchRoomContext,
  type MiniAppLaunchSource,
  type MiniAppRuntimeSnapshot,
  type OrbitAppManifest,
  type RunningMiniAppState,
} from '../../../src/shared/miniapp';
import type { LocalDB } from '../../storage/localDb';
import { safeSendToWindow } from '../../windows/safeSend';
import type { MiniAppPackageManager } from '../packageManager';
import {
  buildContainerSecurityHeaders,
  resolveAssetHeaders,
  resolveSafeBundleFile,
} from '../protocolHeaders';
import type { LocalDirWatcherHandle } from '../localDirWatcher';
import type { LaunchRepo } from './launch';
import type { LifecycleRepo } from './lifecycle';
import type { MountRepo } from './mount';
import type { RuntimeRepo } from './runtime';
import type { SdkRepo } from './sdk';

export const MINIAPP_PROTOCOL_SCHEME = 'orbit-app';
export const STANDALONE_HEADER_HEIGHT = 38;

// Keep local skins and preferences across updates without sharing a browser profile across accounts.
export function overlayPartition(appId: string, scope: string) {
  return 'persist:orbit-overlay-' + appId + '-' + createHash('sha256').update(scope).digest('hex');
}

/** 必须在 app.whenReady() 之前调用，将 orbit-app:// 注册为安全标准协议以启用 WebGL/WASM/Fetch/SharedArrayBuffer。 */
export function registerMiniAppProtocolScheme(): void {
  protocol.registerSchemesAsPrivileged([
    ...petHostPrivilegedSchemes(),
    {
      scheme: MINIAPP_PROTOCOL_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        allowServiceWorkers: true,
      },
    },
  ]);
}

export interface ActiveProtocolTarget {
  rootDir: string;
  manifest: OrbitAppManifest;
}

export interface RunningMiniAppInstance {
  floating?: FloatingPunchService;
  overlayOwner?: { subject: string; session: number };
  overlayDispatch?: ReturnType<typeof createOverlay>['dispatch'];
  appId: string;
  manifest: OrbitAppManifest;
  extension: ExtensionDescriptor;
  /** 挂载时所属账号的 scopeKey，能力裁决要求与当前账号一致。 */
  grantScopeKey: string;
  /** 最近一次从 localDb 加载的授权快照；敏感能力实时裁决仍以 localDb 当前记录为准。 */
  grantedScopes: MiniAppPermissionScope[];
  source: MiniAppLaunchSource;
  bundleSha256?: string;
  mode: MiniAppDisplayMode;
  sidepanelWidth: number;
  iconUrl?: string;
  devUrl?: string;
  localDir?: string;
  localWatcher?: LocalDirWatcherHandle;
  view: WebContentsView;
  standaloneWindow: BrowserWindow | null;
  loading: boolean;
  error?: string;
  startedAt: number;
  presenceTimer?: ReturnType<typeof setInterval>;
  /** 通过组队邀请直达房间时的上下文（用于冷启动拉取及热进房推送）。 */
  launchRoom?: MiniAppLaunchRoomContext;
  /** JS 侧缓存的上次应用到主窗的 bounds 与圆角，避免 Windows 125%/150% DPI 下 getBounds() 舍入差异导致重复 setBounds。 */
  lastAppliedBounds?: MiniAppBounds | null;
  lastBorderRadius?: number | null;
}

export interface ContainerManagerDeps {
  packageManager: MiniAppPackageManager;
  localDb: LocalDB;
  getScopeKey: () => string;
  getFloatingState: () => TrayPunchSummary;
  submitPunch: (action: QuickPunchRequest['action']) => Promise<FloatingPunchResult> | FloatingPunchResult;
  getAuthState: () => AuthState;
  getOrbitApiToken: () => Promise<string | null>;
  getMainWindow: () => BrowserWindow | null;
  showMainWindow: () => void;
  mainPreloadPath: string;
  miniAppPreloadPath: string;
  getLegacyConfig: () => import('../../../src/shared/ipc').OrbitConfig;
  notifyPetWalletChanged: () => void;
  rendererEntry: { devUrl?: string; htmlPath: string; iconPath?: string };
  /** 可选注入 local-dir 监听器工厂（测试或定制监听实现），默认使用真实 fs.watch。 */
  createLocalDirWatcher?: (dirPath: string, onChange: () => void) => LocalDirWatcherHandle;
  onToastRequested: (payload: {
    appId: string;
    appName: string;
    message: string;
    tone?: 'info' | 'success' | 'warning' | 'error';
  }) => void;
}

export function isLocalhostDevUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  } catch {
    return false;
  }
}

export interface ContainerHost
  extends RuntimeRepo,
    LaunchRepo,
    MountRepo,
    LifecycleRepo,
    SdkRepo {
  instances: Map<string, RunningMiniAppInstance>;
  overlayChecks: Map<string, AbortController>;
  overlayInstalls: Map<string, symbol>;
  overlaySession: number;
  activeInstallProgress: Map<string, MiniAppInstallProgress>;
  webContentsToAppId: Map<number, string>;
  protocolTargets: Map<string, ActiveProtocolTarget>;
  registeredSessions: Set<string>;
  devHeaderSessions: Set<string>;
  disabledExtensions: Set<string>;
  runtimeListeners: Set<(snapshot: MiniAppRuntimeSnapshot) => void>;
  closingForReparent: WeakSet<BrowserWindow>;
  sidepanelBounds: MiniAppBounds;
  workspaceBounds: MiniAppBounds;
  overlayHidden: boolean;
  currentTheme: ThemePreference;
  sdkIpcRegistered: boolean;
  currentUser: () => string | null;
  reminders: MiniAppReminderScheduler;
  readonly deps: ContainerManagerDeps;
  ownsOverlay(inst: RunningMiniAppInstance): boolean;
  hasInstanceCapability(inst: RunningMiniAppInstance, scope: MiniAppPermissionScope): boolean;
  extensionKnownDisabled(appId: string): boolean;
  rememberExtensionEnabled(appId: string, enabled: boolean): void;
  resolveEffectiveTheme(): 'light' | 'dark';
  emitRuntimeChanged(): void;
  syncMainWindowHostedViews(): void;
  close(appId: string): void;
  switchMode(appId: string, mode: MiniAppDisplayMode): RunningMiniAppState | null;
  toState(inst: RunningMiniAppInstance): RunningMiniAppState;
  getRuntimeSnapshot(): MiniAppRuntimeSnapshot;
}
