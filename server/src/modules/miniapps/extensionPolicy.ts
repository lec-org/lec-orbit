/**
 * 通用扩展描述符与能力策略（服务端）。
 *
 * 与客户端 src/shared/extension.ts 保持同一套规则；本模块不出现业务 appId 字面量，
 * 官方身份与允许的敏感能力从 officialExtensions.ts 单一注册表查询。
 */
import { getOfficialExtension, isOfficialExtensionId } from './officialExtensions.js';

export type ExtensionKind = 'tool' | 'game' | 'system';

export type ExtensionTrust = 'local' | 'team' | 'public' | 'official';

export type ExtensionDistribution = 'local' | 'workshop' | 'official';

export type ExtensionSurface = 'sidepanel' | 'workspace' | 'standalone' | 'overlay';

export type ExtensionSource =
  | 'local-dir'
  | 'dev-url'
  | 'workshop-unlisted'
  | 'workshop-public'
  | 'official';

export interface ExtensionManifestView {
  id: string;
  version: string;
  type: string;
  engine: string;
  window: {
    defaultMode: string;
    supportedModes: string[];
  };
  permissions: {
    scopes: string[];
  };
}

export interface ExtensionDescriptorMetadata {
  trust: ExtensionTrust;
  distribution: ExtensionDistribution;
}

export interface ExtensionDescriptor<TManifest extends ExtensionManifestView = ExtensionManifestView> {
  id: string;
  version: string;
  kind: ExtensionKind;
  surfaces: ExtensionSurface[];
  scopes: string[];
  trust: ExtensionTrust;
  distribution: ExtensionDistribution;
  manifest: TManifest;
}

/** 需要官方系统级悬浮扩展身份的敏感能力。 */
export const SENSITIVE_EXTENSION_SCOPES: readonly string[] = [
  'window.overlay',
  'attendance.punch',
  'events.bot',
  'pet.feed',
  'reminders.schedule',
];

const SENSITIVE_EXTENSION_SCOPE_SET: ReadonlySet<string> = new Set(SENSITIVE_EXTENSION_SCOPES);

const VALID_SURFACES: ReadonlySet<string> = new Set([
  'sidepanel',
  'workspace',
  'standalone',
  'overlay',
]);

function isExtensionSurface(value: string): value is ExtensionSurface {
  return VALID_SURFACES.has(value);
}

export function isSensitiveExtensionScope(scope: string): boolean {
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
  manifest: Pick<ExtensionManifestView, 'type' | 'engine' | 'window'>,
  trust: ExtensionTrust,
): ExtensionKind {
  if (trust === 'official' && manifest.window.defaultMode === 'overlay') return 'system';
  if (manifest.type === 'minigame' || manifest.engine !== 'web') return 'game';
  return 'tool';
}

export function deriveExtensionDescriptor<TManifest extends ExtensionManifestView>(
  manifest: TManifest,
  metadata: ExtensionDescriptorMetadata,
): ExtensionDescriptor<TManifest> {
  const rawSurfaces =
    manifest.window.supportedModes.length > 0
      ? manifest.window.supportedModes
      : [manifest.window.defaultMode];
  const surfaces = Array.from(new Set(rawSurfaces.filter(isExtensionSurface)));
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
 * - 普通 scope 允许使用；
 * - 敏感 scope 必须具备 system 类型、official 信任与 overlay 承载面。
 */
export function authorizeExtensionCapability(
  descriptor: ExtensionDescriptor,
  scope: string,
): boolean {
  if (!isSensitiveExtensionScope(scope)) return true;
  return (
    descriptor.trust === 'official' &&
    descriptor.kind === 'system' &&
    descriptor.surfaces.includes('overlay')
  );
}

/**
 * 在通用裁决之上叠加官方注册表元数据：官方扩展只能申请其登记的敏感能力，
 * 防止桌宠与悬浮球能力越界，同时避免任何 appId 字面量比较。
 */
export function findUnauthorizedExtensionScopes(
  descriptor: ExtensionDescriptor,
): string[] {
  const official = getOfficialExtension(descriptor.id);
  return descriptor.scopes.filter((scope) => {
    if (!authorizeExtensionCapability(descriptor, scope)) return true;
    if (isSensitiveExtensionScope(scope) && official && !official.scopes.includes(scope)) {
      return true;
    }
    return false;
  });
}

export function resolveExtensionDescriptor<TManifest extends ExtensionManifestView>(
  manifest: TManifest,
  workshopVisibility: 'unlisted' | 'public' = 'public',
): ExtensionDescriptor<TManifest> {
  const source: ExtensionSource = isOfficialExtensionId(manifest.id)
    ? 'official'
    : workshopVisibility === 'unlisted'
      ? 'workshop-unlisted'
      : 'workshop-public';
  return deriveExtensionDescriptor(manifest, {
    trust: deriveExtensionTrust(source),
    distribution: deriveExtensionDistribution(source),
  });
}

export function assertExtensionManifestCapabilities(manifest: ExtensionManifestView): void {
  const denied = findUnauthorizedExtensionScopes(resolveExtensionDescriptor(manifest));
  if (denied.length > 0) {
    throw new Error(`无权申请 ${denied[0]}`);
  }
}
