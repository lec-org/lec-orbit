// AUTO-GENERATED from b221f42:src/shared/miniapp.ts by scripts/materialize-legacy.mjs
// 固定旧实现依赖（legacy oracle）；拆分验收通过后请删除本文件。
import { MiniAppInstallStage, MiniAppKind, MiniAppPublicationState } from './business-enums';
import { AppReviewState, WorkspaceDisplayMode } from './business-enums';
/** Orbit 工坊（小程序 + 小游戏容器）共享协议、Manifest 校验与运行态类型定义。 */
import { z } from 'zod';

export const MiniAppTypeSchema = z.enum(['miniapp', 'minigame']);
export type MiniAppType = z.infer<typeof MiniAppTypeSchema>;

export const MiniAppEngineSchema = z.enum(['web', 'cocos', 'unity', 'godot', 'other']);
export type MiniAppEngine = z.infer<typeof MiniAppEngineSchema>;

export const MiniAppDisplayModeSchema = z.enum(['sidepanel', 'workspace', 'standalone', 'overlay']);
export type MiniAppDisplayMode = z.infer<typeof MiniAppDisplayModeSchema>;

export const MiniAppIsolationPolicySchema = z.enum(['credentialless', 'require-corp']);
export type MiniAppIsolationPolicy = z.infer<typeof MiniAppIsolationPolicySchema>;

export const MiniAppPermissionScopeSchema = z.enum([
  'user.profile',
  'storage.cloud',
  'clipboard',
  'economy.read',
  'economy.wager.coin',
  'economy.wager.punch',
  'economy.tip',
  'economy.spend',
  'cloud.functions',
  'realtime.room',
  'window.overlay',
  'attendance.punch',
  'pet.feed',
  'events.bot',
  'reminders.schedule',
]);
export type MiniAppPermissionScope = z.infer<typeof MiniAppPermissionScopeSchema>;

/** 极简双资产枚举：coin（乐币）与 punch_minutes（本周打卡时长）。 */
export const MiniAppEconomyAssetSchema = z.enum(['coin', 'punch_minutes']);
export type MiniAppEconomyAsset = z.infer<typeof MiniAppEconomyAssetSchema>;

export const MINIAPP_ECONOMY_LIMITS: Record<MiniAppEconomyAsset, number> = {
  coin: 50,
  punch_minutes: 30,
};

export const MiniAppWagerCreateInputSchema = z.object({
  asset: MiniAppEconomyAssetSchema,
  amount: z.number().int().min(1).max(60),
  matchId: z.string().trim().min(1).max(64),
  opponentUserId: z.string().trim().min(1).max(64).optional(),
  title: z.string().trim().min(1).max(64),
  acceptTimeoutSeconds: z.number().int().min(60).max(7200).optional(),
});
export type MiniAppWagerCreateInput = z.infer<typeof MiniAppWagerCreateInputSchema>;

export const MiniAppTipInputSchema = z.object({
  toUserId: z.string().trim().min(1).max(64),
  amount: z.number().int().min(1).max(50),
  note: z.string().trim().min(1).max(120),
});
export type MiniAppTipInput = z.infer<typeof MiniAppTipInputSchema>;

/** 工坊应用内乐币消费销毁输入（纯销毁不涉及 P2P 互转，仅做防 PG INT 溢出边界校验，余额与权限由服务端仲裁）。 */
export const MiniAppSpendInputSchema = z.object({
  amount: z.number().int().min(1).max(100_000),
  title: z.string().trim().min(1).max(120),
  itemId: z.string().trim().min(1).max(64).optional(),
  idempotencyKey: z.string().uuid().optional(),
});
export type MiniAppSpendInput = z.infer<typeof MiniAppSpendInputSchema>;

export const MiniAppIdSchema = z
  .string()
  .trim()
  .min(2, '应用 ID 至少 2 个字符')
  .max(64, '应用 ID 最长 64 个字符')
  .regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/, '应用 ID 仅允许小写字母、数字与短横线');

export const MiniAppWindowConfigSchema = z
  .object({
    defaultMode: MiniAppDisplayModeSchema.default(WorkspaceDisplayMode.Workspace),
    supportedModes: z
      .array(MiniAppDisplayModeSchema)
      .min(1)
      .default([WorkspaceDisplayMode.Sidepanel, WorkspaceDisplayMode.Workspace, WorkspaceDisplayMode.Standalone]),
    sidepanelWidth: z.number().int().min(320).max(640).default(400),
    width: z.number().int().min(48).max(2560).default(1120),
    height: z.number().int().min(48).max(1600).default(720),
    resizable: z.boolean().default(true),
    aspectRatio: z.string().max(16).optional(),
    allowFullscreen: z.boolean().default(true),
  })
  .default({
    defaultMode: WorkspaceDisplayMode.Workspace,
    supportedModes: [WorkspaceDisplayMode.Sidepanel, WorkspaceDisplayMode.Workspace, WorkspaceDisplayMode.Standalone],
    sidepanelWidth: 400,
    width: 1120,
    height: 720,
    resizable: true,
    allowFullscreen: true,
  })
  .refine(w => w.supportedModes.includes('overlay') || w.defaultMode === 'overlay'
    ? w.defaultMode === 'overlay' && w.supportedModes.length === 1 && w.supportedModes[0] === 'overlay'
      && w.width <= 640 && w.height <= 640
    : w.width >= 360 && w.height >= 480, '悬浮窗须独占窗口模式且宽高在 48–640 之间，普通窗口至少 360×480');

export const MiniAppRuntimeConfigSchema = z
  .object({
    /** 是否启用 COOP/COEP 跨源隔离以支持 SharedArrayBuffer（Godot 4 多线程 / Unity Threads 必需）。 */
    crossOriginIsolated: z.boolean().default(false),
    isolationPolicy: MiniAppIsolationPolicySchema.default('credentialless'),
    pointerLock: z.boolean().default(false),
    gamepad: z.boolean().default(true),
    minOrbitVersion: z.string().max(32).optional(),
  })
  .default({
    crossOriginIsolated: false,
    isolationPolicy: 'credentialless',
    pointerLock: false,
    gamepad: true,
  });

export const MiniAppPermissionsSchema = z
  .object({
    scopes: z.array(MiniAppPermissionScopeSchema).default(['user.profile', 'storage.cloud']),
    networkDomains: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(128)
          .refine((d) => !d.includes(' ') && !d.includes(';'), '域名格式非法'),
      )
      .max(16)
      .default([]),
  })
  .default({
    scopes: ['user.profile', 'storage.cloud'],
    networkDomains: [],
  });

export const MiniAppFunctionsConfigSchema = z.object({
  dir: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((v) => !v.startsWith('/') && !v.includes('..'), '云函数目录不能包含绝对路径或 ..')
    .default('functions'),
  timeoutMs: z.number().int().min(1000).max(60000).default(5000),
  allowStreaming: z.boolean().default(false),
  routes: z
    .array(
      z
        .string()
        .trim()
        .regex(/^[a-zA-Z0-9_-]{1,48}$/, '云函数路由名仅允许字母、数字、下划线与短横线'),
    )
    .min(1)
    .max(16),
});
export type MiniAppFunctionsConfig = z.infer<typeof MiniAppFunctionsConfigSchema>;

export const OrbitAppManifestSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  id: MiniAppIdSchema,
  name: z.string().trim().min(1, '应用名称不能为空').max(48, '应用名称最长 48 字'),
  version: z
    .string()
    .trim()
    .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, '版本号需符合 SemVer（如 1.0.0）'),
  type: MiniAppTypeSchema.default(MiniAppKind.Miniapp),
  engine: MiniAppEngineSchema.default('web'),
  entry: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((v) => !v.startsWith('/') && !v.includes('..'), '入口路径不能包含绝对路径或 ..')
    .default('index.html'),
  icon: z
    .string()
    .trim()
    .max(200)
    .refine((v) => !v.startsWith('/') && !v.includes('..'), '图标路径非法')
    .optional(),
  description: z.string().trim().max(400).default(''),
  tags: z.array(z.string().trim().min(1).max(24)).max(8).default([]),
  window: MiniAppWindowConfigSchema,
  runtime: MiniAppRuntimeConfigSchema,
  permissions: MiniAppPermissionsSchema,
  functions: MiniAppFunctionsConfigSchema.optional(),
})
  .refine(m => !m.permissions.scopes.includes('attendance.punch') || (m.id === 'orbit-floating-ball' && m.window.defaultMode === 'overlay'), '无权申请 attendance.punch')
  .refine(m => !m.permissions.scopes.includes('events.bot') || (m.id === 'orbit-desktop-pet' && m.window.defaultMode === 'overlay'), '无权申请 events.bot')
  .refine(m => !m.permissions.scopes.includes('pet.feed') || (m.id === 'orbit-desktop-pet' && m.window.defaultMode === 'overlay'), '无权申请 pet.feed')
  .refine(m => !m.permissions.scopes.includes('reminders.schedule') || (m.id === 'orbit-floating-ball' && m.window.defaultMode === 'overlay'), '无权申请 reminders.schedule')
  .refine(m => m.window.defaultMode === 'overlay'
  ? ['orbit-desktop-pet', 'orbit-floating-ball'].includes(m.id) && m.permissions.scopes.includes('window.overlay')
  : !m.permissions.scopes.includes('window.overlay'), '仅官方悬浮应用可声明 window.overlay');
export type OrbitAppManifest = z.infer<typeof OrbitAppManifestSchema>;

export type MiniAppLaunchSource = 'builtin' | 'installed' | 'local-dir' | 'dev-url';

export interface RunningMiniAppState {
  appId: string;
  name: string;
  type: MiniAppType;
  engine: MiniAppEngine;
  version: string;
  mode: MiniAppDisplayMode;
  supportedModes: MiniAppDisplayMode[];
  sidepanelWidth: number;
  source: MiniAppLaunchSource;
  bundleSha256?: string;
  crossOriginIsolated: boolean;
  loading: boolean;
  error?: string;
  overlayHidden: boolean;
  iconUrl?: string;
  devUrl?: string;
  localDir?: string;
}

export interface MiniAppRuntimeSnapshot {
  apps: RunningMiniAppState[];
}

export interface MiniAppUserPref {
  appId: string;
  preferredMode?: MiniAppDisplayMode;
  sidepanelWidth?: number;
  pinned?: boolean;
  grantedScopes?: MiniAppPermissionScope[];
  lastOpenedAt?: number;
}

export interface InstalledMiniAppRecord {
  appId: string;
  version: string;
  sha256: string;
  sizeBytes: number;
  installDir: string;
  manifest: OrbitAppManifest;
  installedAt: number;
  lastOpenedAt: number;
}

export const MINIAPP_INSTALL_CANCELLED_MESSAGE = '已中止加载';

export interface MiniAppInstallProgress {
  appId: string;
  version: string;
  stage: `${MiniAppInstallStage}`;
  percent: number | null;
  receivedBytes?: number;
  totalBytes?: number;
  speedBytesPerSec?: number;
  extractedFiles?: number;
  totalFiles?: number;
  message?: string;
}

export interface MiniAppBuiltinItem {
  appId: string;
  manifest: OrbitAppManifest;
  dirPath: string;
  badgeText?: string;
}

export interface MiniAppBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MiniAppBoundsSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  width: z.number().int().min(0),
  height: z.number().int().min(0),
});

export const MiniAppLaunchRoomContextSchema = z.object({
  inviteId: z.string().trim().min(1).max(64),
  appId: MiniAppIdSchema,
  roomId: z.string().trim().min(1).max(128),
  roomName: z.string().trim().max(64).optional(),
  mode: MiniAppDisplayModeSchema.optional(),
  message: z.string().trim().max(140).optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
  inviter: z.object({
    userId: z.string().trim().min(1).max(64),
    username: z.string().trim().max(64).optional(),
    displayName: z.string().trim().min(1).max(64),
    avatar: z.string().max(1024).optional(),
  }),
  acceptedAt: z.string().min(1).max(64),
});
export type MiniAppLaunchRoomContext = z.infer<typeof MiniAppLaunchRoomContextSchema>;

function isSafeHttpBundleUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

export const HubLaunchSchema = z.object({
  appId: MiniAppIdSchema,
  mode: MiniAppDisplayModeSchema.optional(),
  remoteBundle: z
    .object({
      version: z.string().min(1).max(64),
      sourceType: z.enum(['rustfs', 'github']).optional(),
      bundleUrl: z.string().url().refine(isSafeHttpBundleUrl, '仅允许不含凭据的 HTTP(S) 地址'),
      mirrorBundleUrl: z
        .string()
        .url()
        .refine(isSafeHttpBundleUrl, '仅允许不含凭据的 HTTP(S) 地址')
        .optional(),
      bundleSha256: z.string().max(128).default(''),
      bundleSize: z.number().int().min(0).optional(),
      manifest: OrbitAppManifestSchema.optional(),
      iconUrl: z.string().optional(),
    })
    .optional(),
  launchRoom: MiniAppLaunchRoomContextSchema.optional(),
});

export interface MiniAppLaunchInput {
  appId: string;
  mode?: MiniAppDisplayMode;
  /** 若需先下载并缓存线上包，传入最新版本信息。 */
  remoteBundle?: {
    version: string;
    sourceType?: 'rustfs' | 'github';
    bundleUrl: string;
    mirrorBundleUrl?: string;
    bundleSha256: string;
    bundleSize?: number;
    manifest?: OrbitAppManifest;
    iconUrl?: string;
  };
  /** 通过组队邀请直达房间时透传的房间上下文，供容器冷启动/热进房派发。 */
  launchRoom?: MiniAppLaunchRoomContext;
}

export interface MiniAppLaunchLocalDirInput {
  dirPath: string;
  mode?: MiniAppDisplayMode;
}

export interface MiniAppLaunchDevUrlInput {
  appId: string;
  name: string;
  url: string;
  type?: MiniAppType;
  engine?: MiniAppEngine;
  mode?: MiniAppDisplayMode;
  crossOriginIsolated?: boolean;
}

/** 服务端工坊接口 DTO（与 lec-orbit-server JSON 结构一致）。 */
export interface MiniAppVersionItem {
  id: string;
  appId: string;
  version: string;
  channel: 'preview' | 'release';
  status: `${AppReviewState}`;
  sourceType: 'rustfs' | 'github';
  bundleUrl: string;
  mirrorBundleUrl?: string;
  bundleSha256: string;
  bundleSize: number;
  iconUrl?: string;
  manifest: OrbitAppManifest;
  changelog: string;
  uploaderId: string;
  reviewerId?: string;
  reviewNote?: string;
  createdAt: string;
  reviewedAt?: string;
}

export interface MiniAppCatalogItem {
  id: string;
  name: string;
  type: MiniAppType;
  engine: MiniAppEngine;
  description: string;
  iconUrl: string;
  tags: string[];
  ownerId: string;
  ownerName: string;
  ownerAvatar: string;
  status: `${MiniAppPublicationState}`;
  featuredRank: number;
  playCount: number;
  uniquePlayers?: number;
  avgRating?: number | null;
  ratingCount?: number;
  myRatingChances?: number;
  myRatingScore?: number | null;
  activePlayerCount?: number;
  activeVersion?: MiniAppVersionItem | null;
  latestVersion?: MiniAppVersionItem | null;
  pendingVersion?: MiniAppVersionItem | null;
  recoveryVersion?: MiniAppVersionItem;
  canDeleteGame?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MiniAppDetail extends MiniAppCatalogItem {
  versions: MiniAppVersionItem[];
}

export const MINIAPP_MAX_BUNDLE_BYTES = 100 * 1024 * 1024; // 100MB 默认单包上限
export const MINIAPP_MAX_UNCOMPRESSED_BYTES = 250 * 1024 * 1024; // 250MB 防 Zip Bomb 上限
export const MINIAPP_MAX_FILE_COUNT = 5000;

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function engineDisplayLabel(engine: MiniAppEngine): string {
  switch (engine) {
    case 'cocos':
      return 'Cocos';
    case 'unity':
      return 'Unity';
    case 'godot':
      return 'Godot';
    case 'web':
      return 'Web';
    default:
      return '其他';
  }
}

export function modeDisplayLabel(mode: MiniAppDisplayMode): string {
  return {
    [WorkspaceDisplayMode.Sidepanel]: '右侧伴随栏',
    [WorkspaceDisplayMode.Workspace]: '主区全幅',
    [WorkspaceDisplayMode.Standalone]: '独立窗口',
    [WorkspaceDisplayMode.Overlay]: '桌面悬浮窗',
  }[mode];
}
