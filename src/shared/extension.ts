/**
 * 通用扩展描述符与能力策略（客户端 / 共享侧）。
 *
 * 该模块只描述“归一化后的扩展”以及完全基于描述符属性的能力裁决，
 * 不包含任何业务 appId 字面量；官方扩展身份统一登记在 officialExtensions.ts 注册表中。
 */
import type {
  MiniAppDisplayMode,
  MiniAppPermissionScope,
  OrbitAppManifest,
} from './miniapp';

export type ExtensionKind = 'tool' | 'game' | 'system';

export type ExtensionTrust = 'local' | 'team' | 'public' | 'official';

export type ExtensionDistribution = 'local' | 'workshop' | 'official';

/** 扩展可声明的界面承载面，直接复用小程序展示模式枚举。 */
export type ExtensionSurface = MiniAppDisplayMode;

/** 扩展来源：信任等级与分发渠道只能由来源元数据派生，禁止 manifest 自报。 */
export type ExtensionSource =
  | 'local-dir'
  | 'dev-url'
  | 'workshop-unlisted'
  | 'workshop-public'
  | 'official';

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

/** 需要官方系统级悬浮扩展身份的敏感能力。 */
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

export function isSensitiveExtensionScope(scope: MiniAppPermissionScope): boolean {
  return SENSITIVE_EXTENSION_SCOPE_SET.has(scope);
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
    case 'official':
      return 'official';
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
    case 'official':
      return 'official';
  }
}

export function classifyExtensionKind(
  manifest: Pick<OrbitAppManifest, 'type' | 'engine' | 'window'>,
  trust: ExtensionTrust,
): ExtensionKind {
  if (trust === 'official' && manifest.window.defaultMode === 'overlay') return 'system';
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

/**
 * 通用能力裁决：
 * - 普通 scope 对该扩展声明即可使用；
 * - 敏感 scope 必须具备 system 类型、official 信任与 overlay 承载面。
 */
export function authorizeExtensionCapability(
  descriptor: ExtensionDescriptor,
  scope: MiniAppPermissionScope,
): boolean {
  if (!isSensitiveExtensionScope(scope)) return true;
  return (
    descriptor.trust === 'official' &&
    descriptor.kind === 'system' &&
    descriptor.surfaces.includes('overlay')
  );
}

export function findUnauthorizedExtensionScopes(
  descriptor: ExtensionDescriptor,
): MiniAppPermissionScope[] {
  return descriptor.scopes.filter((scope) => !authorizeExtensionCapability(descriptor, scope));
}
