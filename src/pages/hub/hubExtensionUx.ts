import {
  classifyExtensionKind,
  deriveExtensionTrust,
  type ExtensionKind,
} from '@shared/extension';
import { isOfficialExtensionId } from '@shared/officialExtensions';
import type { MiniAppVisibility, OrbitAppManifest } from '@shared/miniapp';

/**
 * Hub 侧复用 Step 3 分类规则：
 * - official / overlay 扩展不进入工具分区；
 * - 其余按 type / engine / window 归类为 tool / game。
 */
export function resolveHubExtensionKind(
  manifest: OrbitAppManifest,
  visibility?: MiniAppVisibility,
): ExtensionKind {
  const official = isOfficialExtensionId(manifest.id);
  const source = official
    ? 'official'
    : visibility === 'unlisted'
      ? 'workshop-unlisted'
      : 'workshop-public';
  const trust = deriveExtensionTrust(source);
  const kind = classifyExtensionKind(manifest, trust);
  if (kind === 'tool' && (official || manifest.window.defaultMode === 'overlay')) {
    return 'system';
  }
  return kind;
}

export function isToolManifest(
  manifest: OrbitAppManifest,
  visibility?: MiniAppVisibility,
): boolean {
  return resolveHubExtensionKind(manifest, visibility) === 'tool';
}

/** 工具类 miniapp 默认走 unlisted 团队直发；minigame 与其他类型默认公开。 */
export function resolveDefaultUploadVisibility(manifest: OrbitAppManifest): MiniAppVisibility {
  return isToolManifest(manifest) ? 'unlisted' : 'public';
}

export function hubExtensionKindLabel(kind: ExtensionKind): string {
  switch (kind) {
    case 'tool':
      return '工具';
    case 'game':
      return '小游戏';
    default:
      return '系统扩展';
  }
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
