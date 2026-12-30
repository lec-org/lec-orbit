/**
 * 通用扩展描述符与能力策略（服务端）。
 *
 * 与客户端 src/shared/extension.ts 保持同一套规则；本模块不出现业务 appId 字面量，
 * 信任与分发渠道只由 workshop visibility 派生，不再依赖按 appId 白名单的特殊扩展注册表。
 */

export type ExtensionKind = 'tool' | 'game' | 'extension';

export type ExtensionTrust = 'local' | 'team' | 'public';

export type ExtensionDistribution = 'local' | 'workshop';

export type ExtensionSurface = 'sidepanel' | 'workspace' | 'standalone' | 'overlay';

export type ExtensionSource =
  | 'local-dir'
  | 'dev-url'
  | 'workshop-unlisted'
  | 'workshop-public';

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

/** 需要悬浮扩展承载面与审核/授权约束的敏感能力。 */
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
  manifest: Pick<ExtensionManifestView, 'type' | 'engine' | 'window'>,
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
 * - 敏感 scope 必须具备 extension 类型、overlay 承载面，且不能来自本地开发信任。
 *   审核与安装授权约束在后续步骤接入。
 */
export function authorizeExtensionCapability(
  descriptor: ExtensionDescriptor,
  scope: string,
): boolean {
  if (!isSensitiveExtensionScope(scope)) return true;
  return (
    descriptor.kind === 'extension' &&
    descriptor.surfaces.includes('overlay') &&
    descriptor.trust !== 'local'
  );
}

export function findUnauthorizedExtensionScopes(
  descriptor: ExtensionDescriptor,
): string[] {
  return descriptor.scopes.filter((scope) => !authorizeExtensionCapability(descriptor, scope));
}

export function resolveExtensionDescriptor<TManifest extends ExtensionManifestView>(
  manifest: TManifest,
  workshopVisibility: 'unlisted' | 'public' = 'public',
): ExtensionDescriptor<TManifest> {
  const source: ExtensionSource = workshopVisibility === 'unlisted'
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
