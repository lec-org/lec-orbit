/**
 * GitHub Releases 大包导入随包云函数（functions/）前端辅助工具：
 * - 实时解析 manifest.functions 声明的目录与路由列表；
 * - 支持多文件选择或直接选择整个 functions/ 目录（保留子目录相对路径）；
 * - 校验扩展名白名单、文件数上限（32）、单文件上限（2MB）与总大小上限（5MB）；
 * - 使用分片 Base64 编码，避免 2MB .wasm 二进制触发参数展开栈溢出。
 */

export const HUB_FN_MAX_FILE_COUNT = 32;
export const HUB_FN_MAX_SINGLE_BYTES = 2 * 1024 * 1024;
export const HUB_FN_MAX_TOTAL_BYTES = 5 * 1024 * 1024;
export const HUB_FN_ALLOWED_EXTS = new Set(['.ts', '.js', '.mjs', '.json', '.wasm']);

export interface SelectedGitHubFunctionFile {
  path: string;
  sizeBytes: number;
  contentBase64: string;
}

export interface ParsedManifestFunctionsSummary {
  dir: string;
  routes: string[];
}

export function parseManifestFunctionsPreview(manifestText: string): ParsedManifestFunctionsSummary | null {
  const trimmed = manifestText.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      functions?: { dir?: unknown; routes?: unknown };
    };
    const fn = parsed?.functions;
    if (!fn || typeof fn !== 'object') return null;
    const rawRoutes = Array.isArray(fn.routes) ? fn.routes : [];
    const routes = rawRoutes
      .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
      .map((r) => r.trim());
    if (routes.length === 0) return null;
    const rawDir = typeof fn.dir === 'string' && fn.dir.trim() ? fn.dir.trim().replace(/^\/+|\/+$/g, '') : 'functions';
    return { dir: rawDir || 'functions', routes };
  } catch {
    return null;
  }
}

export function normalizeSelectedFunctionPath(file: {
  name: string;
  webkitRelativePath?: string;
}): string {
  const rawRel = (file.webkitRelativePath ?? '').trim().replace(/\\/g, '/');
  if (rawRel.includes('/')) {
    const segments = rawRel.split('/').filter(Boolean);
    if (segments.length > 1) {
      return segments.slice(1).join('/');
    }
  }
  return file.name.trim().replace(/\\/g, '/');
}

export function findMissingFunctionRoutes(
  routes: readonly string[],
  files: readonly { path: string }[],
): string[] {
  const relSet = new Set(files.map((f) => f.path));
  const missing: string[] = [];
  for (const route of routes) {
    const hasEntry =
      relSet.has(`${route}.ts`) ||
      relSet.has(`${route}.js`) ||
      relSet.has(`${route}.mjs`);
    if (!hasEntry) {
      missing.push(route);
    }
  }
  return missing;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function getFileExt(relPath: string): string {
  const slashIdx = relPath.lastIndexOf('/');
  const base = slashIdx >= 0 ? relPath.slice(slashIdx + 1) : relPath;
  const dotIdx = base.lastIndexOf('.');
  return dotIdx > 0 ? base.slice(dotIdx).toLowerCase() : '';
}

function hasHiddenSegment(relPath: string): boolean {
  return relPath.split('/').some((seg) => !seg || seg.startsWith('.'));
}

export async function readSelectedGitHubFunctionFiles(
  inputFiles: FileList | readonly File[],
): Promise<{ files: SelectedGitHubFunctionFile[]; ignoredHiddenCount: number }> {
  const list = Array.from(inputFiles);
  const candidates: Array<{ relPath: string; file: File }> = [];
  let ignoredHiddenCount = 0;

  for (const file of list) {
    const relPath = normalizeSelectedFunctionPath(file);
    if (!relPath || hasHiddenSegment(relPath)) {
      ignoredHiddenCount += 1;
      continue;
    }
    if (relPath.startsWith('/') || relPath.includes('..')) {
      throw new Error(`云函数文件路径非法（${relPath}）`);
    }
    const ext = getFileExt(relPath);
    if (!HUB_FN_ALLOWED_EXTS.has(ext)) {
      throw new Error(`云函数目录包含不支持的文件类型（${relPath}），仅允许 .ts / .js / .mjs / .json / .wasm`);
    }
    candidates.push({ relPath, file });
  }

  if (candidates.length === 0) {
    throw new Error('未选中有效的云函数源码文件（支持 .ts / .js / .mjs / .json / .wasm）');
  }
  if (candidates.length > HUB_FN_MAX_FILE_COUNT) {
    throw new Error(`云函数文件数超过上限（最多 ${HUB_FN_MAX_FILE_COUNT} 个文件）`);
  }

  const seenLower = new Set<string>();
  const results: SelectedGitHubFunctionFile[] = [];
  let totalBytes = 0;

  for (const { relPath, file } of candidates) {
    const dedupKey = relPath.toLowerCase();
    if (seenLower.has(dedupKey)) {
      throw new Error(`云函数存在重复文件路径（${relPath}）`);
    }
    seenLower.add(dedupKey);

    if (file.size === 0) {
      throw new Error(`云函数文件 ${relPath} 内容不能为空`);
    }
    if (file.size > HUB_FN_MAX_SINGLE_BYTES) {
      throw new Error(`云函数文件 ${relPath} 超过单文件 2MB 上限`);
    }
    totalBytes += file.size;
    if (totalBytes > HUB_FN_MAX_TOTAL_BYTES) {
      throw new Error('云函数目录总体积超过 5MB 上限');
    }

    const buf = new Uint8Array(await file.arrayBuffer());
    results.push({
      path: relPath,
      sizeBytes: buf.length,
      contentBase64: bytesToBase64(buf),
    });
  }

  results.sort((a, b) => a.path.localeCompare(b.path));
  return { files: results, ignoredHiddenCount };
}
