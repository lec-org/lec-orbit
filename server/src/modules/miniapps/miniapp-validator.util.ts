/**
 * 工坊小程序 / 小游戏 ZIP 构建包与 Manifest 安全校验器：
 * - 等价迁移原 Go 版 internal/miniapp/validator.go；
 * - 防 Zip Bomb（压缩包 <=100MB，解压总计 <=250MB，文件数 <=5000）、防路径穿越、防符号链接；
 * - 完整支持全新极简交易权限作用域：economy.read / economy.wager.coin / economy.wager.punch / economy.tip / economy.spend。
 */
import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import yauzl, { type Entry } from 'yauzl';
import { detectImageType } from '../announcements/announcements.service.js';
import type { StoredFunctionFile } from '../functions/entities/functions.entities.js';
import { scanFunctionSourceSafety } from '../functions/functions-context.util.js';

export const MINIAPP_MAX_BUNDLE_BYTES = 100 * 1024 * 1024;
export const MINIAPP_MAX_UNCOMPRESSED_BYTES = 250 * 1024 * 1024;
export const MINIAPP_MAX_FILE_COUNT = 5000;
export const MINIAPP_MAX_ICON_BYTES = 2 * 1024 * 1024;
export const MINIAPP_MAX_FN_FILE_COUNT = 32;
export const MINIAPP_MAX_FN_SINGLE_BYTES = 2 * 1024 * 1024;
export const MINIAPP_MAX_FN_TOTAL_BYTES = 5 * 1024 * 1024;

const APP_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const FN_ROUTE_PATTERN = /^[a-zA-Z0-9_-]{1,48}$/;
const FN_ALLOWED_EXTS = new Set(['.ts', '.js', '.mjs', '.json', '.wasm']);
const FN_CODE_EXTS = new Set(['.ts', '.js', '.mjs']);

const VALID_TYPES = new Set(['miniapp', 'minigame']);
const VALID_ENGINES = new Set(['web', 'cocos', 'unity', 'godot', 'other']);
const VALID_MODES = new Set(['sidepanel', 'workspace', 'standalone', 'overlay']);
const VALID_SCOPES = new Set([
  'user.profile',
  'storage.cloud',
  'clipboard',
  'economy.read',
  'economy.wager.coin',
  'economy.wager.punch',
  'economy.tip',
  'economy.spend',
  'cloud.functions',
  'realtime.room',
  'window.overlay',
  'attendance.punch',
  'pet.feed',
  'events.bot',
  'reminders.schedule',
]);

export interface MiniAppFunctionsManifest {
  dir: string;
  timeoutMs: number;
  allowStreaming: boolean;
  routes: string[];
}

export interface RawFunctionFileInput {
  /** 相对于 functions/ 目录的路径，如 "verify-topup.ts" 或 "lib/catalog.ts"。 */
  path: string;
  /** 文件内容 Base64 编码。 */
  contentBase64: string;
}

export interface ExtractedFunctionBundle {
  routes: string[];
  files: StoredFunctionFile[];
  timeoutMs: number;
  allowStreaming: boolean;
  sha256: string;
}

export interface MiniAppManifest {
  schemaVersion: number;
  id: string;
  name: string;
  version: string;
  type: string;
  engine: string;
  entry: string;
  icon?: string;
  description: string;
  tags: string[];
  window: {
    defaultMode: string;
    supportedModes: string[];
    sidepanelWidth: number;
    width: number;
    height: number;
    resizable: boolean;
    aspectRatio?: string;
    allowFullscreen: boolean;
  };
  runtime: {
    crossOriginIsolated: boolean;
    isolationPolicy: string;
    pointerLock: boolean;
    gamepad: boolean;
    minOrbitVersion?: string;
  };
  permissions: {
    scopes: string[];
    networkDomains: string[];
  };
  functions?: MiniAppFunctionsManifest;
}

export interface ValidatedZipBundle {
  manifest: MiniAppManifest;
  sha256: string;
  compressedBytes: number;
  uncompressedBytes: number;
  fileCount: number;
  iconBytes?: Buffer;
  iconContentType?: string;
  iconExt?: string;
  functionBundle?: ExtractedFunctionBundle;
}

/** 规范化并校验 orbit.manifest.json 内容，不合法抛出中文错误。 */
export function normalizeAndValidateManifest(raw: Partial<MiniAppManifest>): MiniAppManifest {
  const schemaVersion = raw.schemaVersion === undefined || raw.schemaVersion === 0 ? 1 : raw.schemaVersion;
  if (schemaVersion !== 1) {
    throw new Error(`不支持的 manifest schemaVersion: ${schemaVersion}`);
  }
  const id = (raw.id ?? '').trim();
  if (!APP_ID_PATTERN.test(id)) {
    throw new Error('应用 ID 非法（需为 2~64 位小写字母、数字与短横线）');
  }
  const name = (raw.name ?? '').trim();
  if (!name || [...name].length > 48) {
    throw new Error('应用名称不能为空且不超过 48 字');
  }
  const version = (raw.version ?? '').trim();
  if (!SEMVER_PATTERN.test(version)) {
    throw new Error('版本号需符合 SemVer（如 1.0.0）');
  }
  const type = (raw.type ?? '').trim() || 'miniapp';
  if (!VALID_TYPES.has(type)) {
    throw new Error('应用类型仅支持 miniapp 或 minigame');
  }
  const engine = (raw.engine ?? '').trim() || 'web';
  if (!VALID_ENGINES.has(engine)) {
    throw new Error(`引擎类型不支持：${engine}`);
  }

  let entry = (raw.entry ?? '').trim().replace(/^\.\//, '');
  if (!entry) entry = 'index.html';
  if (entry.startsWith('/') || entry.includes('..')) {
    throw new Error(`入口文件路径非法：${entry}`);
  }

  let icon = raw.icon ? raw.icon.trim().replace(/^\.\//, '') : undefined;
  if (icon && (icon.startsWith('/') || icon.includes('..'))) {
    throw new Error(`图标路径非法：${icon}`);
  }
  if (!icon) icon = undefined;

  const description = (raw.description ?? '').trim();
  if ([...description].length > 400) {
    throw new Error('应用简介不能超过 400 字');
  }

  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).slice(0, 8)
    : [];

  const rawWin = raw.window ?? ({} as Partial<MiniAppManifest['window']>);
  const defaultMode = rawWin.defaultMode || (type === 'minigame' ? 'standalone' : 'workspace');
  if (!VALID_MODES.has(defaultMode)) {
    throw new Error(`无效的默认窗口形态：${defaultMode}`);
  }
  const supportedModes =
    Array.isArray(rawWin.supportedModes) && rawWin.supportedModes.length > 0
      ? rawWin.supportedModes
      : ['sidepanel', 'workspace', 'standalone'];
  for (const m of supportedModes) {
    if (!VALID_MODES.has(m)) throw new Error(`无效的支持窗口形态：${m}`);
  }

  const sidepanelWidth =
    rawWin.sidepanelWidth && rawWin.sidepanelWidth >= 320 && rawWin.sidepanelWidth <= 640
      ? rawWin.sidepanelWidth
      : 400;
  const overlay = defaultMode === 'overlay';
  if (overlay || supportedModes.includes('overlay')) {
    if (!overlay || supportedModes.length !== 1 || supportedModes[0] !== 'overlay' ||
        !['orbit-desktop-pet', 'orbit-floating-ball'].includes(id) ||
        ![rawWin.width, rawWin.height].every(n => typeof n === 'number' && Number.isInteger(n) && n >= 48 && n <= 640)) {
      throw new Error('仅官方应用可独占悬浮模式，宽高限制为 48–640');
    }
  }
  const width = overlay ? rawWin.width! :
    rawWin.width && rawWin.width >= 360 && rawWin.width <= 2560 ? rawWin.width : 1120;
  const height = overlay ? rawWin.height! :
    rawWin.height && rawWin.height >= 480 && rawWin.height <= 1600 ? rawWin.height : 720;

  const rawRt = raw.runtime ?? ({} as Partial<MiniAppManifest['runtime']>);
  const isolationPolicy = rawRt.isolationPolicy || 'credentialless';
  if (isolationPolicy !== 'credentialless' && isolationPolicy !== 'require-corp') {
    throw new Error(`无效的 isolationPolicy：${isolationPolicy}`);
  }

  const rawPerms = raw.permissions ?? ({} as Partial<MiniAppManifest['permissions']>);
  const scopes = Array.isArray(rawPerms.scopes)
    ? rawPerms.scopes
    : ['user.profile', 'storage.cloud'];
  if (overlay !== scopes.includes('window.overlay')) throw new Error('悬浮模式与 window.overlay 权限必须同时声明');
  if (scopes.includes('reminders.schedule') && (!overlay || id !== 'orbit-floating-ball')) throw new Error('无权申请 reminders.schedule');
  if (scopes.includes('events.bot') && (!overlay || id !== 'orbit-desktop-pet')) throw new Error('无权申请 events.bot');
  if (scopes.includes('pet.feed') && (!overlay || id !== 'orbit-desktop-pet')) throw new Error('无权申请 pet.feed');
  if (scopes.includes('attendance.punch') && (!overlay || id !== 'orbit-floating-ball')) throw new Error('无权申请 attendance.punch');
  for (const sc of scopes) {
    if (!VALID_SCOPES.has(sc)) {
      throw new Error(`不支持的权限范围：${sc}`);
    }
  }
  const networkDomains = Array.isArray(rawPerms.networkDomains) ? rawPerms.networkDomains : [];
  if (networkDomains.length > 16) {
    throw new Error('networkDomains 最多声明 16 个域名');
  }

  let functionsConfig: MiniAppFunctionsManifest | undefined;
  if (raw.functions !== undefined && raw.functions !== null) {
    if (typeof raw.functions !== 'object') {
      throw new Error('manifest.functions 必须是对象配置');
    }
    const rawFn = raw.functions as Partial<MiniAppFunctionsManifest>;
    const dir = (rawFn.dir ?? 'functions').trim().replace(/^\.\//, '').replace(/\/+$/, '');
    if (!dir || dir.startsWith('/') || dir.includes('..') || dir.includes('\\')) {
      throw new Error(`云函数目录路径非法：${rawFn.dir}`);
    }
    const routes = Array.isArray(rawFn.routes)
      ? Array.from(
          new Set(
            rawFn.routes
              .filter((r): r is string => typeof r === 'string')
              .map((r) => r.trim())
              .filter(Boolean),
          ),
        )
      : [];
    if (routes.length === 0 || routes.length > 16) {
      throw new Error('manifest.functions.routes 需声明 1~16 个云函数路由名');
    }
    for (const r of routes) {
      if (!FN_ROUTE_PATTERN.test(r)) {
        throw new Error(`云函数路由名非法（仅支持字母、数字、下划线与短横线）：${r}`);
      }
    }
    const allowStreaming = Boolean(rawFn.allowStreaming);
    const maxTimeout = allowStreaming ? 60_000 : 10_000;
    const defaultTimeout = allowStreaming ? 30_000 : 5_000;
    const rawTimeout = typeof rawFn.timeoutMs === 'number' && Number.isFinite(rawFn.timeoutMs)
      ? Math.floor(rawFn.timeoutMs)
      : defaultTimeout;
    const timeoutMs = Math.min(Math.max(rawTimeout, 1_000), maxTimeout);
    if (!scopes.includes('cloud.functions')) {
      throw new Error('声明了 manifest.functions 时，必须在 permissions.scopes 中添加 cloud.functions');
    }
    functionsConfig = {
      dir,
      timeoutMs,
      allowStreaming,
      routes,
    };
  }

  return {
    schemaVersion,
    id,
    name,
    version,
    type,
    engine,
    entry,
    ...(icon ? { icon } : {}),
    description,
    tags,
    window: {
      defaultMode,
      supportedModes,
      sidepanelWidth,
      width,
      height,
      resizable: rawWin.resizable ?? true,
      ...(rawWin.aspectRatio ? { aspectRatio: rawWin.aspectRatio } : {}),
      allowFullscreen: rawWin.allowFullscreen ?? true,
    },
    runtime: {
      crossOriginIsolated: Boolean(rawRt.crossOriginIsolated),
      isolationPolicy,
      pointerLock: Boolean(rawRt.pointerLock),
      gamepad: rawRt.gamepad ?? true,
      ...(rawRt.minOrbitVersion ? { minOrbitVersion: rawRt.minOrbitVersion } : {}),
    },
    permissions: {
      scopes,
      networkDomains,
    },
    ...(functionsConfig ? { functions: functionsConfig } : {}),
  };
}

function normalizeZipEntryPath(raw: string): string {
  const replaced = raw.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!replaced || replaced.includes('\0')) {
    throw new Error('压缩包包含非法空路径');
  }
  if (replaced.startsWith('/')) {
    throw new Error(`压缩包禁止包含绝对路径：${raw}`);
  }
  if (replaced.length >= 2 && replaced[1] === ':') {
    throw new Error(`压缩包禁止包含盘符路径：${raw}`);
  }
  for (const seg of replaced.split('/')) {
    if (seg === '..') {
      throw new Error(`检测到路径穿越风险条目：${raw}`);
    }
  }
  return replaced;
}

function readZipEntryBuffer(zipfile: yauzl.ZipFile, entry: Entry, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (err, stream) => {
      if (err || !stream) {
        reject(err ?? new Error('无法读取压缩包条目'));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      stream.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) {
          stream.destroy();
          reject(new Error('文件体积超限'));
          return;
        }
        chunks.push(chunk);
      });
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
  });
}

/** 校验上传的 ZIP/.lecapp 构建包安全性与 orbit.manifest.json 合规性。 */
export function validateZipBundle(data: Buffer): Promise<ValidatedZipBundle> {
  if (data.length > MINIAPP_MAX_BUNDLE_BYTES) {
    return Promise.reject(new Error('构建包超过 100MB 上限，请改用 GitHub Releases 导入方式'));
  }

  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(data, { lazyEntries: true, decodeStrings: true }, (openErr, zipfile) => {
      if (openErr || !zipfile) {
        reject(new Error(`无效的 ZIP 压缩包：${openErr?.message ?? '无法解析'}`));
        return;
      }

      const files: Array<{ entry: Entry; name: string }> = [];
      let totalUncompressed = 0;
      let settled = false;

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        zipfile.close();
        reject(err);
      };

      zipfile.on('error', (err) => {
        if (/relative path|absolute path|\.\./i.test(err.message)) {
          fail(new Error(`检测到路径穿越或非法路径条目：${err.message}`));
          return;
        }
        fail(new Error(`无效的 ZIP 压缩包：${err.message}`));
      });
      zipfile.on('entry', (entry: Entry) => {
        const rawName = entry.fileName;
        if (
          rawName.startsWith('__MACOSX/') ||
          rawName === '__MACOSX' ||
          rawName.endsWith('/.DS_Store') ||
          rawName === '.DS_Store'
        ) {
          zipfile.readEntry();
          return;
        }

        let norm: string;
        try {
          norm = normalizeZipEntryPath(rawName);
        } catch (err) {
          fail(err as Error);
          return;
        }

        if (norm.endsWith('/')) {
          zipfile.readEntry();
          return;
        }

        // 检测 Unix 符号链接（externalFileAttributes 高 16 位为 POSIX mode）
        const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
        if (unixMode === 0o120000) {
          fail(new Error(`安全校验失败：压缩包禁止包含符号链接 (${rawName})`));
          return;
        }

        totalUncompressed += entry.uncompressedSize;
        if (totalUncompressed > MINIAPP_MAX_UNCOMPRESSED_BYTES) {
          fail(new Error('解压总体积超过 250MB 安全上限'));
          return;
        }
        files.push({ entry, name: norm });
        if (files.length > MINIAPP_MAX_FILE_COUNT) {
          fail(new Error(`压缩包文件数量超过 ${MINIAPP_MAX_FILE_COUNT} 上限`));
          return;
        }
        zipfile.readEntry();
      });

      zipfile.on('end', () => {
        void (async () => {
          try {
            if (files.length === 0) {
              throw new Error('压缩包内没有任何文件');
            }

            // 自动剥离单层外包目录（如 macOS 打包产生的 my-app/orbit.manifest.json）
            let stripPrefix = '';
            const hasRootManifest = files.some((f) => f.name === 'orbit.manifest.json');
            if (!hasRootManifest) {
              const nested = files.filter((f) => f.name.endsWith('/orbit.manifest.json'));
              if (nested.length === 1) {
                const candidate = nested[0].name.slice(0, -'orbit.manifest.json'.length);
                if (files.every((f) => f.name.startsWith(candidate))) {
                  stripPrefix = candidate;
                }
              }
            }

            const fileMap = new Map<string, Entry>();
            for (const f of files) {
              fileMap.set(f.name.slice(stripPrefix.length), f.entry);
            }

            const manifestEntry = fileMap.get('orbit.manifest.json');
            if (!manifestEntry) {
              throw new Error('压缩包根目录缺少 orbit.manifest.json');
            }
            const manifestBuf = await readZipEntryBuffer(zipfile, manifestEntry, 512 * 1024);
            let parsedRaw: Partial<MiniAppManifest>;
            try {
              parsedRaw = JSON.parse(manifestBuf.toString('utf8')) as Partial<MiniAppManifest>;
            } catch (err) {
              throw new Error(
                `orbit.manifest.json JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
              );
            }

            const manifest = normalizeAndValidateManifest(parsedRaw);
            if (!fileMap.has(manifest.entry)) {
              throw new Error(`压缩包缺少清单声明的入口文件：${manifest.entry}`);
            }

            const result: ValidatedZipBundle = {
              manifest,
              sha256: createHash('sha256').update(data).digest('hex'),
              compressedBytes: data.length,
              uncompressedBytes: totalUncompressed,
              fileCount: files.length,
            };

            // 可选提取应用图标
            if (manifest.icon && fileMap.has(manifest.icon)) {
              try {
                const iconBuf = await readZipEntryBuffer(
                  zipfile,
                  fileMap.get(manifest.icon)!,
                  MINIAPP_MAX_ICON_BYTES,
                );
                if (iconBuf.length > 0) {
                  if (extname(manifest.icon).toLowerCase() === '.svg') {
                    result.iconBytes = iconBuf;
                    result.iconContentType = 'image/svg+xml';
                    result.iconExt = '.svg';
                  } else {
                    const detected = detectImageType(iconBuf);
                    if (detected && detected.contentType !== 'image/gif') {
                      result.iconBytes = iconBuf;
                      result.iconContentType = detected.contentType;
                      result.iconExt = detected.ext;
                    }
                  }
                }
              } catch {
                // 图标提取失败不阻塞包上传
              }
            }

            // 可选提取并静态安全扫描 Orbit 托管云函数目录（支持 .ts/.js/.mjs/.json/.wasm）
            if (manifest.functions) {
              const fnPrefix = `${manifest.functions.dir}/`;
              const fnEntries: Array<{ relPath: string; entry: Entry }> = [];
              for (const [entryPath, entry] of fileMap.entries()) {
                if (!entryPath.startsWith(fnPrefix)) continue;
                const relPath = entryPath.slice(fnPrefix.length);
                if (!relPath || relPath.startsWith('.') || relPath.includes('/.')) continue;
                const ext = extname(relPath).toLowerCase();
                if (!FN_ALLOWED_EXTS.has(ext)) {
                  throw new Error(
                    `云函数目录包含不支持的文件类型（${entryPath}），仅允许 .ts / .js / .mjs / .json / .wasm`,
                  );
                }
                fnEntries.push({ relPath, entry });
              }

              if (fnEntries.length === 0) {
                throw new Error(`manifest.functions 声明的目录 ${manifest.functions.dir}/ 为空`);
              }
              if (fnEntries.length > MINIAPP_MAX_FN_FILE_COUNT) {
                throw new Error(`云函数文件数超过上限（最多 ${MINIAPP_MAX_FN_FILE_COUNT} 个文件）`);
              }

              const sources: NormalizedFunctionSource[] = [];
              let fnTotalBytes = 0;
              for (const item of fnEntries) {
                const buf = await readZipEntryBuffer(zipfile, item.entry, MINIAPP_MAX_FN_SINGLE_BYTES);
                fnTotalBytes += buf.length;
                if (fnTotalBytes > MINIAPP_MAX_FN_TOTAL_BYTES) {
                  throw new Error('云函数目录总体积超过 5MB 上限');
                }
                sources.push({ relPath: item.relPath, buffer: buf });
              }

              result.functionBundle = buildValidatedFunctionBundle(manifest, sources);
            }

            if (!settled) {
              settled = true;
              zipfile.close();
              resolve(result);
            }
          } catch (err) {
            fail(err as Error);
          }
        })();
      });

      zipfile.readEntry();
    });
  });
}

interface NormalizedFunctionSource {
  relPath: string;
  buffer: Buffer;
}

const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_FN_SINGLE_BASE64_LEN = Math.ceil(MINIAPP_MAX_FN_SINGLE_BYTES / 3) * 4;

/** 规范化并严格校验云函数相对路径，拦截绝对路径、路径穿越、盘符前缀与隐藏路径段。 */
function normalizeFunctionRelativePath(rawPath: string): string {
  const normalized = rawPath.trim().replace(/\\/g, '/');
  if (
    !normalized ||
    normalized.includes('\0') ||
    normalized.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalized)
  ) {
    throw new Error(`云函数文件路径非法（${rawPath}）：禁止绝对路径或空路径`);
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.')) {
      throw new Error(`云函数文件路径非法（${rawPath}）：禁止路径穿越、空段或隐藏路径`);
    }
  }
  return segments.join('/');
}

/** 复用核心校验：文件数/大小上限、扩展名白名单、路由入口、静态安全扫描与 SHA256 计算。 */
function buildValidatedFunctionBundle(
  manifest: MiniAppManifest,
  rawSources: readonly NormalizedFunctionSource[],
): ExtractedFunctionBundle {
  const fnCfg = manifest.functions;
  if (!fnCfg) {
    throw new Error('manifest 未声明 functions 配置，禁止上传云函数源码');
  }
  if (rawSources.length === 0) {
    throw new Error(`manifest.functions 声明的目录 ${fnCfg.dir}/ 为空`);
  }
  if (rawSources.length > MINIAPP_MAX_FN_FILE_COUNT) {
    throw new Error(`云函数文件数超过上限（最多 ${MINIAPP_MAX_FN_FILE_COUNT} 个文件）`);
  }

  const seenPaths = new Set<string>();
  const normalizedSources: NormalizedFunctionSource[] = [];
  for (const item of rawSources) {
    const relPath = normalizeFunctionRelativePath(item.relPath);
    const displayPath = `${fnCfg.dir}/${relPath}`;
    const ext = extname(relPath).toLowerCase();
    if (!FN_ALLOWED_EXTS.has(ext)) {
      throw new Error(
        `云函数目录包含不支持的文件类型（${displayPath}），仅允许 .ts / .js / .mjs / .json / .wasm`,
      );
    }
    const dedupKey = relPath.toLowerCase();
    if (seenPaths.has(dedupKey)) {
      throw new Error(`云函数存在重复文件路径（${relPath}）`);
    }
    seenPaths.add(dedupKey);
    normalizedSources.push({ relPath, buffer: item.buffer });
  }

  normalizedSources.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const relSet = new Set(normalizedSources.map((f) => f.relPath));
  for (const route of fnCfg.routes) {
    const hasEntry =
      relSet.has(`${route}.ts`) ||
      relSet.has(`${route}.js`) ||
      relSet.has(`${route}.mjs`);
    if (!hasEntry) {
      throw new Error(
        `云函数路由 "${route}" 缺少入口文件（需提供 ${fnCfg.dir}/${route}.ts 或 .js/.mjs）`,
      );
    }
  }

  const storedFiles: StoredFunctionFile[] = [];
  let fnTotalBytes = 0;
  const bundleHash = createHash('sha256');
  for (const item of normalizedSources) {
    const displayPath = `${fnCfg.dir}/${item.relPath}`;
    if (item.buffer.length > MINIAPP_MAX_FN_SINGLE_BYTES) {
      throw new Error(`云函数文件 ${displayPath} 超过单文件 2MB 上限`);
    }
    fnTotalBytes += item.buffer.length;
    if (fnTotalBytes > MINIAPP_MAX_FN_TOTAL_BYTES) {
      throw new Error('云函数目录总体积超过 5MB 上限');
    }
    const ext = extname(item.relPath).toLowerCase();
    const isBinary = ext === '.wasm';
    if (FN_CODE_EXTS.has(ext)) {
      scanFunctionSourceSafety(item.buffer.toString('utf8'), displayPath);
    }
    const contentBase64 = item.buffer.toString('base64');
    bundleHash.update(item.relPath).update('\0').update(item.buffer).update('\0');
    storedFiles.push({
      path: item.relPath,
      contentBase64,
      isBinary,
      sizeBytes: item.buffer.length,
    });
  }

  return {
    routes: fnCfg.routes,
    files: storedFiles,
    timeoutMs: fnCfg.timeoutMs,
    allowStreaming: fnCfg.allowStreaming,
    sha256: bundleHash.digest('hex'),
  };
}

/**
 * 校验外部直接提交的云函数文件清单（供 GitHub Releases 大包导入通道复用）：
 * - Base64 解码前先卡单文件与总大小字节上限防内存滥用；
 * - 复用与直传 ZIP 完全一致的路径安全、白名单、路由入口与静态源码扫描规则。
 */
export function validateRawFunctionFiles(
  manifest: MiniAppManifest,
  rawFiles: readonly RawFunctionFileInput[],
): ExtractedFunctionBundle {
  const fnCfg = manifest.functions;
  if (!fnCfg) {
    throw new Error('manifest 未声明 functions 配置，禁止上传云函数源码');
  }
  if (rawFiles.length === 0) {
    throw new Error(`manifest.functions 已声明，请随表单附带 ${fnCfg.dir}/ 云函数源码文件`);
  }
  if (rawFiles.length > MINIAPP_MAX_FN_FILE_COUNT) {
    throw new Error(`云函数文件数超过上限（最多 ${MINIAPP_MAX_FN_FILE_COUNT} 个文件）`);
  }

  const sources: NormalizedFunctionSource[] = [];
  let decodedTotalBytes = 0;
  for (const item of rawFiles) {
    const relPath = normalizeFunctionRelativePath(item.path);
    const displayPath = `${fnCfg.dir}/${relPath}`;
    const rawB64 = item.contentBase64;
    // 解码与空白清洗前先卡原始字符串长度，避免超大空白载荷消耗内存与正则耗时
    if (rawB64.length > MAX_FN_SINGLE_BASE64_LEN + 4096) {
      throw new Error(`云函数文件 ${displayPath} 超过单文件 2MB 上限`);
    }
    const compact = rawB64.replace(/\s+/g, '');
    if (!compact) {
      throw new Error(`云函数文件 ${displayPath} 内容不能为空`);
    }
    if (compact.length > MAX_FN_SINGLE_BASE64_LEN) {
      throw new Error(`云函数文件 ${displayPath} 超过单文件 2MB 上限`);
    }
    if (!STRICT_BASE64_RE.test(compact)) {
      throw new Error(`云函数文件 ${displayPath} 的 Base64 编码格式非法`);
    }
    const buf = Buffer.from(compact, 'base64');
    if (buf.length > MINIAPP_MAX_FN_SINGLE_BYTES) {
      throw new Error(`云函数文件 ${displayPath} 超过单文件 2MB 上限`);
    }
    decodedTotalBytes += buf.length;
    if (decodedTotalBytes > MINIAPP_MAX_FN_TOTAL_BYTES) {
      throw new Error('云函数目录总体积超过 5MB 上限');
    }
    sources.push({ relPath, buffer: buf });
  }

  return buildValidatedFunctionBundle(manifest, sources);
}

/** 校验 GitHub Releases 大包导入地址合法性。 */
export function isAllowedGitHubReleaseUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return (
      host === 'github.com' ||
      host === 'objects.githubusercontent.com' ||
      host.endsWith('.githubusercontent.com')
    );
  } catch {
    return false;
  }
}
