/**
 * 扩展运行时策略（主进程 / Electron 侧）：
 * - 将本地/工坊/官方来源归一化为扩展描述符；
 * - 基于共享能力策略 + 官方注册表裁决 scope，敏感能力只授予注册表登记的官方系统悬浮扩展；
 * - 不包含任何业务 appId 字面量，供悬浮运行时与能力路由共用。
 */
import {
  authorizeExtensionCapability,
  deriveExtensionDescriptor,
  deriveExtensionDistribution,
  deriveExtensionTrust,
  isSensitiveExtensionScope,
  type ExtensionDescriptor,
  type ExtensionSource,
  type ExtensionSurface,
} from '../../src/shared/extension';
import {
  getOfficialExtension,
  isOfficialExtensionDescriptor,
  isOfficialExtensionId,
} from '../../src/shared/officialExtensions';
import type {
  MiniAppLaunchSource,
  MiniAppPermissionScope,
  OrbitAppManifest,
} from '../../src/shared/miniapp';

/** 把容器启动来源映射为信任来源；只有登记在官方注册表的 installed 包才获得 official 信任。 */
export function resolveRuntimeExtensionSource(
  manifest: OrbitAppManifest,
  source: MiniAppLaunchSource,
): ExtensionSource {
  if (source === 'local-dir' || source === 'dev-url') return source;
  if (source === 'installed' && isOfficialExtensionId(manifest.id)) return 'official';
  return 'workshop-public';
}

export function deriveRuntimeExtensionDescriptor(
  manifest: OrbitAppManifest,
  source: MiniAppLaunchSource,
): ExtensionDescriptor {
  const extensionSource = resolveRuntimeExtensionSource(manifest, source);
  return deriveExtensionDescriptor(manifest, {
    trust: deriveExtensionTrust(extensionSource),
    distribution: deriveExtensionDistribution(extensionSource),
  });
}

export function hasExtensionSurface(
  descriptor: ExtensionDescriptor,
  surface: ExtensionSurface,
): boolean {
  return descriptor.surfaces.includes(surface);
}

/**
 * 通用能力裁决：先要求 manifest 声明并按共享策略授权；
 * 敏感 scope 还必须由官方注册表登记在该扩展名下，防止官方扩展之间越界。
 */
export function hasExtensionCapability(
  descriptor: ExtensionDescriptor,
  scope: MiniAppPermissionScope,
): boolean {
  if (!descriptor.scopes.includes(scope)) return false;
  if (!authorizeExtensionCapability(descriptor, scope)) return false;
  if (!isSensitiveExtensionScope(scope)) return true;
  const official = getOfficialExtension(descriptor.id);
  return official !== undefined &&
    isOfficialExtensionDescriptor(descriptor) &&
    official.scopes.includes(scope);
}

export function unauthorizedExtensionScopes(
  descriptor: ExtensionDescriptor,
): MiniAppPermissionScope[] {
  return descriptor.scopes.filter(
    (scope) => isSensitiveExtensionScope(scope) && !hasExtensionCapability(descriptor, scope),
  );
}

export function isOfficialOverlayExtensionDescriptor(
  descriptor: ExtensionDescriptor,
): boolean {
  return isOfficialExtensionDescriptor(descriptor) &&
    descriptor.kind === 'system' &&
    hasExtensionSurface(descriptor, 'overlay') &&
    hasExtensionCapability(descriptor, 'window.overlay');
}

export function officialExtensionAllowsCapability(
  id: string,
  scope: MiniAppPermissionScope,
): boolean {
  return getOfficialExtension(id)?.scopes.includes(scope) ?? false;
}
