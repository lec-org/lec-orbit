import { DesktopUpdateStage } from '../../src/shared/business-enums';
/**
 * Orbit 客户端 GitHub Releases 自动更新与应用内一键「重启以更新」：
 * - 优先读取零限流 GitHub Releases CDN 托管的 latest-mac.yml / latest.yml（含 sha512 校验值），
 *   彻底规避校园网共享出口 IP 触发 api.github.com 匿名 403 限流；
 * - Windows：electron-updater 直连 generic CDN 源，点击「重启以更新」先标记退出态防托盘拦截，
 *   再执行 quitAndInstall(true, true) 静默覆盖并自动重启（降级直链 .exe 同样支持静默重启更新）；
 * - macOS：无需 $99 苹果签名即可实现真正「重启以更新」——流式下载 .zip → 校验 sha512 →
 *   后台 ditto 静默解压校验 + xattr 预清隔离 → 点击后拉起脱离父进程的原子替换脚本（带失败自动回滚）
 *   并在 2 秒内自动拉起新版本；若运行在只读 DMG 卷或隔离沙箱中则自动回退打开 .dmg。
 */
import { app, net, powerMonitor, shell } from 'electron';
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { WindowsReleaseProvider } from './windowsReleaseProvider';
import type { UpdateChangelog, UpdateCheckResult } from '../../src/shared/ipc';
import {
  buildChangelogFromCommits,
  parseReleaseNotesToChangelog,
  type RawCommitInput,
} from '../../src/shared/updateChangelog';
import {
  buildMacSelfReplaceScript,
  compareSemver,
  parseLatestManifestYaml,
  resolveMacAppBundlePath,
  type ParsedLatestManifest,
  type ReleaseAssetInfo,
} from './manifest';
import { GITHUB_REPO } from './releaseUpdaterShared';
import type { GitHubReleasePayload, GitHubComparePayload } from './releaseUpdaterShared';
export type { OrbitUpdaterOptions } from './releaseUpdaterShared';

export { compareSemver, parseLatestManifestYaml };

export async function orbitUpdater_getVersionChangelog(this: any, version?: string, fromVersion?: string): Promise<UpdateChangelog | null> {
    const cleanVersion = (version || app.getVersion()).trim().replace(/^v/i, '');
    if (!cleanVersion) return null;
    const cacheKey = `${cleanVersion}@${fromVersion?.replace(/^v/i, '') ?? ''}`;
    const cached = this.changelogCache.get(cacheKey);
    if (cached) return cached;

    const releaseUrl = `https://github.com/${GITHUB_REPO}/releases/tag/v${cleanVersion}`;

    // 1. 优先从 GitHub Releases CDN 下载 CI 生成的 release-changelog.json（零 API 限流）
    try {
      const cdnRes = await net.fetch(
        `https://github.com/${GITHUB_REPO}/releases/download/v${encodeURIComponent(cleanVersion)}/release-changelog.json`,
        {
          cache: 'no-store',
          headers: { 'User-Agent': `Orbit-Desktop/${app.getVersion()}` },
        },
      );
      if (cdnRes.ok) {
        const parsed = (await cdnRes.json()) as Partial<UpdateChangelog>;
        if (Array.isArray(parsed.items)) {
          const result: UpdateChangelog = {
            version: parsed.version || cleanVersion,
            previousVersion: parsed.previousVersion || fromVersion?.replace(/^v/i, ''),
            publishedAt: parsed.publishedAt,
            releaseUrl: parsed.releaseUrl || releaseUrl,
            compareUrl: parsed.compareUrl,
            summary: parsed.summary,
            rawNotes: parsed.rawNotes,
            items: parsed.items,
            contributors: Array.isArray(parsed.contributors) ? parsed.contributors : [],
          };
          this.changelogCache.set(cacheKey, result);
          return result;
        }
      }
    } catch {
      // 忽略 CDN 缺失，进入回退策略
    }

    // 2. 回退 GitHub Releases API + Compare API（历史版本无 release-changelog.json 时自动解析 PR/提交与作者）
    let releaseBody: string | undefined;
    let publishedAt: string | undefined;
    let fallbackAuthor: { githubLogin?: string; name?: string; avatar?: string } | undefined;
    let parsedFromNotes: UpdateChangelog | null = null;
    try {
      const res = await net.fetch(
        `https://api.github.com/repos/${GITHUB_REPO}/releases/tags/v${encodeURIComponent(cleanVersion)}`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `Orbit-Desktop/${app.getVersion()}`,
          },
        },
      );
      if (res.ok) {
        const data = (await res.json()) as GitHubReleasePayload;
        releaseBody = (data.body || '').trim() || undefined;
        publishedAt = data.published_at || undefined;
        if (data.author?.login) {
          fallbackAuthor = {
            githubLogin: data.author.login,
            name: data.author.login,
            avatar: data.author.avatar_url,
          };
        }
        parsedFromNotes = parseReleaseNotesToChangelog({
          version: cleanVersion,
          previousVersion: fromVersion,
          publishedAt,
          releaseUrl: data.html_url || releaseUrl,
          rawNotes: releaseBody,
          fallbackAuthor,
        });
      }
    } catch {
      // 忽略网络异常
    }

    const baseVersion = (fromVersion || parsedFromNotes?.previousVersion)?.trim().replace(/^v/i, '');
    if (baseVersion && baseVersion !== cleanVersion) {
      try {
        const cmpRes = await net.fetch(
          `https://api.github.com/repos/${GITHUB_REPO}/compare/v${encodeURIComponent(baseVersion)}...v${encodeURIComponent(cleanVersion)}`,
          {
            headers: {
              Accept: 'application/vnd.github+json',
              'User-Agent': `Orbit-Desktop/${app.getVersion()}`,
            },
          },
        );
        if (cmpRes.ok) {
          const cmp = (await cmpRes.json()) as GitHubComparePayload;
          if (Array.isArray(cmp.commits) && cmp.commits.length > 0) {
            const rawCommits: RawCommitInput[] = cmp.commits.map((c) => ({
              sha: c.sha,
              message: c.commit?.message || '',
              authorName: c.commit?.author?.name || c.author?.login,
              authorLogin: c.author?.login,
              authorAvatar: c.author?.avatar_url,
              committedAt: c.commit?.author?.date,
              url: c.html_url,
            }));
            const built = buildChangelogFromCommits({
              version: cleanVersion,
              previousVersion: baseVersion,
              publishedAt,
              releaseUrl: parsedFromNotes?.releaseUrl || releaseUrl,
              compareUrl:
                cmp.html_url ||
                `https://github.com/${GITHUB_REPO}/compare/v${baseVersion}...v${cleanVersion}`,
              rawNotes: releaseBody,
              commits: rawCommits,
              fallbackAuthor,
            });
            this.changelogCache.set(cacheKey, built);
            return built;
          }
        }
      } catch {
        // Compare API 不可用时继续使用 Release Notes 解析结果
      }
    }

    if (parsedFromNotes && (parsedFromNotes.items.length > 0 || parsedFromNotes.rawNotes)) {
      this.changelogCache.set(cacheKey, parsedFromNotes);
      return parsedFromNotes;
    }

    // 3. 开发态本地 Git 兜底：方便本地预览当前版本的真实提交与 @成员 映射
    if (!app.isPackaged) {
      const localChangelog = await this.buildLocalDevChangelog(cleanVersion, releaseUrl).catch(() => null);
      if (localChangelog) {
        this.changelogCache.set(cacheKey, localChangelog);
        return localChangelog;
      }
    }

    return {
      version: cleanVersion,
      previousVersion: fromVersion?.replace(/^v/i, ''),
      releaseUrl,
      items: [],
      contributors: [],
    };
  }
export async function orbitUpdater_download(this: any, options?: { silent?: boolean }): Promise<UpdateCheckResult> {
    if (this.downloading) return this.state;
    const silent = Boolean(options?.silent);
    this.silentDownloading = silent;

    // 1. 支持原生自动安装（Windows NSIS / 已签名 macOS）-> 走 electron-updater（已指向零限流 CDN）
    if (this.supportsNativeAutoInstall()) {
      this.downloading = true;
      this.ensureAutoUpdaterInit();
      this.updateState({ stage: DesktopUpdateStage.Downloading, progressPercent: 0, errorMessage: undefined });
      try {
        await autoUpdater.checkForUpdates();
        await autoUpdater.downloadUpdate();
        return this.state;
      } catch (err) {
        this.downloading = false;
        // 若原生 autoUpdater 失败且存在直链资产，自动降级为应用内直链进度下载
        if (!this.state.assetUrl) {
          this.silentDownloading = false;
          if (silent && this.state.available) {
            return this.updateState({
              stage: DesktopUpdateStage.Available,
              progressPercent: undefined,
              errorMessage: undefined,
            });
          }
          return this.updateState({
            stage: DesktopUpdateStage.Error,
            errorMessage: err instanceof Error ? err.message : '下载更新失败，请稍后重试。',
          });
        }
      }
    }

    // 2. 应用内流式下载 GitHub Release 对应平台资产（macOS .zip 原位预解压 / Windows .exe / .dmg）
    const assetUrl = this.state.assetUrl;
    if (!assetUrl) {
      this.silentDownloading = false;
      if (!silent && this.state.releaseUrl) {
        await shell.openExternal(this.state.releaseUrl);
      }
      return this.state;
    }

    this.downloading = true;
    this.downloadedViaAutoUpdater = false;
    this.stagedMacUpdate = null;
    this.updateState({ stage: DesktopUpdateStage.Downloading, progressPercent: 0, errorMessage: undefined });

    const replaceableMacAppPath = this.getReplaceableMacAppPath();
    const safeFileName = (this.state.assetName || `Orbit-${this.state.latestVersion || 'latest'}.dmg`).replace(
      /[^a-zA-Z0-9._-]/g,
      '_',
    );
    const willStageMacZip =
      Boolean(replaceableMacAppPath) && safeFileName.toLowerCase().endsWith('.zip');
    const willDirectWinExe =
      process.platform === 'win32' && safeFileName.toLowerCase().endsWith('.exe');
    const safeVersion = (this.state.latestVersion || 'latest').replace(/[^a-zA-Z0-9._-]/g, '_');

    const workDir =
      willStageMacZip || willDirectWinExe
        ? path.join(app.getPath('temp'), 'orbit-updater', safeVersion)
        : app.getPath('downloads');

    const finalPath = path.join(workDir, safeFileName);
    const partPath = `${finalPath}.part`;

    try {
      const res = await net.fetch(assetUrl, {
        headers: { 'User-Agent': `Orbit-Desktop/${app.getVersion()}` },
      });
      if (!res.ok || !res.body) {
        throw new Error(`下载安装包失败（HTTP ${res.status}）`);
      }

      const totalBytes = Number(res.headers.get('content-length')) || this.state.assetSize || 0;
      fs.mkdirSync(workDir, { recursive: true });
      const fileStream = fs.createWriteStream(partPath);
      const hash = crypto.createHash('sha512');
      const reader = res.body.getReader();

      let received = 0;
      let lastPercent = -1;
      // macOS .zip 下载后还需留 5% 进度给解压与完整性校验
      const maxDownloadPct = willStageMacZip ? 94 : 99;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const buf = Buffer.from(value);
          fileStream.write(buf);
          hash.update(buf);
          received += buf.byteLength;
          if (totalBytes > 0) {
            const pct = Math.min(
              maxDownloadPct,
              Math.round((received / totalBytes) * maxDownloadPct),
            );
            if (pct !== lastPercent) {
              lastPercent = pct;
              this.updateState({ stage: DesktopUpdateStage.Downloading, progressPercent: pct });
            }
          }
        }
      }

      await new Promise<void>((resolve, reject) => {
        fileStream.on('finish', resolve);
        fileStream.on('error', reject);
        fileStream.end();
      });

      // 校验 SHA-512（与 latest-mac.yml / latest.yml 中的 sha512 一致）
      if (this.expectedAssetSha512) {
        const actualSha512 = hash.digest('base64');
        if (actualSha512 !== this.expectedAssetSha512) {
          fs.rmSync(partPath, { force: true });
          throw new Error('安装包完整性校验失败（SHA-512 不匹配），请重新下载。');
        }
      }

      fs.renameSync(partPath, finalPath);

      // macOS 可原位替换：静默解压 .zip 并校验 .app 后直接进入「重启以更新」就绪态
      if (willStageMacZip && replaceableMacAppPath) {
        this.updateState({ stage: DesktopUpdateStage.Downloading, progressPercent: 97 });
        const staged = await this.stageMacZipBundle(finalPath, replaceableMacAppPath, workDir);
        this.stagedMacUpdate = staged;
        this.downloading = false;
        this.silentDownloading = false;
        return this.updateState({
          stage: DesktopUpdateStage.Downloaded,
          progressPercent: 100,
          downloadedFilePath: staged.stagedAppPath,
          canAutoInstall: true,
        });
      }

      this.downloading = false;
      this.silentDownloading = false;
      return this.updateState({
        stage: DesktopUpdateStage.Downloaded,
        progressPercent: 100,
        downloadedFilePath: finalPath,
        canAutoInstall: willDirectWinExe,
      });
    } catch (err) {
      fs.rmSync(partPath, { force: true });
      this.downloading = false;
      this.silentDownloading = false;
      if (silent && this.state.available) {
        return this.updateState({
          stage: DesktopUpdateStage.Available,
          progressPercent: undefined,
          errorMessage: undefined,
        });
      }
      return this.updateState({
        stage: DesktopUpdateStage.Error,
        errorMessage: err instanceof Error ? err.message : '安装包下载中断，请重试。',
      });
    }
  }
