import { hasOrbitPermission, OrbitPermission } from '@shared/permissions';

import { MiniAppInstallStage, MiniAppKind, MiniAppPublicationState } from '../../shared/business-enums';

import { AppLaunchState, AppReviewState, WorkspaceDisplayMode } from '../../shared/business-enums';

import { GlassButton } from '@lec-space/ui/button';

/**
 * Orbit「工坊（Hub）」页面：
 * - 统一承载工作室内部小程序与小游戏（支持 Web / Cocos / Unity / Godot）
 * - 支持三态启动与切换：右侧伴随栏（sidepanel）、主区全幅（workspace）、独立窗口（standalone）
 * - 内置本地目录/DevServer 实时调试台 + ZIP 上传（<=100MB RustFS）& GitHub Releases 大包导入 + 审核流
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type JSX } from 'react';

import { Button, IconButton } from '@lec-space/ui/plain-button';

import { OrbitModalDialog } from '@/components/ui/OrbitModalDialog';

import { Empty } from '@lec-space/ui/empty';

import { Input, Textarea } from '@lec-space/ui/input';

import { Callout } from '@lec-space/ui/callout';

import { SegmentedControl } from '@lec-space/ui/segmented-control';

import { GlassTabs } from '@lec-space/ui/tabs';

import { Tag } from '@lec-space/ui/tag';

import { OrbitAlertDialog, OrbitContextMenu, OrbitGlassDropdownMenu, OrbitSearchField } from '@/components/ui';

import { ContextMenuTrigger, ContextMenuItem, ContextMenuContent } from '@lec-space/ui/context-menu';

import { GlassDropdownMenuTrigger, GlassDropdownMenuItem, GlassDropdownMenuContent } from '@lec-space/ui/dropdown-menu';

import { Card } from '@lec-space/ui/plain-card';

import { Badge } from '@lec-space/ui/plain-badge';

import { Field, FieldLabel } from '@lec-space/ui/field';

import { Select } from '@lec-space/ui/plain-select';

import { CopyButton } from '@lec-space/ui/copy-button';

import { Checkbox } from '@lec-space/ui/plain-checkbox';

import { Skeleton } from '@lec-space/ui/skeleton';

import {
  ArrowLeft,
  BarChart3,
  Bug,
  CheckCircle2,
  Cloud,
  Code2,
  ExternalLink,
  FolderOpen,
  Gamepad2,
  HardDrive,
  Layers,
  PanelRight,
  Play,
  Radio,
  RefreshCw,
  ShieldCheck,
  Star,
  Trash2,
  Trophy,
  Upload,
  Users,
  X,
  XCircle,
} from 'lucide-react';

import {
  engineDisplayLabel,
  formatBytesCompact,
  modeDisplayLabel,
  OrbitAppManifestSchema,
  type MiniAppCatalogItem,
  type MiniAppVersionItem,
  type MiniAppDisplayMode,
  type MiniAppEngine,
  type MiniAppInstallProgress,
  type OrbitAppManifest,
  type RunningMiniAppState,
} from '@shared/miniapp';

import { MemberMention } from '@/components/MemberMention';

import { MemberProfileDialog, type MemberProfileSeed } from '@/components/MemberProfileDialog';

import { launchHubApp } from '@/services/hubLaunchFlow';

import { getOrbitClient, isDesktopRuntime } from '@/services/orbitClient';

import { orbitServerApi, type MiniAppLeaderboardItem } from '@/services/orbitServerApi';

import { notifyToast } from '@/services/orbitToast';

import { useHubLaunchStore } from '@/stores/useHubLaunchStore';

import { selectAccountScope } from '@/stores/useOrbitStore';

import { orbitQueries, queryKey } from '@/services/queryCache';

import {
  MiniAppEngagementDialog,
  type MiniAppEngagementTarget,
} from './MiniAppEngagementDialog';

import {
  MiniAppFunctionsDialog,
  type MiniAppFunctionsDialogTarget,
} from './MiniAppFunctionsDialog';

import {
  findMissingFunctionRoutes,
  parseManifestFunctionsPreview,
  readSelectedGitHubFunctionFiles,
  type SelectedGitHubFunctionFile,
} from './githubFunctionsHelper';

import styles from './Hub.module.css';

import { resolveHubExtensionKind } from './hubExtensionUx';
import type { ExtensionKind } from '@shared/extension';



export type HubFilterTab = 'all' | 'tool' | 'minigame' | 'extension' | 'mine' | 'pending';

export type LeaderboardSort = 'composite' | 'rating' | 'plays';

export type LeaderboardTypeFilter = 'all' | 'minigame' | 'miniapp';

export type EngineFilter = 'all' | MiniAppEngine;

export type WorkshopWork = { appId: string; name: string };

export type WorkshopAction = WorkshopWork & (
  | { type: 'withdraw' | 'resubmit' | 'reject'; versionId: string; version: string }
  | { type: 'suspend' }
  | { type: 'delete' }
);

export const workshopActionLabels = {
  reject: { title: '驳回送审', confirm: '确认驳回', success: '已驳回本次送审' },
  withdraw: { title: '撤回送审', confirm: '确认撤回', success: '已撤回送审' },
  resubmit: { title: '重新送审', confirm: '确认送审', success: '已重新送审' },
  suspend: { title: '下架作品', confirm: '确认下架', success: '作品已下架' },
  delete: { title: '删除游戏', confirm: '确认删除', success: '游戏已从工坊移除' },
};

export function describeWorkshopAction(action: WorkshopAction): string {
  if (action.type === 'delete') {
    return `确认后，《${action.name}》将从工坊列表移除。历史版本和云存档会保留，你可以用同一个作品 ID 重新上传。`;
  }
  if (action.type === 'suspend') {
    return `下架后，其他普通成员将无法从工坊打开《${action.name}》。待审更新会同时撤回，历史版本和存档会保留。`;
  }
  const build = `《${action.name}》v${action.version}`;
  if (action.type === 'reject') return build + ' 将被移出审核队列，作者需要重新提交审核。';
  return action.type === 'withdraw'
    ? `撤回后，${build} 将移出待审核队列。你可以从「我的作品」重新送审或上传新版本。`
    : `将 ${build} 的原构建包提交审核。`;
}

export function formatPlayingAgo(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (!Number.isFinite(diffSec) || diffSec < 60) return '刚刚开始';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `已玩 ${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  return `已玩 ${hours} 小时 ${mins % 60} 分`;
}

export function getPendingRelease(item?: MiniAppCatalogItem) {
  // Older servers expose only the latest version.
  if (item?.pendingVersion !== undefined) return item.pendingVersion;
  const latest = item?.latestVersion;
  return latest?.channel === 'release' && latest.status === AppReviewState.Pending ? latest : undefined;
}

export function getCardVersion(item: MiniAppCatalogItem, tab: HubFilterTab) {
  if (tab === 'pending') return getPendingRelease(item);
  if (tab === 'mine') return item.latestVersion ?? item.activeVersion;
  return item.activeVersion ?? item.latestVersion;
}

export function canLaunchVersion(card: UnifiedHubCard, version: MiniAppVersionItem | null | undefined) {
  const item = card.catalogItem;
  if (!item) return card.isBuiltin && card.defaultMode !== WorkspaceDisplayMode.Overlay;
  if (!version) return false;
  if (version.manifest.window.defaultMode !== WorkspaceDisplayMode.Overlay) return true;
  return item.status === MiniAppPublicationState.Published
    && version.channel === 'release'
    && version.status === AppReviewState.Approved
    && version.id === item.activeVersion?.id;
}

export interface UnifiedHubCard {
  appId: string;
  name: string;
  type: `${MiniAppKind}`;
  engine: MiniAppEngine;
  version: string;
  description: string;
  tags: string[];
  defaultMode: MiniAppDisplayMode;
  supportedModes: MiniAppDisplayMode[];
  crossOriginIsolated: boolean;
  manifest: OrbitAppManifest;
  isBuiltin: boolean;
  isInstalled: boolean;
  installedSizeBytes?: number;
  iconUrl?: string;
  ownerName?: string;
  playCount?: number;
  catalogItem?: MiniAppCatalogItem;
}

export function resolveCardExtensionKind(card: UnifiedHubCard): ExtensionKind {
  return resolveHubExtensionKind(card.manifest, card.catalogItem?.visibility);
}

export function isToolCard(card: UnifiedHubCard): boolean {
  return resolveCardExtensionKind(card) === 'tool';
}

export function isExtensionCard(card: UnifiedHubCard): boolean {
  return resolveCardExtensionKind(card) === 'extension';
}

export function isGameCard(card: UnifiedHubCard): boolean {
  return resolveCardExtensionKind(card) === 'game';
}

export function MiniAppWorkspaceHost({ app }: { app: RunningMiniAppState }): JSX.Element {
  const viewportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const orbit = getOrbitClient();
    const syncBounds = () => {
      const el = viewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      void orbit.hub.setWorkspaceBounds({
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height)),
      });
    };

    syncBounds();
    const observer = new ResizeObserver(syncBounds);
    if (viewportRef.current) observer.observe(viewportRef.current);
    window.addEventListener('resize', syncBounds);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', syncBounds);
      void orbit.hub.setWorkspaceBounds({ x: 0, y: 0, width: 0, height: 0 });
    };
  }, [app.appId]);

  const resolveMiniAppWorkspaceHost = () => {
    if (app.error) {
      return app.error;
    }
    if (app.overlayHidden) {
      return '应用已暂时隐藏';
    }
    return '请在 Orbit 桌面端打开作品';
  };
  return (
    <div className={styles.workspaceWrap}>
      <header className={styles.workspaceBar}>
        <div className={styles.workspaceLeft}>
          <Button variant="ghost" size="sm"
            type="button"
            className={styles.backBtn}
            onClick={() => void getOrbitClient().hub.close(app.appId)}
          >
            <ArrowLeft size={14} />
            <span>返回工坊</span>
          </Button>
          <span className={styles.workspaceTitle}>{app.name}</span>
          <Tag tone="brand">{engineDisplayLabel(app.engine)}</Tag>
          <span className={styles.workspaceVer}>v{app.version}</span>
          {app.crossOriginIsolated && (
            <Tag tone="success" icon={<ShieldCheck size={11} />}>
              COOP/COEP
            </Tag>
          )}
        </div>
        <div className={styles.workspaceActions}>
          {app.supportedModes.includes(WorkspaceDisplayMode.Sidepanel) && (
            <Button
              variant="secondary"
              size="sm"
              icon={<PanelRight size={13} />}
              onClick={() => void getOrbitClient().hub.switchMode(app.appId, WorkspaceDisplayMode.Sidepanel)}
            >
              贴到右侧栏
            </Button>
          )}
          {app.supportedModes.includes(WorkspaceDisplayMode.Standalone) && (
            <Button
              variant="secondary"
              size="sm"
              icon={<ExternalLink size={13} />}
              onClick={() => void getOrbitClient().hub.switchMode(app.appId, WorkspaceDisplayMode.Standalone)}
            >
              弹出独立窗
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={13} />}
            onClick={() => void getOrbitClient().hub.reload(app.appId)}
          >
            刷新
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<Bug size={13} />}
            onClick={() => void getOrbitClient().hub.openDevTools(app.appId)}
          >
            调试
          </Button>
        </div>
      </header>

      <div ref={viewportRef} className={styles.workspaceViewport}>
        {(!isDesktopRuntime() || app.overlayHidden || app.error) && (
          <div className={styles.workspacePlaceholder}>
            <p className={styles.placeholderTitle}>
              {resolveMiniAppWorkspaceHost()}
            </p>
            <p className={styles.placeholderSub}>
              {app.overlayHidden ? '关闭弹窗后自动恢复原画面' : `${app.name} · v${app.version}`}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

export function InstallProgress({ progress }: { progress: MiniAppInstallProgress }): JSX.Element | null {
  const percent = progress.percent ?? undefined;
  const percentLabel = percent === undefined ? '' : ` ${percent}%`;
  let label: string;
  switch (progress.stage) {
    case MiniAppInstallStage.Downloading: {
      const received = formatBytesCompact(progress.receivedBytes ?? 0);
      const total = progress.totalBytes === undefined ? '' : formatBytesCompact(progress.totalBytes);
      const unit = total.slice(total.lastIndexOf(' '));
      const bytes = total && received.endsWith(unit) ? received.slice(0, -unit.length) : received;
      const speed = progress.speedBytesPerSec === undefined
        ? ''
        : ` · ${formatBytesCompact(progress.speedBytesPerSec)}/s`;
      label = `下载中${percentLabel} · ${bytes}${total ? ` / ${total}` : ''}${speed}`;
      break;
    }
    case MiniAppInstallStage.Verifying:
      label = '校验文件完整性...';
      break;
    case MiniAppInstallStage.Extracting: {
      const fileCount = progress.extractedFiles !== undefined && progress.totalFiles !== undefined
        ? ` (${progress.extractedFiles}/${progress.totalFiles})`
        : '';
      label = `解压安装中${percentLabel}${fileCount}`;
      break;
    }
    default:
      return null;
  }

  return (
    <div className={styles.installProgress}>
      <progress aria-label="安装进度" aria-valuetext={label} value={percent} max={100} />
      <span>{label}</span>
    </div>
  );
}
