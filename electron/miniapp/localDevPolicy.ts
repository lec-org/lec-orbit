/**
 * 本地开发扩展（local-dir / dev-url）能力边界：
 * 复用共享扩展描述符策略，本地信任等级永远无法获得官方系统级敏感能力。
 */
import {
  deriveExtensionDescriptor,
  deriveExtensionDistribution,
  deriveExtensionTrust,
  findUnauthorizedExtensionScopes,
  type ExtensionDescriptor,
} from '../../src/shared/extension';
import type { MiniAppPermissionScope, OrbitAppManifest } from '../../src/shared/miniapp';

export type LocalDevExtensionSource = 'local-dir' | 'dev-url';

export class LocalDevExtensionCapabilityError extends Error {
  constructor(readonly unauthorizedScopes: MiniAppPermissionScope[]) {
    super(`本地开发扩展不支持敏感能力：${unauthorizedScopes.join('、')}`);
    this.name = 'LocalDevExtensionCapabilityError';
  }
}

export function assertLocalDevExtensionAllowed(
  manifest: OrbitAppManifest,
  source: LocalDevExtensionSource,
): ExtensionDescriptor {
  const descriptor = deriveExtensionDescriptor(manifest, {
    trust: deriveExtensionTrust(source),
    distribution: deriveExtensionDistribution(source),
  });
  const unauthorizedScopes = findUnauthorizedExtensionScopes(descriptor);
  if (unauthorizedScopes.length > 0) {
    throw new LocalDevExtensionCapabilityError(unauthorizedScopes);
  }
  return descriptor;
}
