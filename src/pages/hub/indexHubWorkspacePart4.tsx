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
import { useHubWorkspacePart3 } from './indexHubWorkspacePart3';
export function useHubWorkspacePart4(prev: ReturnType<typeof useHubWorkspacePart1> & ReturnType<typeof useHubWorkspacePart2> & ReturnType<typeof useHubWorkspacePart3>) {
  const { auth, canReview, canManageApps, hubRuntime, hubBuiltins, hubInstalled, hubCatalog, hubPresence, hubLoading, hubError, refreshHubData, refreshHubLocal, pollHubPresence, refreshHubPresence, launchingAppIds, installProgressByAppId, launchTasks, tab, setTab, engineFilter, setEngineFilter, query, setQuery, devOpen, setDevOpen, devTab, setDevTab, pickedDirPath, setPickedDirPath, pickedDirManifest, setPickedDirManifest, devDirMode, setDevDirMode, devUrl, setDevUrl, devUrlName, setDevUrlName, devUrlAppId, setDevUrlAppId, devUrlMode, setDevUrlMode, devUrlIso, setDevUrlIso, uploadOpen, setUploadOpen, uploadTarget, setUploadTarget, uploadSource, setUploadSource, zipInfo, setZipInfo, uploadChannel, setUploadChannel, workshopAction, setWorkshopAction, workshopActionSubmitting, setWorkshopActionSubmitting, workshopActionError, setWorkshopActionError, uploadChangelog, setUploadChangelog, directPublish, setDirectPublish, uploadSubmitting, setUploadSubmitting, uploadErr, setUploadErr, ghUrl, setGhUrl, ghSha256, setGhSha256, ghIconUrl, setGhIconUrl, ghManifestText, setGhManifestText, ghFnFiles, setGhFnFiles, ghFnLoading, setGhFnLoading, ghFnReadSeqRef, ghFnLoadingRef, ghFnFilesInputRef, ghFnDirInputRef, ghManifestFunctions, ghMissingRoutes, ghFnTotalBytes, fnDialogTarget, setFnDialogTarget, engagementTarget, setEngagementTarget, profileSeed, setProfileSeed, leaderboardSort, setLeaderboardSort, leaderboardType, setLeaderboardType, defaultItems, defaultBoard, filteredItems, setLeaderboardItems, leaderboardItems, leaderboardLoading, setLeaderboardLoading, prevRunningCountRef, previousBoard, leaderboardRequest, loadLeaderboard, workspaceApp, pendingCount, unifiedCards, filteredCards, handleLaunchCard, handlePickLocalDir, handleLaunchLocalDir, handleLaunchDevUrl, invalidateGitHubFnSelection, handleUploadOpenChange, handleUploadSourceChange, openUploadDialog, handleSelectGitHubFnFiles, handlePickZip, handleSubmitUpload, approveVersion, openWorkshopAction, submitWorkshopAction, handleClearCache, resolveSegItems, segItems, getSubmissionLabel, renderUploadSource, renderDeveloperTools, canLaunchShortcut, renderLeaderboard, renderPresence } = prev;
  const resolveHubWorkspace = () => {
    if (hubLoading && !filteredCards.length) {
      return <Skeleton height={160} />;
    }
    if (filteredCards.length === 0) {
      return <div className={styles.emptyWrap}>
        <Empty
          title="暂无符合条件的工坊作品"
          description="点击右上角「本地调试」可直接运行本地小程序/小游戏目录，或点击「上传 / 导入」发布第一个作品。"
        />
      </div>;
    }
    return <div className={styles.grid}>
      {filteredCards.map((card) => {
        const pendingVersion = getPendingRelease(card.catalogItem);
        const isOwner = Boolean(auth.authenticated && auth.profile?.subject && card.catalogItem?.ownerId === auth.profile.subject);
        const isMyWork = tab === 'mine' && isOwner;
        const canManageFunctions = isOwner || canManageApps;
        const isPublished = card.catalogItem?.status === MiniAppPublicationState.Published;
        // 旧版服务端下架时可能保留待审构建，管理按钮须兼容这一状态。
        const canManageWork = isMyWork && card.catalogItem?.pendingVersion !== undefined;
        const recoveryVersion = card.catalogItem?.recoveryVersion;
        const canUploadNewVersion = !pendingVersion && (recoveryVersion || card.catalogItem?.status === MiniAppPublicationState.Suspended);
        const isReviewTab = canReview && tab === 'pending';
        const launchVersion = card.catalogItem ? getCardVersion(card.catalogItem, tab) : undefined;
        const hasCloudFunctions = Boolean(
          launchVersion?.manifest?.functions ||
          launchVersion?.manifest?.permissions?.scopes?.includes('cloud.functions'),
        );
        const opensPendingBuild = pendingVersion && launchVersion?.id === pendingVersion.id;
        const overlay = card.defaultMode === WorkspaceDisplayMode.Overlay;
        const unavailableOverlay = overlay && !canLaunchVersion(card, launchVersion);
        const canOpen = !unavailableOverlay && (isReviewTab || isOwner || !opensPendingBuild);
        const showFunctions = Boolean(launchVersion) && canManageFunctions && !isReviewTab && (isMyWork || hasCloudFunctions);
        const canDelete = card.catalogItem?.canDeleteGame && (isOwner || canManageApps);
        const running = hubRuntime.apps.find((a) => a.appId === card.appId);
        const task = launchTasks.get(card.appId);
        const hasLaunchTask = task && task.status !== AppLaunchState.Cancelled;
        const installProgress = hasLaunchTask ? undefined : installProgressByAppId.get(card.appId);
        const isLaunching = launchingAppIds.has(card.appId) || Boolean(installProgress);
        // 右键、键盘和可见菜单共用动作，同一处判断待审作品是否允许启动。
        const resolveActions = () => {
          if (unavailableOverlay) return [{ label: '仅可打开当前上架的正式版', disabled: true, run: () => {} }];
          if (canOpen) {
            return [{ label: hasLaunchTask ? '查看启动任务' : '打开作品', run: () => void handleLaunchCard(card), disabled: isLaunching && !hasLaunchTask }];
          }
          return [];
        };
        const actions = [
          ...resolveActions(),
          ...(card.catalogItem && !overlay ? [{ label: '游玩数据与评分', run: () => setEngagementTarget({ appId: card.appId, name: card.name }), disabled: false }] : []),
        ];
        const renderLaunchAction = () => {
          if (hasLaunchTask) {
            if (task.status === AppLaunchState.Ready) {
              return '已就绪';
            }
            if (task.status === 'error') {
              return '查看详情';
            }
            return '查看进度';
          }
          if (running) {
            return '聚焦运行';
          }
          return '打开';
        };
        const renderCatalogIcon = () => {
          if (card.iconUrl) {
            return <img src={card.iconUrl} alt="" className={styles.cardIconImg} />;
          }
          if (card.type === MiniAppKind.Minigame) {
            return <Gamepad2 size={20} />;
          }
          return <Layers size={20} />;
        };
        return (
          <OrbitContextMenu key={card.appId} avoidNativeView>
            <ContextMenuTrigger render={<Card className={styles.card} />} tabIndex={0} aria-label={card.name}>
              <div className={styles.cardTop}>
                <div className={styles.cardIcon}>
                  {renderCatalogIcon()}
                </div>
                <div className={styles.cardHeadInfo}>
                  <div className={styles.cardTitleRow}>
                    <h3 className={styles.cardTitle}>{card.name}</h3>
                    <span className={styles.cardVersion}>v{card.version}</span>
                    <OrbitGlassDropdownMenu avoidNativeView>
                      <GlassDropdownMenuTrigger className={styles.cardMoreTrigger} aria-label={'更多作品操作：' + card.name}>
                        ⋯
                      </GlassDropdownMenuTrigger>
                      <GlassDropdownMenuContent align="end" className={styles.cardMoreMenu}>
                        {actions.map((action) => (
                          <GlassDropdownMenuItem key={action.label} value={action.label}
                            disabled={action.disabled} onSelect={action.run}>{action.label}</GlassDropdownMenuItem>
                        ))}
                      </GlassDropdownMenuContent>
                    </OrbitGlassDropdownMenu>
                  </div>
                  <div className={styles.cardTags}>
                    <Tag size="sm" tone="neutral">
                      {card.type === MiniAppKind.Minigame ? '小游戏' : '小程序'}
                    </Tag>
                    <Tag size="sm" tone="neutral">{engineDisplayLabel(card.engine)}</Tag>
                    {card.isBuiltin && <Tag tone="success">官方示例</Tag>}
                    {!card.isBuiltin && card.isInstalled && (
                      <Tag tone="success" icon={<HardDrive size={10} />}>
                        已缓存
                      </Tag>
                    )}
                    {card.crossOriginIsolated && (
                      <Tag size="sm" tone="neutral" icon={<ShieldCheck size={10} />}>
                        SAB
                      </Tag>
                    )}
                    {hasCloudFunctions && (
                      <Tag size="sm" tone="neutral" icon={<Cloud size={10} />}>
                        云函数
                      </Tag>
                    )}
                    {pendingVersion && <Tag tone="warning">待审核</Tag>}
                    {card.catalogItem?.status === MiniAppPublicationState.Suspended && <Tag tone="neutral">已下架</Tag>}
                  </div>
                </div>
              </div>

              <p className={styles.cardDesc}>
                {card.description || '工作室成员自研工坊作品，点击即可在隔离沙箱中体验。'}
              </p>

              <div className={styles.cardMeta}>
                {!card.isBuiltin && card.catalogItem ? (
                  <MemberMention
                    name={card.ownerName || '工作室成员'}
                    avatar={card.catalogItem.ownerAvatar || undefined}
                    size="small"
                    onSelectMember={setProfileSeed}
                  />
                ) : (
                  <span>{card.ownerName || '工作室成员'}</span>
                )}
                <span>
                  默认：{modeDisplayLabel(card.defaultMode)}
                  {card.installedSizeBytes ? ` · ${formatBytesCompact(card.installedSizeBytes)}` : ''}
                </span>
              </div>

              {!overlay && !card.isBuiltin && card.catalogItem && (
                <div className={styles.cardEngagementRow}>
                  <Button variant="ghost" size="sm"
                    type="button"
                    className={`${styles.ratingChip} ${
                        (card.catalogItem.myRatingChances ?? 0) > 0 ? styles.ratingChipReady : ''
                      }`}
                    onClick={() =>
                      setEngagementTarget({
                        appId: card.appId,
                        name: card.name,
                        initialTab: 'reviews',
                      })
                    }
                  >
                    <Star size={11} fill="currentColor" />
                    <span>
                      {card.catalogItem.avgRating !== null && card.catalogItem.avgRating !== undefined
                        ? `${card.catalogItem.avgRating.toFixed(1)} (${card.catalogItem.ratingCount ?? 0})`
                        : '暂无评分'}
                    </span>
                    {(card.catalogItem.myRatingChances ?? 0) > 0 && (
                      <span className={styles.rateReadyTag}>可评分</span>
                    )}
                  </Button>

                  <span className={styles.playMetaPill}>
                    <Users size={11} /> {card.catalogItem.uniquePlayers ?? 0}人 · {card.catalogItem.playCount ?? 0}局
                  </span>

                  {(() => {
                    const liveHere = hubPresence.filter((p) => p.appId === card.appId);
                    const liveCount = liveHere.length || card.catalogItem?.activePlayerCount || 0;
                    if (liveCount <= 0) return null;
                    const resolveLabel = () => {
                      if (liveHere.length === 1) {
                        return `${liveHere[0]!.displayName} 在玩`;
                      }
                      if (liveHere.length > 1) {
                        return `${liveHere[0]!.displayName} 等 ${liveHere.length} 人在玩`;
                      }
                      return `${liveCount} 人在玩`;
                    };
                    const label = resolveLabel();
                    return (
                      <span className={styles.liveChip} title={liveHere.map((p) => p.displayName).join('、')}>
                        <span className={styles.liveDot} />
                        {label}
                      </span>
                    );
                  })()}
                </div>
              )}

              <div className={styles.cardActions}>
                {unavailableOverlay && <Tag tone="warning">仅可打开当前上架的正式版</Tag>}
                {canOpen && (
                  <>
                    <GlassButton
                      material="tinted"
                      size="sm"
                      iconPosition="start" icon={<Play size={13} />}
                      disabled={isLaunching && !hasLaunchTask}
                      onClick={() => void handleLaunchCard(card)}
                    >
                      {renderLaunchAction()}
                    </GlassButton>

                    {card.supportedModes.includes(WorkspaceDisplayMode.Sidepanel) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<PanelRight size={13} />}
                        disabled={isLaunching}
                        onClick={() => void handleLaunchCard(card, WorkspaceDisplayMode.Sidepanel)}
                      >
                        右侧栏
                      </Button>
                    )}

                    {card.supportedModes.includes(WorkspaceDisplayMode.Standalone) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<ExternalLink size={13} />}
                        disabled={isLaunching}
                        onClick={() => void handleLaunchCard(card, WorkspaceDisplayMode.Standalone)}
                      >
                        独立窗
                      </Button>
                    )}
                  </>
                )}
                {!overlay && !card.isBuiltin && card.catalogItem && (
                  <Button variant="ghost" size="sm"
                    type="button"
                    className={styles.statsLinkBtn}
                    onClick={() =>
                      setEngagementTarget({
                        appId: card.appId,
                        name: card.name,
                        initialTab: 'players',
                      })
                    }
                  >
                    <BarChart3 size={13} /> 数据趋势
                  </Button>
                )}
              </div>

              {installProgress && <InstallProgress progress={installProgress} />}

              {(canManageWork || showFunctions || canDelete) && (
                <div className={styles.reviewBar}>
                  {showFunctions && launchVersion && (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Cloud size={13} />}
                      onClick={() =>
                        setFnDialogTarget({
                          appId: card.appId,
                          appName: card.name,
                          canManage: canManageFunctions,
                          versionId: launchVersion.id,
                          versionLabel: launchVersion.version,
                          initialTab: hasCloudFunctions ? 'source' : 'secrets',
                        })
                      }
                    >
                      云函数管理
                    </Button>
                  )}
                  {canManageWork && pendingVersion && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => openWorkshopAction({
                        type: 'withdraw',
                        appId: card.appId,
                        name: card.name,
                        versionId: pendingVersion.id,
                        version: pendingVersion.version,
                      })}
                    >
                      撤回送审
                    </Button>
                  )}
                  {canManageWork && isPublished && (
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => openWorkshopAction({ type: 'suspend', appId: card.appId, name: card.name })}
                    >
                      下架作品
                    </Button>
                  )}
                  {canManageWork && recoveryVersion && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => openWorkshopAction({
                        type: 'resubmit',
                        appId: card.appId,
                        name: card.name,
                        versionId: recoveryVersion.id,
                        version: recoveryVersion.version,
                      })}
                    >
                      重新送审
                    </Button>
                  )}
                  {canManageWork && canUploadNewVersion && (
                    <Button variant="secondary" size="sm"
                      onClick={() => openUploadDialog({ appId: card.appId, name: card.name })}
                    >
                      上传新版本
                    </Button>
                  )}
                  {canDelete && (
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => openWorkshopAction({ type: 'delete', appId: card.appId, name: card.name })}
                    >
                      删除游戏
                    </Button>
                  )}
                </div>
              )}

              {isReviewTab && pendingVersion && (
                <div className={styles.reviewBar}>
                  {hasCloudFunctions && (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Cloud size={13} />}
                      onClick={() =>
                        setFnDialogTarget({
                          appId: card.appId,
                          appName: card.name,
                          canManage: canManageFunctions,
                          versionId: pendingVersion.id,
                          versionLabel: pendingVersion.version,
                          initialTab: 'source',
                        })
                      }
                    >
                      审云函数源码
                    </Button>
                  )}
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<CheckCircle2 size={13} />}
                    onClick={() => void approveVersion(card)}
                  >
                    批准上架
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    icon={<XCircle size={13} />}
                    onClick={() => openWorkshopAction({ type: 'reject', appId: card.appId, name: card.name, versionId: pendingVersion.id, version: pendingVersion.version })}
                  >
                    驳回
                  </Button>
                </div>
              )}
            </ContextMenuTrigger>
            <ContextMenuContent>{actions.map((action) => <ContextMenuItem key={action.label}
              disabled={action.disabled} onClick={action.run}>{action.label}</ContextMenuItem>)}</ContextMenuContent>
          </OrbitContextMenu>
        );
      })}
    </div>;
  };
  return { resolveHubWorkspace };
}
