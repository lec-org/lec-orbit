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



export const execFileAsync = promisify(execFile);

export const GITHUB_REPO = process.env.ORBIT_UPDATE_GITHUB_REPO?.trim() || 'lec-org/lec-orbit';

export const LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

export const LATEST_RELEASE_PAGE = `https://github.com/${GITHUB_REPO}/releases/latest`;

export const LATEST_DOWNLOAD_BASE = `https://github.com/${GITHUB_REPO}/releases/latest/download`;

export const EXPECTED_MAC_BUNDLE_ID = 'top.lecspace.orbit';

export const AUTO_CHECK_INITIAL_DELAY_MS = 6_000;

export const AUTO_CHECK_INTERVAL_MS = 30 * 60 * 1000;

// 30 分钟（走零限流 GitHub CDN 清单）
export const AUTO_CHECK_RETRY_DELAY_MS = 2 * 60 * 1000;

// 首次/后台检查失败 2 分钟后重试一次
export const RESUME_CHECK_THROTTLE_MS = 10 * 60 * 1000;

// 休眠唤醒节流 10 分钟

export type GitHubAsset = ReleaseAssetInfo;

export interface GitHubReleasePayload {
  tag_name?: string;
  name?: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  html_url?: string;
  published_at?: string;
  author?: {
    login?: string;
    avatar_url?: string;
  };
  assets?: GitHubAsset[];
}

export interface GitHubComparePayload {
  html_url?: string;
  commits?: Array<{
    sha?: string;
    html_url?: string;
    commit?: {
      message?: string;
      author?: {
        name?: string;
        date?: string;
      };
    };
    author?: {
      login?: string;
      avatar_url?: string;
    } | null;
  }>;
}

export interface StagedMacUpdate {
  targetAppPath: string;
  stagedAppPath: string;
  workDir: string;
}

export interface OrbitUpdaterOptions {
  /** 在重启安装前执行，用于标记主进程正在退出（防止 closeToTray 拦截）、销毁悬浮球与托盘。 */
  onBeforeInstall?: () => void;
}

export function pickPlatformAsset(
  assets: GitHubAsset[] | undefined,
  options?: { preferMacZip?: boolean },
): GitHubAsset | null {
  if (!assets || assets.length === 0) return null;
  const platform = process.platform;
  const arch = process.arch; // arm64 / x64
  const preferMacZip = Boolean(options?.preferMacZip);

  const score = (asset: GitHubAsset): number => {
    const n = asset.name.toLowerCase();
    if (n.endsWith('.blockmap') || n.endsWith('.yml') || n.endsWith('.yaml') || n.endsWith('.sha256')) {
      return -100;
    }
    if (platform === 'darwin') {
      let s = 0;
      const isMacZip =
        n.endsWith('.zip') &&
        (n.includes('mac') || n.includes('darwin') || n.includes('arm64') || n.includes('x64'));
      if (isMacZip) s += preferMacZip ? 40 : 20;
      else if (n.endsWith('.dmg')) s += preferMacZip ? 20 : 40;
      else return -50;
      if (arch === 'arm64' && (n.includes('arm64') || n.includes('aarch64'))) s += 25;
      else if (arch === 'x64' && (n.includes('x64') || n.includes('amd64') || n.includes('intel'))) s += 25;
      else if (n.includes('universal')) s += 15;
      else if (arch === 'arm64' && (n.includes('x64') || n.includes('intel'))) s -= 20;
      else if (arch === 'x64' && n.includes('arm64')) s -= 20;
      return s;
    }
    if (platform === 'win32') {
      let s = 0;
      if (n.endsWith('.exe')) s += 40;
      else if (n.endsWith('.msi')) s += 30;
      else return -50;
      if (n.includes('setup') || n.includes('installer')) s += 15;
      if (arch === 'arm64' && n.includes('arm64')) s += 15;
      else if (arch === 'x64' && (n.includes('x64') || !n.includes('arm64'))) s += 15;
      return s;
    }
    // Linux
    if (n.endsWith('.appimage')) return 40;
    if (n.endsWith('.deb')) return 30;
    return -50;
  };

  let best: GitHubAsset | null = null;
  let bestScore = 0;
  for (const asset of assets) {
    const sc = score(asset);
    if (sc > bestScore) {
      bestScore = sc;
      best = asset;
    }
  }
  return best;
}
