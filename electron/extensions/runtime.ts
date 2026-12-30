/**
 * 扩展运行时策略（主进程 / Electron 侧）：
 * - 将本地/工坊来源归一化为扩展描述符；
 * - 基于共享能力策略裁决 scope，敏感能力授予具备 overlay 承载面的非本地悬浮扩展；
 * - 不包含任何业务 appId 字面量，供悬浮运行时与能力路由共用。
 */
import {
  authorizeExtensionCapability,
  deriveExtensionDescriptor,
  deriveExtensionDistribution,
  deriveExtensionTrust,
  findUnauthorizedExtensionScopes,
  isSensitiveExtensionScope,
  type ExtensionDescriptor,
  type ExtensionSource,
  type ExtensionSurface,
} from '../../src/shared/extension';
import type {
  MiniAppLaunchSource,
  MiniAppPermissionScope,
  OrbitAppManifest,
} from '../../src/shared/miniapp';

/** 把容器启动来源映射为信任来源；installed / builtin 统一按公开工坊来源处理。 */
export function resolveRuntimeExtensionSource(
  _manifest: OrbitAppManifest,
  source: MiniAppLaunchSource,
): ExtensionSource {
  if (source === 'local-dir' || source === 'dev-url') return source;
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

/** 通用能力裁决：先要求 manifest 声明并按共享策略 + 当前账号授权裁决。 */
export function hasExtensionCapability(
  descriptor: ExtensionDescriptor,
  scope: MiniAppPermissionScope,
  grantedScopes: readonly MiniAppPermissionScope[] = [],
): boolean {
  if (!descriptor.scopes.includes(scope)) return false;
  return authorizeExtensionCapability(descriptor, scope, grantedScopes);
}

export function unauthorizedExtensionScopes(
  descriptor: ExtensionDescriptor,
  grantedScopes: readonly MiniAppPermissionScope[] = [],
): MiniAppPermissionScope[] {
  return findUnauthorizedExtensionScopes(descriptor, grantedScopes).filter(
    (scope) => isSensitiveExtensionScope(scope),
  );
}

/** 仅按描述符策略判断是否具备悬浮承载面（不要求已有用户授权，安装/验证阶段使用）。 */
export function isOverlayExtensionPolicyEligible(
  descriptor: ExtensionDescriptor,
): boolean {
  return descriptor.kind === 'extension' &&
    hasExtensionSurface(descriptor, 'overlay') &&
    hasExtensionCapability(descriptor, 'window.overlay', descriptor.scopes);
}

/** 卸载清理等场景：按描述符静态策略判断扩展是否可能使用某敏感能力（忽略当前授权）。 */
export function extensionPolicySupportsScope(
  descriptor: ExtensionDescriptor,
  scope: MiniAppPermissionScope,
): boolean {
  return hasExtensionCapability(descriptor, scope, descriptor.scopes);
}

/** 基于描述符判断是否为可走悬浮承载面的扩展（不再依赖 appId 白名单）。 */
export function isOverlayExtensionDescriptor(
  descriptor: ExtensionDescriptor,
  grantedScopes: readonly MiniAppPermissionScope[] = [],
): boolean {
  return isOverlayExtensionPolicyEligible(descriptor) &&
    hasExtensionCapability(descriptor, 'window.overlay', grantedScopes);
}
