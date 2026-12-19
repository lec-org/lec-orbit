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

export function HubPage(): JSX.Element {
  const scope = useOrbitStore(selectAccountScope);
  return <HubWorkspace key={scope} scope={scope} />;
}

function HubWorkspace({ scope }: { scope: string }): JSX.Element {
  const auth = useOrbitStore((s) => s.auth);
  const canReview = hasOrbitPermission(auth, OrbitPermission.MiniappReview);
  const canManageApps = hasOrbitPermission(auth, OrbitPermission.MiniappManage);
  const hubRuntime = useOrbitStore((s) => s.hubRuntime);
  const hubBuiltins = useOrbitStore((s) => s.hubBuiltins);
  const hubInstalled = useOrbitStore((s) => s.hubInstalled);
  const hubCatalog = useOrbitStore((s) => s.hubCatalog);
  const hubPresence = useOrbitStore((s) => s.hubPresence);
  const hubLoading = useOrbitStore((s) => s.hubLoading);
  const hubError = useOrbitStore((s) => s.hubError);
  const refreshHubData = useOrbitStore((s) => s.refreshHubData);
  const refreshHubLocal = useOrbitStore((s) => s.refreshHubLocal);
  const pollHubPresence = useOrbitStore(s => s.pollHubPresence);
  const refreshHubPresence = useOrbitStore((s) => s.refreshHubPresence);
  const launchingAppIds = useHubLaunchStore((s) => s.launchingAppIds);
  const installProgressByAppId = useHubLaunchStore((s) => s.installProgressByAppId);
  const launchTasks = useHubLaunchStore((s) => s.tasksByAppId);

  const [tab, setTab] = useState<HubFilterTab>('all');
  const [engineFilter, setEngineFilter] = useState<EngineFilter>('all');
  const [query, setQuery] = useState('');

  // 本地调试弹窗状态
  const [devOpen, setDevOpen] = useState(false);
  const [devTab, setDevTab] = useState<'dir' | 'url'>('dir');
  const [pickedDirPath, setPickedDirPath] = useState('');
  const [pickedDirManifest, setPickedDirManifest] = useState<OrbitAppManifest | null>(null);
  const [devDirMode, setDevDirMode] = useState<MiniAppDisplayMode>(WorkspaceDisplayMode.Sidepanel);
  const [devUrl, setDevUrl] = useState('http://localhost:5173');
  const [devUrlName, setDevUrlName] = useState('本地热重载调试');
  const [devUrlAppId, setDevUrlAppId] = useState('dev-local-preview');
  const [devUrlMode, setDevUrlMode] = useState<MiniAppDisplayMode>(WorkspaceDisplayMode.Sidepanel);
  const [devUrlIso, setDevUrlIso] = useState(false);

  // 上传 / GitHub 导入弹窗状态
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadTarget, setUploadTarget] = useState<WorkshopWork | null>(null);
  const [uploadSource, setUploadSource] = useState<'zip' | 'github'>('zip');
  const [zipInfo, setZipInfo] = useState<{
    filePath: string;
    fileName: string;
    sizeBytes: number;
    manifest: OrbitAppManifest;
  } | null>(null);
  const [uploadChannel, setUploadChannel] = useState<'release' | 'preview'>('release');
  const [workshopAction, setWorkshopAction] = useState<WorkshopAction | null>(null);
  const [workshopActionSubmitting, setWorkshopActionSubmitting] = useState(false);
  const [workshopActionError, setWorkshopActionError] = useState('');
  const [uploadChangelog, setUploadChangelog] = useState('');
  const [directPublish, setDirectPublish] = useState(false);
  const [uploadSubmitting, setUploadSubmitting] = useState(false);
  const [uploadErr, setUploadErr] = useState<string | null>(null);

  // GitHub 导入字段
  const [ghUrl, setGhUrl] = useState('');
  const [ghSha256, setGhSha256] = useState('');
  const [ghIconUrl, setGhIconUrl] = useState('');
  const [ghManifestText, setGhManifestText] = useState('');
  const [ghFnFiles, setGhFnFiles] = useState<SelectedGitHubFunctionFile[]>([]);
  const [ghFnLoading, setGhFnLoading] = useState(false);
  const ghFnReadSeqRef = useRef(0);
  const ghFnLoadingRef = useRef(false);
  const ghFnFilesInputRef = useRef<HTMLInputElement | null>(null);
  const ghFnDirInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => () => {
    ghFnReadSeqRef.current += 1;
    ghFnLoadingRef.current = false;
  }, []);

  const ghManifestFunctions = useMemo(
    () => parseManifestFunctionsPreview(ghManifestText),
    [ghManifestText],
  );
  const ghMissingRoutes = useMemo(
    () => (ghManifestFunctions ? findMissingFunctionRoutes(ghManifestFunctions.routes, ghFnFiles) : []),
    [ghManifestFunctions, ghFnFiles],
  );
  const ghFnTotalBytes = useMemo(
    () => ghFnFiles.reduce((sum, item) => sum + item.sizeBytes, 0),
    [ghFnFiles],
  );

  // 托管云函数工作台弹窗（源码审查 / Secrets / 日志）
  const [fnDialogTarget, setFnDialogTarget] = useState<MiniAppFunctionsDialogTarget | null>(null);
  // 切号或登出时立即关闭托管云函数弹窗，防止上一账号的密钥或日志残留展示
  useLayoutEffect(() => {
    setFnDialogTarget(null);
  }, [scope]);
  // 作品互动统计 & 评分弹窗（全员可看谁玩过）
  const [engagementTarget, setEngagementTarget] = useState<MiniAppEngagementTarget | null>(null);
  // 点击作者或玩家 Mention 弹出的工作室成员名片
  const [profileSeed, setProfileSeed] = useState<MemberProfileSeed | null>(null);
  // 排行榜状态
  const [leaderboardSort, setLeaderboardSort] = useState<LeaderboardSort>('composite');
  const [leaderboardType, setLeaderboardType] = useState<LeaderboardTypeFilter>('all');
  const defaultItems = useOrbitStore(s => s.hubLeaderboard);
  const defaultBoard = leaderboardSort === 'composite' && leaderboardType === 'all';
  const [filteredItems, setLeaderboardItems] = useState<MiniAppLeaderboardItem[]>([]);
  const leaderboardItems = defaultBoard ? defaultItems : filteredItems;
  const [leaderboardLoading, setLeaderboardLoading] = useState(false);
  const prevRunningCountRef = useRef<number>(hubRuntime.apps.length);

  // 首次默认榜已由进页聚合加载。记录上次筛选也能兼容开发模式重复挂载 effect。
  const previousBoard = useRef({ sort: leaderboardSort, type: leaderboardType });
  const leaderboardRequest = useRef(0);
  const loadLeaderboard = async (sort: LeaderboardSort, type: LeaderboardTypeFilter) => {
    if (!auth.authenticated) return;
    const request = ++leaderboardRequest.current;
    setLeaderboardLoading(true);
    try {
      if (sort === 'composite' && type === 'all') {
        await useOrbitStore.getState().refreshHubDefaultLeaderboard();
        return;
      }
      const key = queryKey(scope, 'hub/leaderboard', { sort, type });
      const res = await orbitQueries.read(key, () => orbitServerApi.getMiniAppLeaderboard({ sort, type }));
      if (request === leaderboardRequest.current) setLeaderboardItems(res.items);
    } catch {
      // 忽略排行榜偶发错误
    } finally {
      if (request === leaderboardRequest.current) setLeaderboardLoading(false);
    }
  };

  useEffect(() => {
    void refreshHubData();
    // 定期同步在线在玩状态，确保「此刻谁在玩」时长与人员实时准确
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void pollHubPresence();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [refreshHubData, pollHubPresence]);

  // 右侧排行榜常驻展示，随排序维度或登录状态自动刷新
  useEffect(() => {
    setLeaderboardLoading(false);
    const previous = previousBoard.current;
    previousBoard.current = { sort: leaderboardSort, type: leaderboardType };
    if (previous.sort !== leaderboardSort || previous.type !== leaderboardType) {
      void loadLeaderboard(leaderboardSort, leaderboardType);
    }
    return () => { leaderboardRequest.current++; };
  }, [leaderboardSort, leaderboardType, auth.authenticated]);

  // 监测本地运行中作品数变化：当有作品关闭结束一局后，自动刷新目录、在玩动态与右侧排行榜
  useEffect(() => {
    const prev = prevRunningCountRef.current;
    const cur = hubRuntime.apps.length;
    prevRunningCountRef.current = cur;
    if (cur !== prev) {
      const timer = window.setTimeout(() => {
        if (cur < prev) {
          void refreshHubData();
          void loadLeaderboard(leaderboardSort, leaderboardType);
        } else void refreshHubPresence();
      }, 450);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [hubRuntime.apps.length, refreshHubData, refreshHubPresence, leaderboardSort, leaderboardType]);


  const workspaceApp = useMemo(
    () => hubRuntime.apps.find((a) => a.mode === WorkspaceDisplayMode.Workspace) ?? null,
    [hubRuntime.apps],
  );

  const pendingCount = useMemo(
    () => hubCatalog.filter((item) => getPendingRelease(item)).length,
    [hubCatalog],
  );

  const unifiedCards = useMemo<UnifiedHubCard[]>(() => {
    const installedMap = new Map(hubInstalled.map((item) => [item.appId, item]));
    const cards: UnifiedHubCard[] = [];
    const seen = new Set<string>();

    // 1. 线上工坊目录
    for (const item of hubCatalog) {
      const targetVer = getCardVersion(item, tab);
      if (!targetVer) continue;
      seen.add(item.id);
      const inst = installedMap.get(item.id);
      const versionManifest = (tab === 'pending' || tab === 'mine') && targetVer.manifest.id === item.id
        ? targetVer.manifest
        : undefined;
      cards.push({
        appId: item.id,
        name: versionManifest?.name ?? item.name,
        type: versionManifest?.type ?? item.type,
        engine: versionManifest?.engine ?? item.engine,
        version: targetVer.version,
        description: versionManifest?.description ?? item.description,
        tags: versionManifest?.tags ?? item.tags,
        defaultMode: targetVer.manifest.window.defaultMode,
        supportedModes: targetVer.manifest.window.supportedModes,
        crossOriginIsolated: targetVer.manifest.runtime.crossOriginIsolated,
        isBuiltin: false,
        isInstalled: Boolean(inst && inst.version === targetVer.version),
        installedSizeBytes: inst?.sizeBytes ?? targetVer.bundleSize,
        iconUrl: versionManifest ? targetVer.iconUrl ?? item.iconUrl : item.iconUrl,
        ownerName: item.ownerName,
        playCount: item.playCount,
        catalogItem: item,
      });
    }

    // 2. 内置官方种子验证 Demo（零依赖开箱即测）
    for (const builtin of hubBuiltins) {
      if (seen.has(builtin.appId)) continue;
      cards.push({
        appId: builtin.appId,
        name: builtin.manifest.name,
        type: builtin.manifest.type,
        engine: builtin.manifest.engine,
        version: builtin.manifest.version,
        description: builtin.manifest.description,
        tags: builtin.manifest.tags,
        defaultMode: builtin.manifest.window.defaultMode,
        supportedModes: builtin.manifest.window.supportedModes,
        crossOriginIsolated: builtin.manifest.runtime.crossOriginIsolated,
        isBuiltin: true,
        isInstalled: true,
        ownerName: 'LEC 官方示例',
      });
    }

    return cards;
  }, [hubBuiltins, hubCatalog, hubInstalled, tab]);

  const filteredCards = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return unifiedCards.filter((card) => {
      if (tab === 'miniapp' && card.type !== MiniAppKind.Miniapp) return false;
      if (tab === 'minigame' && card.type !== MiniAppKind.Minigame) return false;
      if (tab === 'mine') {
        if (!card.catalogItem || card.catalogItem.ownerId !== auth.profile?.subject) return false;
      }
      if (tab === 'pending') {
        if (!getPendingRelease(card.catalogItem)) return false;
      }
      if (engineFilter !== 'all' && card.engine !== engineFilter) return false;
      if (!needle) return true;
      const hay = [card.name, card.appId, card.description, card.ownerName ?? '', ...card.tags]
        .join(' ')
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [unifiedCards, tab, engineFilter, query, auth.profile?.subject]);

  if (workspaceApp) {
    return <MiniAppWorkspaceHost app={workspaceApp} />;
  }

  const handleLaunchCard = (card: UnifiedHubCard, explicitMode?: MiniAppDisplayMode) => {
    const targetVer = card.catalogItem && !card.isBuiltin ? getCardVersion(card.catalogItem, tab) : undefined;
    if (!canLaunchVersion(card, targetVer)) return;
    return launchHubApp({
      appId: card.appId,
      mode: explicitMode,
      remoteBundle: targetVer
        ? {
            version: targetVer.version,
            sourceType: targetVer.sourceType,
            bundleUrl: targetVer.bundleUrl,
            mirrorBundleUrl: targetVer.mirrorBundleUrl,
            bundleSha256: targetVer.bundleSha256,
            bundleSize: targetVer.bundleSize,
            manifest: targetVer.manifest,
            iconUrl: card.iconUrl,
          }
        : undefined,
    }, {
      appName: card.name,
      version: targetVer?.version ?? card.version,
      engine: targetVer?.manifest?.engine ?? card.engine,
      type: card.type,
      iconUrl: card.iconUrl,
    }, useOrbitStore.getState);
  };

  const handlePickLocalDir = async () => {
    const res = await getOrbitClient().hub.pickLocalDir();
    if (res.cancelled) return;
    if (!res.ok || !res.dirPath || !res.manifest) {
      notifyToast({
        tone: 'error',
        title: '目录校验失败',
        description: res.error || '请确认目录根目录存在有效的 orbit.manifest.json',
      });
      return;
    }
    setPickedDirPath(res.dirPath);
    setPickedDirManifest(res.manifest);
    setDevDirMode(res.manifest.window.defaultMode);
  };

  const handleLaunchLocalDir = async () => {
    if (!pickedDirPath) return;
    try {
      const launched = await getOrbitClient().hub.launchLocalDir({
        dirPath: pickedDirPath,
        mode: devDirMode,
      });
      setDevOpen(false);
      notifyToast({
        tone: 'success',
        title: `本地调试已启动：${launched.name}`,
        description: '修改构建产物后点击顶栏刷新按钮即可热重载。',
      });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '本地启动失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    }
  };

  const handleLaunchDevUrl = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const launched = await getOrbitClient().hub.launchDevUrl({
        appId: devUrlAppId.trim() || 'dev-local-preview',
        name: devUrlName.trim() || '本地调试应用',
        url: devUrl.trim(),
        mode: devUrlMode,
        crossOriginIsolated: devUrlIso,
      });
      setDevOpen(false);
      notifyToast({
        tone: 'success',
        title: `已连接本地服务：${launched.name}`,
        description: devUrl.trim(),
      });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '连接本地 Dev Server 失败',
        description: err instanceof Error ? err.message : '请确认填写的是 localhost 地址',
      });
    }
  };

  const invalidateGitHubFnSelection = (opts?: { clearFiles?: boolean; clearError?: boolean }) => {
    ghFnReadSeqRef.current += 1;
    ghFnLoadingRef.current = false;
    setGhFnLoading(false);
    if (opts?.clearFiles) {
      setGhFnFiles([]);
    }
    if (opts?.clearError) {
      setUploadErr(null);
    }
  };

  const handleUploadOpenChange = (open: boolean) => {
    if (!open) {
      invalidateGitHubFnSelection();
    }
    setUploadOpen(open);
  };

  const handleUploadSourceChange = (nextSource: 'zip' | 'github') => {
    if (nextSource !== 'github') {
      invalidateGitHubFnSelection();
    }
    setUploadSource(nextSource);
  };

  const openUploadDialog = (target: WorkshopWork | null = null) => {
    if (target || uploadTarget) {
      setUploadSource('zip');
      setZipInfo(null);
      setGhUrl('');
      setGhSha256('');
      setGhIconUrl('');
      setGhManifestText('');
      invalidateGitHubFnSelection({ clearFiles: true });
      setUploadChangelog('');
      setUploadChannel('release');
      setDirectPublish(false);
    } else {
      invalidateGitHubFnSelection();
    }
    setUploadTarget(target);
    setUploadErr(null);
    setUploadOpen(true);
  };

  const handleSelectGitHubFnFiles = async (selectedFiles: readonly File[]) => {
    if (selectedFiles.length === 0) return;
    const seq = ghFnReadSeqRef.current + 1;
    ghFnReadSeqRef.current = seq;
    ghFnLoadingRef.current = true;
    setGhFnLoading(true);
    setGhFnFiles([]);
    setUploadErr(null);
    try {
      const { files } = await readSelectedGitHubFunctionFiles(selectedFiles);
      if (ghFnReadSeqRef.current !== seq) return;
      ghFnLoadingRef.current = false;
      setGhFnFiles(files);
      setGhFnLoading(false);
    } catch (err) {
      if (ghFnReadSeqRef.current !== seq) return;
      ghFnLoadingRef.current = false;
      setGhFnFiles([]);
      setGhFnLoading(false);
      setUploadErr(err instanceof Error ? err.message : '读取云函数源码文件失败');
    }
  };

  const handlePickZip = async () => {
    setUploadErr(null);
    const res = await getOrbitClient().hub.pickZipFile();
    if (res.cancelled) return;
    if (!res.ok || !res.filePath || !res.fileName || !res.manifest || res.sizeBytes == null) {
      setUploadErr(res.error || '构建包校验失败');
      return;
    }
    if (uploadTarget && res.manifest.id !== uploadTarget.appId) {
      setZipInfo(null);
      setUploadErr(`构建包的作品 ID 是 ${res.manifest.id}，请选择 ID 为 ${uploadTarget.appId} 的构建包。`);
      return;
    }
    setZipInfo({
      filePath: res.filePath,
      fileName: res.fileName,
      sizeBytes: res.sizeBytes,
      manifest: res.manifest,
    });
  };

  const handleSubmitUpload = async (e: FormEvent) => {
    e.preventDefault();
    if (uploadSource === 'github' && (ghFnLoadingRef.current || ghFnLoading)) {
      setUploadErr('云函数源码正在读取中，请等待读取完成后再提交');
      return;
    }
    setUploadErr(null);
    setUploadSubmitting(true);
    try {
      const submission = {
        targetAppId: uploadTarget?.appId,
        channel: uploadTarget ? 'release' as const : uploadChannel,
        changelog: uploadChangelog.trim(),
        directPublish: !uploadTarget && canReview && uploadChannel === 'release' && directPublish,
      };
      if (uploadSource === 'zip') {
        if (!zipInfo) {
          setUploadErr('请先选择有效的 .zip / .lecapp 构建包');
          return;
        }
        const fileData = await getOrbitClient().hub.readZipFileBase64(zipInfo.filePath);
        const binary = atob(fileData.base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: 'application/zip' });
        await orbitServerApi.uploadMiniAppZip({
          blob,
          fileName: fileData.fileName,
          ...submission,
        });
      } else {
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(ghManifestText);
        } catch {
          setUploadErr('请粘贴合法的 orbit.manifest.json 内容');
          return;
        }
        const manifest = OrbitAppManifestSchema.parse(parsedJson);
        if (uploadTarget && manifest.id !== uploadTarget.appId) {
          setUploadErr(`清单的作品 ID 是 ${manifest.id}，请使用 ID 为 ${uploadTarget.appId} 的清单。`);
          return;
        }
        const cleanGhIconUrl = ghIconUrl.trim();
        if (cleanGhIconUrl && !cleanGhIconUrl.startsWith('https://')) {
          setUploadErr('图标直链仅支持 https:// 开头的图片地址');
          return;
        }
        if (manifest.functions) {
          if (ghFnFiles.length === 0) {
            setUploadErr(`manifest.functions 已声明，请先选择 ${manifest.functions.dir}/ 云函数源码文件`);
            return;
          }
          const missing = findMissingFunctionRoutes(manifest.functions.routes, ghFnFiles);
          if (missing.length > 0) {
            setUploadErr(
              `云函数缺少以下路由入口文件：${missing.join('、')}（需提供 .ts / .js / .mjs）`,
            );
            return;
          }
        } else if (ghFnFiles.length > 0) {
          setUploadErr('已选择云函数源码文件，请先在 orbit.manifest.json 中声明 functions 与 cloud.functions 权限');
          return;
        }
        await orbitServerApi.importGitHubMiniApp({
          bundleUrl: ghUrl.trim(),
          bundleSha256: ghSha256.trim(),
          iconUrl: ghIconUrl.trim() || undefined,
          manifest,
          functionFiles:
            ghFnFiles.length > 0
              ? ghFnFiles.map(({ path, contentBase64 }) => ({ path, contentBase64 }))
              : undefined,
          ...submission,
        });
      }

      setUploadOpen(false);
      setZipInfo(null);
      setGhUrl('');
      setGhSha256('');
      setGhManifestText('');
      setGhIconUrl('');
      invalidateGitHubFnSelection({ clearFiles: true });
      setUploadChangelog('');
      await refreshHubData({ afterWrite: true });
      const resolveTitle = () => {
        if (submission.directPublish) {
          return '作品已直接发布上架';
        }
        if (uploadTarget) {
          return '新版本已提交审核';
        }
        return '作品上传成功';
      };
      notifyToast({
        tone: 'success',
        title: resolveTitle(),
        description:
          submission.directPublish
            ? '全员现在即可在工坊中启动体验。'
            : '已提交至工坊版本队列，审核通过后全员可见。',
      });
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : '上传失败，请检查网络或配置');
    } finally {
      setUploadSubmitting(false);
    }
  };

  const approveVersion = async (card: UnifiedHubCard) => {
    const ver = getPendingRelease(card.catalogItem);
    if (!canReview || !ver) return;
    try {
      await orbitServerApi.reviewMiniAppVersion(
        card.appId,
        ver.id,
        'approve',
        '审核通过',
      );
      await refreshHubData({ afterWrite: true });
      notifyToast({
        tone: 'success',
        title: '已批准上架《' + card.name + '》',
      });
    } catch (err) {
      await refreshHubData({ afterWrite: true });
      notifyToast({
        tone: 'error',
        title: '审核操作失败',
        description: err instanceof Error ? err.message : '未知错误',
      });
    }
  };

  const openWorkshopAction = (action: WorkshopAction) => {
    setWorkshopActionError('');
    setWorkshopAction(action);
  };

  const submitWorkshopAction = async () => {
    if (!workshopAction || workshopActionSubmitting) return;
    if (workshopAction.type === 'reject' && !canReview) return;
    setWorkshopActionSubmitting(true);
    setWorkshopActionError('');
    try {
      if (workshopAction.type === 'reject') {
        await orbitServerApi.reviewMiniAppVersion(workshopAction.appId, workshopAction.versionId, 'reject', '请检查运行体验或清单配置后重新提交');
      } else if (workshopAction.type === 'withdraw') {
        await orbitServerApi.withdrawMiniAppVersion(workshopAction.appId, workshopAction.versionId);
      } else if (workshopAction.type === 'resubmit') {
        await orbitServerApi.resubmitMiniAppVersion(workshopAction.appId, workshopAction.versionId);
      } else if (workshopAction.type === 'delete') {
        await orbitServerApi.deleteMiniAppGame(workshopAction.appId);
      } else {
        await orbitServerApi.updateMiniAppStatus(workshopAction.appId, { status: MiniAppPublicationState.Suspended });
      }
      await refreshHubData({ afterWrite: true });
      setWorkshopAction(null);
      notifyToast({
        tone: 'success',
        title: workshopActionLabels[workshopAction.type].success,
      });
    } catch (err) {
      await refreshHubData({ afterWrite: true });
      setWorkshopActionError(err instanceof Error ? err.message : '操作失败，请重试');
      throw err;
    } finally {
      setWorkshopActionSubmitting(false);
    }
  };

  const handleClearCache = async () => {
    const res = await getOrbitClient().hub.clearCache();
    await refreshHubLocal();
    notifyToast({
      tone: 'info',
      title: '已清理工坊本地缓存',
      description: `共释放 ${formatBytesCompact(res.freedBytes)} 磁盘空间`,
    });
  };

  const resolveSegItems = () => {
    if (canReview) {
      return [{ value: 'pending', label: `待审核${pendingCount ? ` (${pendingCount})` : ''}` }];
    }
    return [];
  };
  const segItems = [
    { value: 'all', label: '全部' },
    { value: 'miniapp', label: '小程序' },
    { value: 'minigame', label: '小游戏' },
    { value: 'mine', label: '我的作品' },
    ...resolveSegItems(),
  ];

  const getSubmissionLabel = () => {
    if (uploadSource === 'github' && ghFnLoading) {
      return '读取源码中…';
    }
    if (uploadTarget) {
      return '提交审核';
    }
    if (uploadSource === 'zip') {
      return '校验并上传';
    }
    return '登记导入';
  };
  const renderUploadSource = () => {
    if (uploadSource === 'zip') {
      return <div className={styles.formStack}>
        <div className={styles.pickerRow}>
          <Button
            variant="secondary"
            size="sm"
            icon={<Upload size={14} />}
            onClick={() => void handlePickZip()}
          >
            选择构建包
          </Button>
          <span className={styles.pickerHint}>
            {zipInfo
              ? `${zipInfo.fileName} (${formatBytesCompact(zipInfo.sizeBytes)})`
              : '压缩包内需包含 orbit.manifest.json 与入口 HTML'}
          </span>
        </div>

        {zipInfo && (
          <div className={styles.previewBox}>
            <strong>
              {zipInfo.manifest.name}（{zipInfo.manifest.id} · v{zipInfo.manifest.version}）
            </strong>
            <span>
              类型：{zipInfo.manifest.type === MiniAppKind.Minigame ? '小游戏' : '小程序'} · 引擎：
              {engineDisplayLabel(zipInfo.manifest.engine)} · 默认形态：
              {modeDisplayLabel(zipInfo.manifest.window.defaultMode)}
            </span>
          </div>
        )}
      </div>;
    }
    return <div className={styles.formStack}>
      <Field><FieldLabel>构建包链接</FieldLabel>
        <Input
          placeholder="GitHub Releases ZIP 资产直链（https://github.com/.../releases/download/...）"
          value={ghUrl}
          onValueChange={setGhUrl}
        />
      </Field>
      {ghUrl && <CopyButton value={ghUrl} label="复制构建包链接" />}
      <Input
        placeholder="64 位 SHA256 校验值（防篡改与本地缓存比对）"
        value={ghSha256}
        onValueChange={setGhSha256}
      />
      <Input
        placeholder="图标直链 iconUrl（选填，仅支持 https:// 图片地址）"
        value={ghIconUrl}
        onValueChange={setGhIconUrl}
      />
      <Textarea
        className={styles.textarea}
        rows={5}
        placeholder="粘贴该版本对应的 orbit.manifest.json 内容"
        value={ghManifestText}
        onValueChange={setGhManifestText}
      />
      {(ghManifestFunctions || ghFnFiles.length > 0 || ghFnLoading) && (
        <div className={styles.ghFnBox}>
          <div className={styles.ghFnHeader}>
            <span className={styles.ghFnTitle}>
              <Cloud size={13} /> 云函数源码文件（{ghManifestFunctions?.dir ?? 'functions'}/）
            </span>
            <div className={styles.ghFnActions}>
              <input
                ref={ghFnFilesInputRef}
                type="file"
                multiple
                accept=".ts,.js,.mjs,.json,.wasm"
                className={styles.hiddenFileInput}
                onChange={(ev) => {
                  const picked = Array.from(ev.target.files ?? []);
                  ev.target.value = '';
                  void handleSelectGitHubFnFiles(picked);
                }}
              />
              <input
                ref={(el) => {
                  ghFnDirInputRef.current = el;
                  el?.setAttribute('webkitdirectory', '');
                }}
                type="file"
                multiple
                className={styles.hiddenFileInput}
                onChange={(ev) => {
                  const picked = Array.from(ev.target.files ?? []);
                  ev.target.value = '';
                  void handleSelectGitHubFnFiles(picked);
                }}
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<Code2 size={13} />}
                disabled={uploadSubmitting}
                onClick={() => ghFnFilesInputRef.current?.click()}
              >
                选择源码文件
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<FolderOpen size={13} />}
                disabled={uploadSubmitting}
                onClick={() => ghFnDirInputRef.current?.click()}
              >
                选择目录
              </Button>
              {(ghFnFiles.length > 0 || ghFnLoading) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={uploadSubmitting}
                  onClick={() => invalidateGitHubFnSelection({ clearFiles: true, clearError: true })}
                >
                  清空
                </Button>
              )}
            </div>
          </div>
          {ghFnFiles.length > 0 && (
            <ul className={styles.ghFnFileList}>
              {ghFnFiles.map((file) => (
                <li key={file.path} className={styles.ghFnFileItem}>
                  <span className={styles.ghFnFilePath}>{file.path}</span>
                  <span className={styles.ghFnFileSize}>{formatBytesCompact(file.sizeBytes)}</span>
                </li>
              ))}
            </ul>
          )}
          <div className={styles.ghFnMeta}>
            {ghFnLoading && (
              <span>正在读取云函数源码文件…</span>
            )}
            {!ghFnLoading && ghFnFiles.length > 0 && (
              <span>已选 {ghFnFiles.length} 个文件 · 共 {formatBytesCompact(ghFnTotalBytes)}</span>
            )}
            {!ghFnLoading && ghManifestFunctions && ghMissingRoutes.length === 0 && ghFnFiles.length > 0 && (
              <span className={styles.ghFnOk}>
                已覆盖全部声明路由：{ghManifestFunctions.routes.join('、')}
              </span>
            )}
            {!ghFnLoading && ghManifestFunctions && ghMissingRoutes.length > 0 && (
              <span className={styles.ghFnWarn}>
                待补齐路由入口：{ghMissingRoutes.join('、')}（需 .ts / .js / .mjs）
              </span>
            )}
            {!ghFnLoading && !ghManifestFunctions && ghFnFiles.length > 0 && (
              <span className={styles.ghFnWarn}>
                当前 manifest 未声明 functions，请先在清单中添加 functions 与 cloud.functions 权限
              </span>
            )}
          </div>
        </div>
      )}
    </div>;
  };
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
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.heading}>工坊</h1>
          <p className={styles.subheading}>
            乐程工作室内部小程序与小游戏容器 · 支持 Web / Cocos / Unity / Godot 与三态无损切换
          </p>
        </div>

        <div className={styles.headerActions}>
          <Button
            variant="secondary"
            size="sm"
            icon={<Code2 size={14} />}
            onClick={() => setDevOpen(true)}
          >
            本地调试
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={<Upload size={14} />}
            onClick={() => openUploadDialog()}
          >
            上传 / 导入
          </Button>
        </div>
      </header>

      {hubRuntime.apps.length > 0 && (
        <div className={styles.runningStrip}>
          <span className={styles.runningLabel}>运行中 ({hubRuntime.apps.length})</span>
          <div className={styles.runningList}>
            {hubRuntime.apps.map((running) => (
              <div key={running.appId} className={styles.runningPill}>
                <span className={styles.runningDot} />
                <span className={styles.runningName}>{running.name}</span>
                <span className={styles.runningMode}>{modeDisplayLabel(running.mode)}</span>
                {running.mode !== WorkspaceDisplayMode.Sidepanel && running.supportedModes.includes(WorkspaceDisplayMode.Sidepanel) && (
                  <Button variant="ghost" size="sm"
                    type="button"
                    className={styles.runningBtn}
                    title="贴回右侧栏"
                    onClick={() => void getOrbitClient().hub.switchMode(running.appId, WorkspaceDisplayMode.Sidepanel)}
                  >
                    <PanelRight size={12} />
                  </Button>
                )}
                {running.mode !== WorkspaceDisplayMode.Standalone && running.supportedModes.includes(WorkspaceDisplayMode.Standalone) && (
                  <Button variant="ghost" size="sm"
                    type="button"
                    className={styles.runningBtn}
                    title="弹出独立窗"
                    onClick={() => void getOrbitClient().hub.switchMode(running.appId, WorkspaceDisplayMode.Standalone)}
                  >
                    <ExternalLink size={12} />
                  </Button>
                )}
                <Button variant="ghost" size="sm"
                  type="button"
                  className={styles.runningBtn}
                  title="关闭"
                  onClick={() => void getOrbitClient().hub.close(running.appId)}
                >
                  <X size={12} />
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className={styles.toolbar}>
        <GlassTabs
          aria-label="工坊分类"
          value={tab}
          onValueChange={(v) => setTab(v as HubFilterTab)}
          options={segItems}
        />

        <div className={styles.toolbarRight}>
          <div className={styles.searchWrap}>
            <OrbitSearchField aria-label="搜索工坊作品"
              placeholder="搜索应用名称、标签或作者"
              value={query}
              onValueChange={setQuery}
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={13} />}
            disabled={hubLoading}
            onClick={() => void refreshHubData()}
          >
            刷新
          </Button>
          {hubInstalled.length > 0 && (
            <Button
              variant="secondary"
              size="sm"
              icon={<Trash2 size={13} />}
              onClick={() => void handleClearCache()}
            >
              清缓存
            </Button>
          )}
        </div>
      </div>

      {hubError && <Callout tone="info">{hubError}</Callout>}

      {/* 高密度双栏布局：左侧作品列表 + 右侧常驻工坊排行榜 */}
      <div className={styles.hubBoard}>
        <div className={styles.hubCatalogCol}>
          <div className={styles.engineFilters}>
            {(['all', 'web', 'cocos', 'unity', 'godot'] as EngineFilter[]).map((eng) => (
              <Button variant="ghost" size="sm"
                key={eng}
                type="button"
                className={`${styles.filterChip} ${engineFilter === eng ? styles.filterChipActive : ''}`}
                onClick={() => setEngineFilter(eng)}
              >
                {eng === 'all' ? '全部引擎' : engineDisplayLabel(eng)}
              </Button>
            ))}
          </div>

          {resolveHubWorkspace()}
        </div>

        {/* 右栏：常驻「此刻谁在玩」实时动态 + 「工坊排行榜」 */}
        <div className={styles.hubRightCol}>
          <section className={styles.hubPresencePanel} aria-label="此刻谁在玩">
            <div className={styles.lbPanelHead}>
              <div className={styles.lbPanelTitle}>
                <Radio size={14} className={styles.presenceTitleIcon} />
                <span>此刻谁在玩</span>
              </div>
              <span className={`${styles.presenceCountPill} ${hubPresence.length > 0 ? styles.presenceCountActive : ''}`}>
                <Badge tone="brand" count={hubPresence.length} showZero /> 人在玩
              </span>
            </div>

            {renderPresence()}
          </section>

          <Card className={styles.hubLeaderboardAside} aria-label="工坊排行榜">
          <div className={styles.lbPanelHead}>
            <div className={styles.lbPanelTitle}>
              <Trophy size={15} />
              <span>工坊排行榜</span>
            </div>
            <div className={styles.lbMiniTabs}>
              {(
                [
                  { id: 'all', label: '全部' },
                  { id: 'minigame', label: '游戏' },
                  { id: 'miniapp', label: '应用' },
                ] as Array<{ id: LeaderboardTypeFilter; label: string }>
              ).map((opt) => (
                <Button variant="ghost" size="sm"
                  key={opt.id}
                  type="button"
                  className={`${styles.lbMiniChip} ${
                    leaderboardType === opt.id ? styles.lbMiniChipActive : ''
                  }`}
                  onClick={() => setLeaderboardType(opt.id)}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          </div>

          <div className={styles.lbSortRow}>
            {(
              [
                { id: 'composite', label: '综合推荐' },
                { id: 'rating', label: '最高评分' },
                { id: 'plays', label: '最多人玩' },
              ] as Array<{ id: LeaderboardSort; label: string }>
            ).map((opt) => (
              <Button variant="ghost" size="sm"
                key={opt.id}
                type="button"
                className={`${styles.lbSortBtn} ${
                  leaderboardSort === opt.id ? styles.lbSortBtnActive : ''
                }`}
                onClick={() => setLeaderboardSort(opt.id)}
              >
                {opt.label}
              </Button>
            ))}
          </div>

          {renderLeaderboard()}
        </Card>
        </div>
      </div>

      <OrbitAlertDialog open={Boolean(workshopAction)}
        onOpenChange={(open) => { if (!open && !workshopActionSubmitting) setWorkshopAction(null); }}
        title={workshopAction ? workshopActionLabels[workshopAction.type].title : ''}
        description={workshopAction ? describeWorkshopAction(workshopAction) : ''}
        confirmLabel={workshopAction ? workshopActionLabels[workshopAction.type].confirm : '确认'}
        confirmVariant={workshopAction?.type === 'resubmit' ? 'primary' : 'destructive'}
        error={workshopActionError} onConfirm={submitWorkshopAction} />

      {/* 本地调试台 Dialog */}
      <OrbitModalDialog
        open={devOpen}
        onOpenChange={setDevOpen}
        size="md"
        title="工坊本地调试台"
        description="支持直接加载 Cocos / Unity / Godot Web 构建目录，或连接本地前端 Vite Dev Server 热重载调试。"
      >
        <div className={styles.dialogBody}>
          <SegmentedControl
            value={devTab}
            onValueChange={(v) => setDevTab(v as 'dir' | 'url')}
            options={[
              { value: 'dir', label: '本地构建目录（推荐引擎）' },
              { value: 'url', label: 'Localhost 热重载' },
            ]}
          />

          {renderDeveloperTools()}
        </div>
      </OrbitModalDialog>

      {/* 上传 / GitHub 导入 Dialog */}
      <OrbitModalDialog
        open={uploadOpen}
        onOpenChange={handleUploadOpenChange}
        size="md"
        title={uploadTarget ? `上传《${uploadTarget.name}》的新版本` : '发布作品到 Orbit 工坊'}
        description={uploadTarget
          ? `请保留清单里的作品 ID「${uploadTarget.appId}」，建议提高 version 后重新打包。新版本需审核，历史版本和存档保留。`
          : '≤ 100 MB 构建包支持直传校园 RustFS；超过 100 MB 的重型小游戏可通过 GitHub Releases 链接零校园带宽导入。'}
      >
        <form className={styles.dialogBody} onSubmit={handleSubmitUpload}>
          <SegmentedControl
            value={uploadSource}
            onValueChange={(v) => handleUploadSourceChange(v as 'zip' | 'github')}
            options={[
              { value: 'zip', label: '上传 ZIP / .lecapp（≤ 100MB）' },
              { value: 'github', label: 'GitHub Releases 导入（大包）' },
            ]}
          />

          {renderUploadSource()}

          {!uploadTarget && <div className={styles.modeSelectRow}>
            <span className={styles.fieldLabel}>发布通道</span>
            <SegmentedControl
              value={uploadChannel}
              onValueChange={(v) => setUploadChannel(v as 'release' | 'preview')}
              options={[
                { value: 'release', label: '提交正式上架' },
                { value: 'preview', label: '仅体验版（作者可见）' },
              ]}
            />
          </div>}

          <Input
            placeholder="更新日志（选填，例如：新增双人对战模式）"
            value={uploadChangelog}
            onValueChange={setUploadChangelog}
          />

          {!uploadTarget && canReview && uploadChannel === 'release' && (
            <label className={styles.checkboxRow}>
              <input
                type="checkbox"
                checked={directPublish}
                onChange={(e) => setDirectPublish(e.target.checked)}
              />
              <span>免审直接上架</span>
            </label>
          )}

          {uploadErr && <Callout tone="danger">{uploadErr}</Callout>}

          <div className={styles.dialogFooter}>
            <Button variant="secondary" size="sm" onClick={() => handleUploadOpenChange(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              type="submit"
              disabled={uploadSubmitting || (uploadSource === 'github' && ghFnLoading)}
            >
              {getSubmissionLabel()}
            </Button>
          </div>
        </form>
      </OrbitModalDialog>
      <MiniAppFunctionsDialog
        target={fnDialogTarget}
        onClose={() => setFnDialogTarget(null)}
      />
      <MiniAppEngagementDialog
        target={engagementTarget}
        onClose={() => setEngagementTarget(null)}
        onRated={() => {
          void refreshHubData();
          void loadLeaderboard(leaderboardSort, leaderboardType);
        }}
      />
      <MemberProfileDialog seed={profileSeed} onClose={() => setProfileSeed(null)} />
    </div>
  );
}
