/**
 * 通用扩展描述符与能力策略（客户端 / 共享侧）。
 *
 * 该模块只描述“归一化后的扩展”以及完全基于描述符属性的能力裁决，
 * 不包含任何业务 appId 字面量，也不依赖按 appId 白名单的特殊扩展注册表。
 */
import type {
  MiniAppDisplayMode,
  MiniAppPermissionScope,
  OrbitAppManifest,
} from './miniapp';

export type ExtensionKind = 'tool' | 'game' | 'extension';

export type ExtensionTrust = 'local' | 'team' | 'public';

export type ExtensionDistribution = 'local' | 'workshop';

/** 扩展可声明的界面承载面，直接复用小程序展示模式枚举。 */
export type ExtensionSurface = MiniAppDisplayMode;

/** 扩展来源：信任等级与分发渠道只能由来源元数据派生，禁止 manifest 自报。 */
export type ExtensionSource =
  | 'local-dir'
  | 'dev-url'
  | 'workshop-unlisted'
  | 'workshop-public';

export interface ExtensionDescriptorMetadata {
  trust: ExtensionTrust;
  distribution: ExtensionDistribution;
}

export interface ExtensionDescriptor {
  id: string;
  version: string;
  kind: ExtensionKind;
  surfaces: ExtensionSurface[];
  scopes: MiniAppPermissionScope[];
  trust: ExtensionTrust;
  distribution: ExtensionDistribution;
  manifest: OrbitAppManifest;
}

/** 单个账号（scopeKey）下扩展的启用状态与已授权 scope。 */
export interface ExtensionGrantState {
  appId: string;
  enabled: boolean;
  grantedScopes: MiniAppPermissionScope[];
}

/** 需要悬浮扩展承载面与审核/授权约束的敏感能力。 */
export const SENSITIVE_EXTENSION_SCOPES: readonly MiniAppPermissionScope[] = [
  'window.overlay',
  'attendance.punch',
  'events.bot',
  'pet.feed',
  'reminders.schedule',
];

const SENSITIVE_EXTENSION_SCOPE_SET: ReadonlySet<MiniAppPermissionScope> = new Set(
  SENSITIVE_EXTENSION_SCOPES,
);

export const EXTENSION_SCOPE_LABELS: Record<MiniAppPermissionScope, string> = {
  'user.profile': '用户资料',
  'storage.cloud': '云存储',
  'clipboard': '剪贴板',
  'economy.read': '乐币读取',
  'economy.wager.coin': '乐币对赌',
  'economy.wager.punch': '打卡对赌',
  'economy.tip': '打赏',
  'economy.spend': '乐币消费',
  'cloud.functions': '云函数',
  'realtime.room': '实时房间',
  'window.overlay': '悬浮窗',
  'attendance.punch': '考勤',
  'pet.feed': '投喂',
  'events.bot': 'Bot 消息',
  'reminders.schedule': '提醒',
};

export const EXTENSION_SCOPE_DESCRIPTIONS: Record<MiniAppPermissionScope, string> = {
  'user.profile': '读取当前成员公开资料（昵称、头像等）。',
  'storage.cloud': '在云端保存扩展自己的数据。',
  'clipboard': '读写系统剪贴板。',
  'economy.read': '查看乐币余额与流水。',
  'economy.wager.coin': '使用乐币发起或参与对赌。',
  'economy.wager.punch': '使用打卡时长发起或参与对赌。',
  'economy.tip': '向其他成员发送乐币打赏。',
  'economy.spend': '在扩展内消费乐币。',
  'cloud.functions': '调用该扩展的云函数。',
  'realtime.room': '加入扩展的实时房间与组队。',
  'window.overlay': '在桌面创建常驻悬浮窗。',
  'attendance.punch': '读取或触发考勤打卡。',
  'pet.feed': '与桌面宠物互动并投喂。',
  'events.bot': '接收或发送 Bot 消息与事件。',
  'reminders.schedule': '读取并创建日程提醒。',
};

export function extensionScopeLabel(scope: MiniAppPermissionScope): string {
  return EXTENSION_SCOPE_LABELS[scope];
}

export function extensionScopeDescription(scope: MiniAppPermissionScope): string {
  return EXTENSION_SCOPE_DESCRIPTIONS[scope];
}

export function isSensitiveExtensionScope(scope: MiniAppPermissionScope): boolean {
  return SENSITIVE_EXTENSION_SCOPE_SET.has(scope);
}

/** 按 manifest 声明顺序派生敏感能力 scope，不依赖具体业务 appId。 */
export function manifestSensitiveScopes(
  manifest: Pick<OrbitAppManifest, 'permissions'>,
): MiniAppPermissionScope[] {
  const scopes = manifest.permissions?.scopes ?? [];
  return scopes.filter((scope) => isSensitiveExtensionScope(scope));
}

/** 扩展卡片展示用的能力标签，按敏感能力 scope 派生。 */
export function manifestCapabilityLabels(
  manifest: Pick<OrbitAppManifest, 'permissions'>,
): string[] {
  return Array.from(new Set(manifestSensitiveScopes(manifest).map(extensionScopeLabel)));
}

export function deriveExtensionTrust(source: ExtensionSource): ExtensionTrust {
  switch (source) {
    case 'local-dir':
    case 'dev-url':
      return 'local';
    case 'workshop-unlisted':
      return 'team';
    case 'workshop-public':
      return 'public';
  }
}

export function deriveExtensionDistribution(source: ExtensionSource): ExtensionDistribution {
  switch (source) {
    case 'local-dir':
    case 'dev-url':
      return 'local';
    case 'workshop-unlisted':
    case 'workshop-public':
      return 'workshop';
  }
}

export function classifyExtensionKind(
  manifest: Pick<OrbitAppManifest, 'type' | 'engine' | 'window'>,
  _trust: ExtensionTrust,
): ExtensionKind {
  if (
    manifest.window.defaultMode === 'overlay' ||
    (manifest.window.supportedModes.length > 0 &&
      manifest.window.supportedModes.every((mode) => mode === 'overlay'))
  ) {
    return 'extension';
  }
  if (manifest.type === 'minigame' || manifest.engine !== 'web') return 'game';
  return 'tool';
}

export function deriveExtensionDescriptor(
  manifest: OrbitAppManifest,
  metadata: ExtensionDescriptorMetadata,
): ExtensionDescriptor {
  const surfaces = Array.from(
    new Set<ExtensionSurface>(
      manifest.window.supportedModes.length > 0
        ? manifest.window.supportedModes
        : [manifest.window.defaultMode],
    ),
  );
  return {
    id: manifest.id,
    version: manifest.version,
    kind: classifyExtensionKind(manifest, metadata.trust),
    surfaces,
    scopes: [...manifest.permissions.scopes],
    trust: metadata.trust,
    distribution: metadata.distribution,
    manifest,
  };
}

function satisfiesSensitiveExtensionPolicy(descriptor: ExtensionDescriptor): boolean {
  return (
    descriptor.kind === 'extension' &&
    descriptor.surfaces.includes('overlay') &&
    descriptor.trust !== 'local'
  );
}

/**
 * 通用能力裁决：
 * - 普通 scope 对该扩展声明即可使用；
 * - 敏感 scope 必须具备 extension 类型、overlay 承载面、非本地信任，
 *   且已被当前账号明确授予（grantedScopes 包含该 scope）。
 */
export function authorizeExtensionCapability(
  descriptor: ExtensionDescriptor,
  scope: MiniAppPermissionScope,
  grantedScopes: readonly MiniAppPermissionScope[] = [],
): boolean {
  if (!isSensitiveExtensionScope(scope)) return true;
  return satisfiesSensitiveExtensionPolicy(descriptor) && grantedScopes.includes(scope);
}

export function findUnauthorizedExtensionScopes(
  descriptor: ExtensionDescriptor,
  grantedScopes: readonly MiniAppPermissionScope[] = [],
): MiniAppPermissionScope[] {
  return descriptor.scopes.filter(
    (scope) => !authorizeExtensionCapability(descriptor, scope, grantedScopes),
  );
}

/** 仅按描述符静态策略检查（忽略安装授权），用于在挂载前拒绝永久不合法的敏感声明。 */
export function findExtensionPolicyDeniedScopes(
  descriptor: ExtensionDescriptor,
): MiniAppPermissionScope[] {
  return descriptor.scopes.filter(
    (scope) => !authorizeExtensionCapability(descriptor, scope, descriptor.scopes),
  );
}
