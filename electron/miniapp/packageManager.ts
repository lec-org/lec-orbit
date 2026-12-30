import { MiniAppInstallStage } from '../../src/shared/business-enums';
/**
 * 工坊离线包管理器：
 * - 发现随客户端内置的种子模板 Demo（resources/seed-apps/*）
 * - 本地开发目录 Manifest 解析与 ZIP 上传包预检
 * - 线上包（RustFS 或 GitHub Releases）下载、SHA256 完整性校验、原子解压与磁盘 LRU/缓存清理
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import {
  MINIAPP_INSTALL_CANCELLED_MESSAGE,
  MINIAPP_MAX_BUNDLE_BYTES,
  OrbitAppManifestSchema,
  type InstalledMiniAppRecord,
  type MiniAppBuiltinItem,
  type MiniAppInstallProgress,
  type OrbitAppManifest,
} from '../../src/shared/miniapp';
import type { LocalDB } from '../storage/localDb';
import { extractZipFileSafelyAsync, inspectZipBundle, type ExtractZipResult } from './zipExtractor';

const GITHUB_MAX_BUNDLE_BYTES = 500 * 1024 * 1024; // GitHub Releases 大包兜底上限 500MB
const GITHUB_MAX_UNCOMPRESSED_BYTES = 800 * 1024 * 1024;
const MIRROR_INACTIVITY_TIMEOUT_MS = 15_000;

/** 已安装应用构建目录的磁盘配额；超限后按 lastOpenedAt 自动淘汰最久未使用且未运行的缓存。 */
export const MINIAPP_CACHE_QUOTA_BYTES = 2 * 1024 * 1024 * 1024;

interface RemoteInstallParams {
  verifyOverlay?: (manifest: OrbitAppManifest, sha256: string, signal: AbortSignal) => Promise<void>;
  appId: string;
  version: string;
  sourceType?: string;
  bundleUrl: string;
  mirrorBundleUrl?: string;
  bundleSha256?: string;
}

type InstallProgressUpdate = Omit<MiniAppInstallProgress, 'appId' | 'version'>;

export class MiniAppInstallCancelledError extends Error {
  constructor(readonly appId: string) {
    super(MINIAPP_INSTALL_CANCELLED_MESSAGE);
    this.name = 'MiniAppInstallCancelledError';
  }
}

export function isMiniAppInstallCancelledError(error: unknown): boolean {
  return error instanceof MiniAppInstallCancelledError;
}

function isGitHubDownloadUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return (
      u.hostname === 'github.com' ||
      u.hostname.endsWith('.githubusercontent.com') ||
      u.hostname === 'objects.githubusercontent.com'
    );
  } catch {
    return false;
  }
}

function isHttpDownloadUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function getDirSizeBytes(dirPath: string): number {
  let total = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += getDirSizeBytes(full);
      } else if (entry.isFile()) {
        total += fs.statSync(full).size;
      }
    }
  } catch {
    // 忽略不可读目录
  }
  return total;
}

export class MiniAppPackageManager {
  // The container manager mounts at most one installed build per app.
  private readonly mountedDirs = new Map<string, string>();
  private readonly appsRootDir: string;
  private readonly pendingAppOperations = new Map<string, {
    controller?: AbortController;
    settled: Promise<unknown>;
  }>();
  private pendingCacheClear?: Promise<{ freedBytes: number }>;
  private pendingCachePrune: Promise<void> = Promise.resolve();

  constructor(
    userDataDir: string,
    private readonly localDb: LocalDB,
    private readonly builtinSearchDirs: string[],
    private readonly mirrorInactivityTimeoutMs: number = MIRROR_INACTIVITY_TIMEOUT_MS,
    private readonly cacheQuotaBytes: number = MINIAPP_CACHE_QUOTA_BYTES,
  ) {
    this.appsRootDir = path.join(userDataDir, 'mini-apps');
    fs.mkdirSync(this.appsRootDir, { recursive: true });
  }

  /** 扫描客户端自带的内置种子验证 Demo（如开发者工具箱 & 引擎能力探针小游戏）。 */
  listBuiltins(): MiniAppBuiltinItem[] {
    const seen = new Set<string>();
    const results: MiniAppBuiltinItem[] = [];

    for (const baseDir of this.builtinSearchDirs) {
      if (!baseDir || !fs.existsSync(baseDir)) continue;
      let children: fs.Dirent[];
      try {
        children = fs.readdirSync(baseDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const dirent of children) {
        if (!dirent.isDirectory()) continue;
        const appDir = path.join(baseDir, dirent.name);
        const manifestFile = path.join(appDir, 'orbit.manifest.json');
        if (!fs.existsSync(manifestFile)) continue;
        try {
          const parsed = OrbitAppManifestSchema.parse(
            JSON.parse(fs.readFileSync(manifestFile, 'utf8')),
          );
          if (seen.has(parsed.id)) continue;
          const entryPath = path.resolve(appDir, parsed.entry);
          if (!fs.existsSync(entryPath)) continue;
          seen.add(parsed.id);
          results.push({
            appId: parsed.id,
            manifest: parsed,
            dirPath: appDir,
            badgeText: '内置示例',
          });
        } catch (err) {
          console.warn(`[orbit:hub] skip invalid builtin app in ${appDir}:`, err);
        }
      }
    }

    return results.sort((a, b) => a.appId.localeCompare(b.appId));
  }

  findBuiltin(appId: string): MiniAppBuiltinItem | null {
    return this.listBuiltins().find((item) => item.appId === appId) ?? null;
  }

  /** 读取本地文件夹的 orbit.manifest.json（用于开发者本地目录调试）。 */
  readLocalDirManifest(dirPath: string): OrbitAppManifest {
    const resolved = path.resolve(dirPath);
    const manifestPath = path.join(resolved, 'orbit.manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error('所选目录缺少 orbit.manifest.json 文件');
    }
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      throw new Error('orbit.manifest.json 解析失败，请检查 JSON 语法');
    }
    const manifest = OrbitAppManifestSchema.parse(raw);
    const entryPath = path.resolve(resolved, manifest.entry);
    if (!fs.existsSync(entryPath)) {
      throw new Error(`目录中未找到声明的入口文件：${manifest.entry}`);
    }
    return manifest;
  }

  /** 读取本地 ZIP 文件并预检 Manifest（用于上传前客户端静态校验）。 */
  inspectLocalZipFile(filePath: string): { manifest: OrbitAppManifest; sizeBytes: number } {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      throw new Error('请选择有效的 ZIP / .lecapp 压缩文件');
    }
    if (stat.size > MINIAPP_MAX_BUNDLE_BYTES) {
      throw new Error(
        `文件体积 ${(stat.size / 1024 / 1024).toFixed(1)} MB 超出单包 100 MB 上限，建议使用 GitHub Releases 导入方式。`,
      );
    }
    const buf = fs.readFileSync(filePath);
    const { info } = inspectZipBundle(buf);
    return { manifest: info.manifest, sizeBytes: stat.size };
  }

  listInstalled(): InstalledMiniAppRecord[] {
    return this.localDb.listInstalledApps().filter((rec) => fs.existsSync(rec.installDir));
  }

  getInstalled(appId: string): InstalledMiniAppRecord | null {
    const rec = this.localDb.getInstalledApp(appId);
    if (!rec) return null;
    if (!fs.existsSync(rec.installDir)) {
      this.localDb.removeInstalledApp(appId);
      return null;
    }
    return rec;
  }

  /**
   * 确保线上指定版本已下载并解压到本地磁盘（命中同版本 + 同 SHA256 则零流量复用）。
   */
  ensureRemoteInstalled(
    params: RemoteInstallParams,
    onProgress?: (progress: MiniAppInstallProgress) => void,
  ): Promise<InstalledMiniAppRecord> {
    const { appId, version } = params;
    const reportProgress = onProgress && ((progress: InstallProgressUpdate) =>
      onProgress({ appId, version, ...progress }));
    // 同一应用连续排队的安装共享取消信号，卸载时一起取消。
    const pending = this.pendingAppOperations.get(appId)?.controller;
    const controller = pending && !pending.signal.aborted ? pending : new AbortController();
    return this.queueAppOperation(appId, async () => {
      try {
        const record = await this.installRemote(params, controller.signal, reportProgress);
        controller.signal.throwIfAborted();
        reportProgress?.({ stage: MiniAppInstallStage.Done, percent: 100 });
        return record;
      } catch (error) {
        if (isMiniAppInstallCancelledError(error) || isMiniAppInstallCancelledError(controller.signal.reason)) {
          reportProgress?.({ stage: MiniAppInstallStage.Cancelled, percent: null, message: MINIAPP_INSTALL_CANCELLED_MESSAGE });
          throw new MiniAppInstallCancelledError(appId);
        }
        reportProgress?.({
          stage: MiniAppInstallStage.Error,
          percent: null,
          message: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    }, controller);
  }

  cancelInstall(appId: string): boolean {
    const controller = this.pendingAppOperations.get(appId)?.controller;
    if (!controller || controller.signal.aborted) return false;
    controller.abort(new MiniAppInstallCancelledError(appId));
    return true;
  }

  mountInstalledDir(appId: string, dir: string): void {
    this.mountedDirs.set(appId, dir);
    this.localDb.touchInstalledApp(appId);
  }

  releaseInstalledDir(appId: string): Promise<void> {
    const dir = this.mountedDirs.get(appId);
    if (!dir) return Promise.resolve();
    this.mountedDirs.delete(appId);
    // Serialize with installs, including one that hasn't committed its DB record yet.
    const released = this.queueAppOperation(appId, async () => {
      if (this.localDb.getInstalledApp(appId)?.installDir !== dir && this.mountedDirs.get(appId) !== dir) {
        await fs.promises.rm(dir, { recursive: true, force: true });
      }
    }, this.pendingAppOperations.get(appId)?.controller);
    return released.then(() => {
      void this.requestCachePrune().catch((error) =>
        console.warn('[orbit:hub] cache prune after release failed:', error));
    });
  }

  private queueAppOperation<T>(
    appId: string,
    run: () => T | Promise<T>,
    controller?: AbortController,
  ): Promise<T> {
    const settled = Promise.allSettled([
      this.pendingAppOperations.get(appId)?.settled,
      this.pendingCacheClear,
    ]).then(run).finally(() => {
      if (this.pendingAppOperations.get(appId)?.settled === settled) {
        this.pendingAppOperations.delete(appId);
      }
    });
    this.pendingAppOperations.set(appId, { controller, settled });
    return settled;
  }

  private async installRemote(
    params: RemoteInstallParams,
    signal: AbortSignal,
    onProgress?: (progress: InstallProgressUpdate) => void,
  ): Promise<InstalledMiniAppRecord> {
    signal.throwIfAborted();
    const expectedSha256 = params.bundleSha256?.toLowerCase();
    const existing = this.getInstalled(params.appId);
    if (
      existing &&
      existing.version === params.version &&
      (!expectedSha256 || existing.sha256 === expectedSha256)
    ) {
      this.localDb.touchInstalledApp(params.appId);
      return existing;
    }

    const isGithubSource = params.sourceType === 'github' || isGitHubDownloadUrl(params.bundleUrl);
    const maxBytes = isGithubSource ? GITHUB_MAX_BUNDLE_BYTES : MINIAPP_MAX_BUNDLE_BYTES;
    const maxUncompressedBytes = isGithubSource ? GITHUB_MAX_UNCOMPRESSED_BYTES : undefined;
    const safeVersionDir = params.version.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.+$/, '_');
    const appBaseDir = path.join(this.appsRootDir, params.appId);
    // Fresh publication path even for a republished version; never swap files under a live view.
    const installDir = path.join(appBaseDir, `build-${crypto.randomUUID()}`);
    const tempZipPath = path.join(appBaseDir, `${safeVersionDir}.download.tmp`);

    const candidates: Array<{ url: string; isMirror: boolean }> = [];
    const mirrorUrl = params.mirrorBundleUrl?.trim();
    if (mirrorUrl && mirrorUrl !== params.bundleUrl && isHttpDownloadUrl(mirrorUrl)) {
      candidates.push({ url: mirrorUrl, isMirror: true });
    }
    candidates.push({ url: params.bundleUrl, isMirror: false });

    let record: InstalledMiniAppRecord | undefined;
    try {
      await fs.promises.mkdir(appBaseDir, { recursive: true });
      signal.throwIfAborted();
      let actualSha256 = '';
      for (let idx = 0; idx < candidates.length; idx += 1) {
        const candidate = candidates[idx];
        try {
          signal.throwIfAborted();
          const downloadedSha256 = await this.downloadBundle(
            candidate.url,
            tempZipPath,
            maxBytes,
            signal,
            onProgress,
            candidate.isMirror ? this.mirrorInactivityTimeoutMs : undefined,
          );
          signal.throwIfAborted();
          onProgress?.({ stage: MiniAppInstallStage.Verifying, percent: null });
          signal.throwIfAborted();
          if (expectedSha256 && expectedSha256 !== downloadedSha256) {
            throw new Error('构建包 SHA256 校验不匹配，已拒绝加载');
          }
          actualSha256 = downloadedSha256;
          break;
        } catch (err) {
          if (signal.aborted || isMiniAppInstallCancelledError(err)) {
            throw err;
          }
          if (idx < candidates.length - 1) {
            await fs.promises.rm(tempZipPath, { force: true });
            console.warn(
              `[orbit:hub] mirror download failed for ${params.appId}@${params.version}, falling back to origin:`,
              err,
            );
            continue;
          }
          throw err;
        }
      }

      await extractZipFileSafelyAsync(tempZipPath, installDir, {
        signal,
        expectedAppId: params.appId,
        preverifiedSha256: actualSha256,
        maxCompressedBytes: maxBytes,
        maxUncompressedBytes,
        onProgress: onProgress && (({ extractedFiles, totalFiles, percent }) =>
          onProgress({ stage: MiniAppInstallStage.Extracting, extractedFiles, totalFiles, percent })),
        onBeforeCommit: async (extracted) => {
          await fs.promises.rm(tempZipPath, { force: true });
          signal.throwIfAborted();
          if (params.verifyOverlay) {
            await params.verifyOverlay(extracted.manifest, extracted.sha256, signal);
            signal.throwIfAborted();
          }
          const now = Date.now();
          const nextRecord: InstalledMiniAppRecord = {
            appId: params.appId,
            version: params.version,
            sha256: extracted.sha256,
            sizeBytes: extracted.uncompressedBytes,
            installDir,
            manifest: extracted.manifest,
            installedAt: now,
            lastOpenedAt: now,
          };
          this.localDb.upsertInstalledApp(nextRecord);
          record = nextRecord;
        },
      });
    } finally {
      await fs.promises.rm(tempZipPath, { force: true });
    }

    // 清理同应用旧版本目录，释放磁盘空间
    try {
      for (const item of await fs.promises.readdir(appBaseDir)) {
        const dir = path.join(appBaseDir, item);
        if (dir !== installDir && dir !== this.mountedDirs.get(params.appId)) {
          await fs.promises.rm(dir, { recursive: true, force: true });
        }
      }
    } catch {
      // 忽略清理异常
    }

    await this.requestCachePrune(params.appId);
    return record!;
  }

  private isAppProtected(appId: string, protectedAppId?: string): boolean {
    if (appId === protectedAppId || this.pendingAppOperations.has(appId)) return true;
    const appBaseDir = path.join(this.appsRootDir, appId);
    for (const mountedDir of this.mountedDirs.values()) {
      if (mountedDir === appBaseDir || mountedDir.startsWith(`${appBaseDir}${path.sep}`)) return true;
    }
    return false;
  }

  private requestCachePrune(protectedAppId?: string): Promise<void> {
    const task = this.pendingCachePrune
      .catch(() => undefined)
      .then(() => this.pruneCacheToQuota(protectedAppId));
    this.pendingCachePrune = task.catch(() => undefined);
    return task;
  }

  /** 自动清理孤儿构建目录，并按 lastOpenedAt LRU 淘汰超出磁盘配额的已安装构建。 */
  private async pruneCacheToQuota(protectedAppId?: string): Promise<void> {
    const records = this.localDb.listInstalledApps();
    const knownApps = new Set(records.map((rec) => rec.appId));
    try {
      for (const entry of await fs.promises.readdir(this.appsRootDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (knownApps.has(entry.name) || this.isAppProtected(entry.name, protectedAppId)) continue;
        await fs.promises.rm(path.join(this.appsRootDir, entry.name), { recursive: true, force: true });
      }
    } catch {
      // 目录不存在或暂时不可读时忽略，由下次安装重试
    }

    let totalBytes = getDirSizeBytes(this.appsRootDir);
    if (totalBytes <= this.cacheQuotaBytes) return;

    const candidates = [...records]
      .filter((rec) => !this.isAppProtected(rec.appId, protectedAppId))
      .sort((a, b) =>
        a.lastOpenedAt - b.lastOpenedAt ||
        a.installedAt - b.installedAt ||
        a.appId.localeCompare(b.appId));
    for (const rec of candidates) {
      if (totalBytes <= this.cacheQuotaBytes) break;
      const appBaseDir = path.join(this.appsRootDir, rec.appId);
      if (path.dirname(appBaseDir) !== this.appsRootDir) continue;
      const appBytes = getDirSizeBytes(appBaseDir);
      this.localDb.removeInstalledApp(rec.appId);
      try {
        await fs.promises.rm(appBaseDir, { recursive: true, force: true });
      } catch {
        // 清理失败时保留记录已删除状态，下次安装继续重试
      }
      totalBytes = Math.max(0, totalBytes - appBytes);
      console.info(`[orbit:hub] auto-evicted cached app ${rec.appId}@${rec.version} (${appBytes} bytes)`);
    }

    if (totalBytes > this.cacheQuotaBytes) {
      console.warn(
        `[orbit:hub] miniapp cache exceeds quota after LRU cleanup: ${totalBytes} > ${this.cacheQuotaBytes}`,
      );
    }
  }

  private async downloadBundle(
    bundleUrl: string,
    tempZipPath: string,
    maxBytes: number,
    installSignal: AbortSignal,
    onProgress?: (progress: InstallProgressUpdate) => void,
    inactivityTimeoutMs?: number,
  ): Promise<string> {
    const controller = new AbortController();
    const signal = AbortSignal.any([installSignal, controller.signal]);
    const sizeLimitError = () => new Error(`远程构建包超出允许体积上限 (${Math.round(maxBytes / 1024 / 1024)} MB)`);
    let inactivityTimer: ReturnType<typeof setTimeout> | undefined;
    const resetInactivityTimer = () => {
      if (!inactivityTimeoutMs) return;
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        controller.abort(new Error('镜像源响应或传输超时'));
      }, inactivityTimeoutMs);
    };
    resetInactivityTimer();
    try {
      // 构建包由公开对象存储或 GitHub Releases 分发，下载请求不携带 Orbit 凭据。
      const resp = await fetch(bundleUrl, {
        method: 'GET',
        headers: { Accept: 'application/octet-stream, application/zip, */*' },
        credentials: 'omit',
        redirect: 'follow',
        signal,
      });
      resetInactivityTimer();
      if (!resp.ok || !resp.body) throw new Error(`下载构建包失败（HTTP ${resp.status}）`);

      const encoding = resp.headers.get('content-encoding');
      const contentLength = Number(resp.headers.get('content-length'));
      if (contentLength > maxBytes) throw sizeLimitError();
      const totalBytes = (!encoding || encoding === 'identity') &&
        Number.isSafeInteger(contentLength) && contentLength > 0 ? contentLength : undefined;

      const hash = crypto.createHash('sha256');
      const start = performance.now();
      let receivedBytes = 0;
      let lastProgressAt = -Infinity;
      const reportProgress = (complete = false) => {
        if (!onProgress) return;
        const now = performance.now();
        if (!complete && now - lastProgressAt < 150) return;
        lastProgressAt = now;
        onProgress({
          stage: MiniAppInstallStage.Downloading,
          receivedBytes,
          totalBytes,
          speedBytesPerSec: Math.round(receivedBytes * 1000 / Math.max(1, now - start)),
          percent: totalBytes ? Math.min(100, Math.floor(receivedBytes * 100 / totalBytes)) : null,
        });
      };

      reportProgress();
      signal.throwIfAborted();
      const source = Readable.fromWeb(resp.body as unknown as NodeReadableStream<Uint8Array>);
      await pipeline(
        source,
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            signal.throwIfAborted();
            resetInactivityTimer();
            receivedBytes += chunk.length;
            if (receivedBytes > maxBytes) throw sizeLimitError();
            hash.update(chunk);
            reportProgress();
            yield chunk;
          }
        },
        fs.createWriteStream(tempZipPath),
        { signal },
      );
      reportProgress(true);
      return hash.digest('hex');
    } finally {
      if (inactivityTimer) {
        clearTimeout(inactivityTimer);
      }
      controller.abort();
    }
  }

  uninstall(appId: string, beforeRemoval?: () => void): Promise<void> {
    const install = this.pendingAppOperations.get(appId);
    const removal = this.queueAppOperation(appId, () => {
      beforeRemoval?.();
      this.localDb.deleteAppDataForApp(appId);
      this.localDb.removeInstalledApp(appId);
      const appBaseDir = path.join(this.appsRootDir, appId);
      fs.rmSync(appBaseDir, { recursive: true, force: true });
    });
    install?.controller?.abort(new Error('应用已卸载，安装已取消'));
    return removal;
  }

  clearAllCache(): Promise<{ freedBytes: number }> {
    const operations = [...this.pendingAppOperations.values()];
    this.pendingAppOperations.clear();
    // 后续安装和卸载等本次清理完成，清理只等待此前排队的操作。
    const clear = Promise.allSettled([
      this.pendingCacheClear,
      this.pendingCachePrune,
      ...operations.map(({ settled }) => settled),
    ]).then(() => {
      const freedBytes = getDirSizeBytes(this.appsRootDir);
      for (const rec of this.localDb.listInstalledApps()) {
        this.localDb.removeInstalledApp(rec.appId);
      }
      fs.rmSync(this.appsRootDir, { recursive: true, force: true });
      fs.mkdirSync(this.appsRootDir, { recursive: true });
      return { freedBytes };
    }).finally(() => {
      if (this.pendingCacheClear === clear) this.pendingCacheClear = undefined;
    });
    this.pendingCacheClear = clear;
    for (const { controller } of operations) {
      controller?.abort(new Error('应用缓存已清空，安装已取消'));
    }
    return clear;
  }
}
