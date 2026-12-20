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
import { selectAccountScope, useOrbitStore } from '@/stores/useOrbitStore';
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

type HubFilterTab = 'all' | 'miniapp' | 'minigame' | 'mine' | 'pending';
type LeaderboardSort = 'composite' | 'rating' | 'plays';
type LeaderboardTypeFilter = 'all' | 'minigame' | 'miniapp';
type EngineFilter = 'all' | MiniAppEngine;

type WorkshopWork = { appId: string; name: string };
type WorkshopAction = WorkshopWork & (
  | { type: 'withdraw' | 'resubmit' | 'reject'; versionId: string; version: string }
  | { type: 'suspend' }
  | { type: 'delete' }
);

const workshopActionLabels = {
  reject: { title: '驳回送审', confirm: '确认驳回', success: '已驳回本次送审' },
  withdraw: { title: '撤回送审', confirm: '确认撤回', success: '已撤回送审' },
  resubmit: { title: '重新送审', confirm: '确认送审', success: '已重新送审' },
  suspend: { title: '下架作品', confirm: '确认下架', success: '作品已下架' },
  delete: { title: '删除游戏', confirm: '确认删除', success: '游戏已从工坊移除' },
};

function describeWorkshopAction(action: WorkshopAction): string {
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

function formatPlayingAgo(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (!Number.isFinite(diffSec) || diffSec < 60) return '刚刚开始';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `已玩 ${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  return `已玩 ${hours} 小时 ${mins % 60} 分`;
}

function getPendingRelease(item?: MiniAppCatalogItem) {
  // Older servers expose only the latest version.
  if (item?.pendingVersion !== undefined) return item.pendingVersion;
  const latest = item?.latestVersion;
  return latest?.channel === 'release' && latest.status === AppReviewState.Pending ? latest : undefined;
}

function getCardVersion(item: MiniAppCatalogItem, tab: HubFilterTab) {
  if (tab === 'pending') return getPendingRelease(item);
  if (tab === 'mine') return item.latestVersion ?? item.activeVersion;
  return item.activeVersion ?? item.latestVersion;
}

function canLaunchVersion(card: UnifiedHubCard, version: MiniAppVersionItem | null | undefined) {
  const item = card.catalogItem;
  if (!item) return card.isBuiltin && card.defaultMode !== WorkspaceDisplayMode.Overlay;
  if (!version) return false;
  if (version.manifest.window.defaultMode !== WorkspaceDisplayMode.Overlay) return true;
  return item.status === MiniAppPublicationState.Published
    && version.channel === 'release'
    && version.status === AppReviewState.Approved
    && version.id === item.activeVersion?.id;
}

interface UnifiedHubCard {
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
  isBuiltin: boolean;
  isInstalled: boolean;
  installedSizeBytes?: number;
  iconUrl?: string;
  ownerName?: string;
  playCount?: number;
  catalogItem?: MiniAppCatalogItem;
}

function MiniAppWorkspaceHost({ app }: { app: RunningMiniAppState }): JSX.Element {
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
      return '主区应用已临时避让当前弹窗';
    }
    return '工坊容器仅在 Orbit 桌面客户端运行';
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

function InstallProgress({ progress }: { progress: MiniAppInstallProgress }): JSX.Element | null {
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


import { useHubWorkspacePart1 } from './indexHubWorkspacePart1';
import { useHubWorkspacePart2 } from './indexHubWorkspacePart2';
export function useHubWorkspacePart3(prev: ReturnType<typeof useHubWorkspacePart1> & ReturnType<typeof useHubWorkspacePart2>) {
  const { auth, canReview, canManageApps, hubRuntime, hubBuiltins, hubInstalled, hubCatalog, hubPresence, hubLoading, hubError, refreshHubData, refreshHubLocal, pollHubPresence, refreshHubPresence, launchingAppIds, installProgressByAppId, launchTasks, tab, setTab, engineFilter, setEngineFilter, query, setQuery, devOpen, setDevOpen, devTab, setDevTab, pickedDirPath, setPickedDirPath, pickedDirManifest, setPickedDirManifest, devDirMode, setDevDirMode, devUrl, setDevUrl, devUrlName, setDevUrlName, devUrlAppId, setDevUrlAppId, devUrlMode, setDevUrlMode, devUrlIso, setDevUrlIso, uploadOpen, setUploadOpen, uploadTarget, setUploadTarget, uploadSource, setUploadSource, zipInfo, setZipInfo, uploadChannel, setUploadChannel, workshopAction, setWorkshopAction, workshopActionSubmitting, setWorkshopActionSubmitting, workshopActionError, setWorkshopActionError, uploadChangelog, setUploadChangelog, directPublish, setDirectPublish, uploadSubmitting, setUploadSubmitting, uploadErr, setUploadErr, ghUrl, setGhUrl, ghSha256, setGhSha256, ghIconUrl, setGhIconUrl, ghManifestText, setGhManifestText, ghFnFiles, setGhFnFiles, ghFnLoading, setGhFnLoading, ghFnReadSeqRef, ghFnLoadingRef, ghFnFilesInputRef, ghFnDirInputRef, ghManifestFunctions, ghMissingRoutes, ghFnTotalBytes, fnDialogTarget, setFnDialogTarget, engagementTarget, setEngagementTarget, profileSeed, setProfileSeed, leaderboardSort, setLeaderboardSort, leaderboardType, setLeaderboardType, defaultItems, defaultBoard, filteredItems, setLeaderboardItems, leaderboardItems, leaderboardLoading, setLeaderboardLoading, prevRunningCountRef, previousBoard, leaderboardRequest, loadLeaderboard, workspaceApp, pendingCount, unifiedCards, filteredCards, handleLaunchCard, handlePickLocalDir, handleLaunchLocalDir, handleLaunchDevUrl, invalidateGitHubFnSelection, handleUploadOpenChange, handleUploadSourceChange, openUploadDialog, handleSelectGitHubFnFiles, handlePickZip, handleSubmitUpload, approveVersion, openWorkshopAction, submitWorkshopAction, handleClearCache, resolveSegItems, segItems, getSubmissionLabel, renderUploadSource } = prev;
  const renderDeveloperTools = () => {
    if (devTab === 'dir') {
      return <div className={styles.formStack}>
        <div className={styles.pickerRow}>
          <Button
            variant="secondary"
            size="sm"
            icon={<FolderOpen size={14} />}
            onClick={() => void handlePickLocalDir()}
          >
            选择应用目录
          </Button>
          <span className={styles.pickerHint}>
            {pickedDirPath || '需包含 orbit.manifest.json 与入口 HTML'}
          </span>
        </div>

        {pickedDirManifest && (
          <div className={styles.previewBox}>
            <strong>
              {pickedDirManifest.name}（{pickedDirManifest.id} · v{pickedDirManifest.version}）
            </strong>
            <span>
              引擎：{engineDisplayLabel(pickedDirManifest.engine)} · COOP/COEP：
              {pickedDirManifest.runtime.crossOriginIsolated ? '已开启' : '关闭'}
            </span>
          </div>
        )}

        <div className={styles.modeSelectRow}>
          <span className={styles.fieldLabel}>启动形态</span>
          <Select aria-label="启动形态"
            value={devDirMode}
            onValueChange={(v) => { if (v) setDevDirMode(v as MiniAppDisplayMode); }}
            options={[
              { value: WorkspaceDisplayMode.Sidepanel, label: '右侧伴随栏' },
              { value: WorkspaceDisplayMode.Workspace, label: '主区全幅' },
              { value: WorkspaceDisplayMode.Standalone, label: '独立窗口' },
            ]}
          />
        </div>

        <div className={styles.dialogFooter}>
          <Button variant="secondary" size="sm" onClick={() => setDevOpen(false)}>
            取消
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!pickedDirManifest}
            onClick={() => void handleLaunchLocalDir()}
          >
            在容器中运行
          </Button>
        </div>
      </div>;
    }
    return <form className={styles.formStack} onSubmit={handleLaunchDevUrl}>
      <Input
        placeholder="本地开发地址，例如 http://localhost:5173"
        value={devUrl}
        onValueChange={setDevUrl}
      />
      <div className={styles.twoCol}>
        <Input
          placeholder="应用 ID（小写短横线）"
          value={devUrlAppId}
          onValueChange={setDevUrlAppId}
        />
        <Input
          placeholder="显示名称"
          value={devUrlName}
          onValueChange={setDevUrlName}
        />
      </div>
      <div className={styles.modeSelectRow}>
        <span className={styles.fieldLabel}>启动形态</span>
        <Select aria-label="启动形态"
          value={devUrlMode}
          onValueChange={(v) => { if (v) setDevUrlMode(v as MiniAppDisplayMode); }}
          options={[
            { value: WorkspaceDisplayMode.Sidepanel, label: '右侧伴随栏' },
            { value: WorkspaceDisplayMode.Workspace, label: '主区全幅' },
            { value: WorkspaceDisplayMode.Standalone, label: '独立窗口' },
          ]}
        />
      </div>
      <label className={styles.checkboxRow}>
        <Checkbox
          checked={devUrlIso}
          onCheckedChange={(checked) => setDevUrlIso(checked === true)}
        />
        <span>注入 COOP/COEP 响应头（开启 SharedArrayBuffer 支持）</span>
      </label>

      <div className={styles.dialogFooter}>
        <Button variant="secondary" size="sm" onClick={() => setDevOpen(false)}>
          取消
        </Button>
        <Button variant="primary" size="sm" type="submit">
          连接并运行
        </Button>
      </div>
    </form>;
  };
  const canLaunchShortcut = (card: UnifiedHubCard) => canLaunchVersion(
    card, card.catalogItem && getCardVersion(card.catalogItem, tab),
  );
  const renderLeaderboard = () => {
    if (leaderboardLoading && leaderboardItems.length === 0) {
      return <Skeleton variant="text" lines={4} />;
    }
    if (leaderboardItems.length === 0) {
      return <div className={styles.lbEmpty}>暂无上榜作品，游玩并评分后自动展示</div>;
    }
    return <ol className={styles.lbCompactList}>
      {leaderboardItems.map((item) => {
        const targetCard = unifiedCards.find((c) => c.appId === item.appId);
        const resolveMedalClass = () => {
          if (item.rank === 1) {
            return styles.rankGold;
          }
          if (item.rank === 2) {
            return styles.rankSilver;
          }
          if (item.rank === 3) {
            return styles.rankBronze;
          }
          return '';
        };
        const medalClass = resolveMedalClass();
        const renderLeaderboardIcon = () => {
          if (item.iconUrl) {
            return <img src={item.iconUrl} alt="" className={styles.cardIconImg} />;
          }
          if (item.type === 'minigame') {
            return <Gamepad2 size={14} />;
          }
          return <Layers size={14} />;
        };
        return (
          <li key={item.appId}>
            <Card padding="sm" className={styles.lbCompactRow}>
              <Button variant="ghost" size="sm"
                type="button"
                className={styles.lbRowMainBtn}
                onClick={() =>
                  setEngagementTarget({
                    appId: item.appId,
                    name: item.name,
                    initialTab: 'players',
                  })
                }
                title="点击查看游玩趋势、热力图与谁玩过"
              >
                <span className={`${styles.rankNum} ${medalClass}`}>{item.rank}</span>
                <div className={styles.lbIconSm}>
                  {renderLeaderboardIcon()}
                </div>
                <div className={styles.lbCompactInfo}>
                  <div className={styles.lbCompactTitleRow}>
                    <strong className={styles.lbCompactName}>{item.name}</strong>
                    {item.activePlayerCount > 0 && (
                      <span className={styles.liveChip}>
                        <span className={styles.liveDot} />
                        {item.activePlayerCount}
                      </span>
                    )}
                    {item.myRatingChances > 0 && (
                      <span className={styles.rateReadyTag}>可评</span>
                    )}
                  </div>
                  <div className={styles.lbCompactMeta}>
                    <span className={styles.lbRatingInline}>
                      <Star size={10} fill="currentColor" />
                      {item.avgRating !== null ? item.avgRating.toFixed(1) : '暂无'}
                      {item.ratingCount > 0 ? ` (${item.ratingCount})` : ''}
                    </span>
                    <span>
                      {item.uniquePlayers}人 · {item.totalPlays}局
                    </span>
                  </div>
                </div>
              </Button>
              {targetCard && (
                <IconButton variant="secondary" size="sm"
                  type="button"
                  className={`orbit-inline-action ${styles.lbQuickPlayBtn}`}
                  disabled={!canLaunchShortcut(targetCard) || (!launchTasks.has(item.appId) &&
                    (launchingAppIds.has(item.appId) || installProgressByAppId.has(item.appId)))}
                  aria-label={`打开《${item.name}》`}
                  onClick={() => void handleLaunchCard(targetCard)}
                >
                  <Play size={12} fill="currentColor" />
                </IconButton>
              )}
            </Card>
          </li>
        );
      })}
    </ol>;
  };
  const renderPresence = () => {
    if (hubPresence.length === 0) {
      return <div className={styles.presenceEmpty}>
        当前暂无同学在玩 · 打开任意作品后会在这里实时显示「谁正在玩什么」
      </div>;
    }
    return <ul className={styles.presenceCardList}>
      {hubPresence.map((p) => {
        const targetCard = unifiedCards.find((c) => c.appId === p.appId);
        return (
          <li key={`${p.userId}:${p.appId}`} className={styles.presenceCardRow}>
            <span className={styles.presenceAvatarMd} aria-hidden="true">
              {p.avatar ? (
                <img src={p.avatar} alt="" className={styles.presenceAvatarImg} />
              ) : (
                Array.from(p.displayName)[0]?.toLocaleUpperCase() || '?'
              )}
              <span className={styles.presenceOnlineDot} />
            </span>
            <div className={styles.presenceRowMeta}>
              <div className={styles.presenceRowTop}>
                <span className={styles.presenceName}>{p.displayName.trim() || p.username || '未知成员'}</span>
                <span className={styles.presenceVerb}>正在玩</span>
                <strong className={styles.presenceAppLink}>《{p.appName}》</strong>
              </div>
              <span className={styles.presenceTime}>{formatPlayingAgo(p.startedAt)}</span>
            </div>
            {targetCard && (
              <Button variant="ghost" size="sm"
                type="button"
                className={styles.presenceJoinBtn}
                disabled={!canLaunchShortcut(targetCard)}
                onClick={() => void handleLaunchCard(targetCard)}
              >
                一起玩
              </Button>
            )}
          </li>
        );
      })}
    </ul>;
  };
  return { renderDeveloperTools, canLaunchShortcut, renderLeaderboard, renderPresence };
}
