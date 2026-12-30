import {
  classifyExtensionKind,
  deriveExtensionTrust,
  extensionScopeDescription,
  extensionScopeLabel,
  manifestCapabilityLabels,
  manifestSensitiveScopes,
  type ExtensionKind,
} from '@shared/extension';
import type {
  InstalledMiniAppRecord,
  MiniAppPermissionScope,
  MiniAppVisibility,
  OrbitAppManifest,
} from '@shared/miniapp';

export {
  extensionScopeDescription,
  extensionScopeLabel,
  manifestCapabilityLabels,
  manifestSensitiveScopes,
};
export type { MiniAppPermissionScope };

/**
 * Hub 侧复用通用分类规则：
 * - overlay 扩展归为 extension；
 * - 其余按 type / engine 归类为 tool / game。
 */
export function resolveHubExtensionKind(
  manifest: OrbitAppManifest,
  visibility?: MiniAppVisibility,
): ExtensionKind {
  const source = visibility === 'unlisted' ? 'workshop-unlisted' : 'workshop-public';
  const trust = deriveExtensionTrust(source);
  return classifyExtensionKind(manifest, trust);
}

export function isToolManifest(
  manifest: OrbitAppManifest,
  visibility?: MiniAppVisibility,
): boolean {
  return resolveHubExtensionKind(manifest, visibility) === 'tool';
}

/** 工具类扩展默认走 unlisted 团队直发；小游戏与扩展默认公开。 */
export function resolveDefaultUploadVisibility(manifest: OrbitAppManifest): MiniAppVisibility {
  return isToolManifest(manifest) ? 'unlisted' : 'public';
}

export function hubExtensionKindLabel(kind: ExtensionKind): string {
  switch (kind) {
    case 'tool':
      return '工具';
    case 'game':
      return '小游戏';
    case 'extension':
      return '扩展';
  }
}

export function extensionKindFromManifest(manifest: OrbitAppManifest | null): ExtensionKind | null {
  if (!manifest) return null;
  return resolveHubExtensionKind(manifest);
}

export function isManageableExtensionRecord(
  record: Pick<InstalledMiniAppRecord, 'manifest'>,
): boolean {
  const { manifest } = record;
  return resolveHubExtensionKind(manifest) === 'extension'
    || manifest.window.defaultMode === 'overlay'
    || manifest.window.supportedModes.includes('overlay')
    || manifestSensitiveScopes(manifest).length > 0;
}

export function uploadVisibilityOptionLabel(
  visibility: MiniAppVisibility,
  kind: ExtensionKind | null,
): string {
  if (visibility === 'public') return '公开（需审核）';
  if (kind === 'tool') return 'unlisted 团队可见（工具免审核）';
  return 'unlisted 仅内部可见（需审核）';
}

export function uploadVisibilityCallout(kind: ExtensionKind | null): string {
  switch (kind) {
    case 'extension':
      return '扩展无论公开还是 unlisted 都需要人工审核：公开扩展审核通过后进入公开目录、搜索与排行榜；unlisted 扩展审核通过后仅内部成员可通过作品 ID 或链接查看。扩展默认 public。';
    case 'tool':
      return 'unlisted 不会进入公开目录、搜索与排行榜，可通过作品链接分享给内部成员；工具默认 unlisted 团队直发免审核，公开仍需审核。';
    case 'game':
      return '小游戏默认 public 且需审核；unlisted 不进入公开目录、搜索与排行榜，但同样需要审核，仅内部成员可通过作品 ID 或链接查看。';
    default:
      return '工具默认 unlisted 团队直发免审核；小游戏与扩展默认 public 且需审核；扩展无论公开还是 unlisted 都需要人工审核。';
  }
}

export function uploadReviewHint(
  visibility: MiniAppVisibility,
  kind: ExtensionKind | null,
): string {
  if (visibility === 'unlisted') {
    return kind === 'tool' ? 'unlisted 团队直发免审核，' : 'unlisted 仅内部可见且需审核，';
  }
  return kind === 'extension' ? '新的扩展版本需审核，' : '新版本需审核，';
}

export const HUB_APP_DEEP_LINK_PREFIX = '#hub-app/';

export function parseHubAppDeepLink(hash: string): string | null {
  if (!hash.startsWith(HUB_APP_DEEP_LINK_PREFIX)) return null;
  const raw = hash.slice(HUB_APP_DEEP_LINK_PREFIX.length);
  if (!raw || raw.includes('/') || raw.includes('?') || raw.includes('#')) return null;
  try {
    const id = decodeURIComponent(raw).trim();
    return id || null;
  } catch {
    return null;
  }
}

export function buildHubAppShareLink(appId: string): string {
  const fragment = `${HUB_APP_DEEP_LINK_PREFIX}${encodeURIComponent(appId)}`;
  if (typeof window === 'undefined') return fragment;
  const { origin, pathname, search } = window.location;
  if (!origin || origin === 'null') return fragment;
  return `${origin}${pathname}${search}${fragment}`;
}
