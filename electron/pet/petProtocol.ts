import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { BUILTIN_DEFAULT_PET_PACK_ID } from '../../src/shared/pet';
import type { LegacyPetWindow } from './legacyPetWindow';

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
};

/** 检查原始 URL 路径段中是否存在 `..` 或编码后的 `%2e%2e`（含混合编码），在 URL 归一化前即拒绝穿越。 */
export function hasParentTraversalInUrl(rawUrl: string): boolean {
  const withoutFragmentOrQuery = rawUrl.split(/[?#]/, 1)[0] ?? '';
  const schemeIdx = withoutFragmentOrQuery.indexOf('://');
  const afterScheme = schemeIdx >= 0 ? withoutFragmentOrQuery.slice(schemeIdx + 3) : withoutFragmentOrQuery;
  const slashIdx = afterScheme.indexOf('/');
  const rawPath = slashIdx >= 0 ? afterScheme.slice(slashIdx) : '';
  if (!rawPath) return false;
  for (const segment of rawPath.split(/[\\/]/)) {
    if (!segment) continue;
    if (segment === '..' || /^(?:\.|%2e){2}$/i.test(segment)) return true;
    try {
      const decoded = decodeURIComponent(segment);
      if (decoded === '..' || decoded.includes('/') || decoded.includes('\\')) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/** 校验桌宠沙箱子帧导航目标是否严格落在当前激活桌宠包前缀内。 */
export function isAllowedPetFrameNavigation(url: string, activePackId: string): boolean {
  if (!activePackId || activePackId === BUILTIN_DEFAULT_PET_PACK_ID) return false;
  if (hasParentTraversalInUrl(url)) return false;
  const expectedPrefix = `orbit-pet://pack/${activePackId}/`;
  return url.startsWith(expectedPrefix);
}

/** 按当前激活桌宠包动态生成包级 CSP，阻断跨包脚本、样式与资源读取。 */
export function buildPetPackCsp(packId: string): string {
  const originPrefix = `orbit-pet://pack/${packId}/`;
  return [
    "default-src 'none'",
    `script-src ${originPrefix} 'unsafe-inline'`,
    `style-src ${originPrefix} 'unsafe-inline'`,
    `img-src ${originPrefix} data: blob:`,
    `connect-src ${originPrefix} data: blob:`,
    `font-src ${originPrefix} data:`,
    "base-uri 'none'",
    "form-action 'none'",
    'sandbox allow-scripts',
  ].join('; ') + ';';
}

export function scriptAssetResponse(request: Request, pack: { id: string; files: Map<string, Buffer> }): Response {
  if (!isAllowedPetFrameNavigation(request.url, pack.id)) return new Response(null, { status: 403 });
  try {
    const file = decodeURIComponent(new URL(request.url).pathname.slice(pack.id.length + 2));
    const bytes = pack.files.get(file);
    const type = mime[path.extname(file).toLowerCase()];
    if (!bytes || !type) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(bytes), { headers: {
      'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': buildPetPackCsp(pack.id), 'Access-Control-Allow-Origin': 'null',
    } });
  } catch {
    return new Response(null, { status: 400 });
  }
}

export type PetProtocolHost = Pick<LegacyPetWindow, 'resolvePetPackAsset' | 'getActivePetPackId'>;

export async function petAssetResponse(
  url: string,
  manager: PetProtocolHost,
  requestOrigin?: string | null,
): Promise<Response> {
  if (hasParentTraversalInUrl(url)) {
    return new Response(null, { status: 404 });
  }
  try {
    const { host, pathname } = new URL(url);
    const [, id, ...parts] = pathname.split('/');
    const activePackId = manager.getActivePetPackId();
    // 仅允许加载当前激活桌宠包的资源，防止跨包读取
    if (host !== 'pack' || !id || id !== activePackId || activePackId === BUILTIN_DEFAULT_PET_PACK_ID) {
      return new Response(null, { status: 404 });
    }
    const file = manager.resolvePetPackAsset(id, decodeURIComponent(parts.join('/')));
    if (file) {
      const ext = path.extname(file).toLowerCase();
      const contentType = mime[ext];
      if (!contentType) return new Response(null, { status: 404 });
      const headers: Record<string, string> = {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': buildPetPackCsp(id),
        Vary: 'Origin',
      };
      // 沙箱 iframe（sandbox="allow-scripts" 无 allow-same-origin）以 Origin: null 请求同包 .mjs / fetch 资产，仅对其回显 null，禁止通配 *
      if (requestOrigin === 'null') {
        headers['Access-Control-Allow-Origin'] = 'null';
      }
      return new Response(await readFile(file), { headers });
    }
  } catch (error) {
    if (!(error instanceof URIError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return new Response(null, { status: 404 });
}
