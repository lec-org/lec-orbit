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


export function useHubWorkspacePart1({ scope }: { scope: string }) {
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
  const [fnDialogTarget, setFnDialogTarget] = useState<MiniAppFunctionsDialogTarget | null>(null);
  useLayoutEffect(() => {
    setFnDialogTarget(null);
  }, [scope]);
  const [engagementTarget, setEngagementTarget] = useState<MiniAppEngagementTarget | null>(null);
  const [profileSeed, setProfileSeed] = useState<MemberProfileSeed | null>(null);
  const [leaderboardSort, setLeaderboardSort] = useState<LeaderboardSort>('composite');
  const [leaderboardType, setLeaderboardType] = useState<LeaderboardTypeFilter>('all');
  const defaultItems = useOrbitStore(s => s.hubLeaderboard);
  const defaultBoard = leaderboardSort === 'composite' && leaderboardType === 'all';
  const [filteredItems, setLeaderboardItems] = useState<MiniAppLeaderboardItem[]>([]);
  const leaderboardItems = defaultBoard ? defaultItems : filteredItems;
  const [leaderboardLoading, setLeaderboardLoading] = useState(false);
  const prevRunningCountRef = useRef<number>(hubRuntime.apps.length);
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
  useEffect(() => {
    setLeaderboardLoading(false);
    const previous = previousBoard.current;
    previousBoard.current = { sort: leaderboardSort, type: leaderboardType };
    if (previous.sort !== leaderboardSort || previous.type !== leaderboardType) {
      void loadLeaderboard(leaderboardSort, leaderboardType);
    }
    return () => { leaderboardRequest.current++; };
  }, [leaderboardSort, leaderboardType, auth.authenticated]);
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
  return { auth, canReview, canManageApps, hubRuntime, hubBuiltins, hubInstalled, hubCatalog, hubPresence, hubLoading, hubError, refreshHubData, refreshHubLocal, pollHubPresence, refreshHubPresence, launchingAppIds, installProgressByAppId, launchTasks, tab, setTab, engineFilter, setEngineFilter, query, setQuery, devOpen, setDevOpen, devTab, setDevTab, pickedDirPath, setPickedDirPath, pickedDirManifest, setPickedDirManifest, devDirMode, setDevDirMode, devUrl, setDevUrl, devUrlName, setDevUrlName, devUrlAppId, setDevUrlAppId, devUrlMode, setDevUrlMode, devUrlIso, setDevUrlIso, uploadOpen, setUploadOpen, uploadTarget, setUploadTarget, uploadSource, setUploadSource, zipInfo, setZipInfo, uploadChannel, setUploadChannel, workshopAction, setWorkshopAction, workshopActionSubmitting, setWorkshopActionSubmitting, workshopActionError, setWorkshopActionError, uploadChangelog, setUploadChangelog, directPublish, setDirectPublish, uploadSubmitting, setUploadSubmitting, uploadErr, setUploadErr, ghUrl, setGhUrl, ghSha256, setGhSha256, ghIconUrl, setGhIconUrl, ghManifestText, setGhManifestText, ghFnFiles, setGhFnFiles, ghFnLoading, setGhFnLoading, ghFnReadSeqRef, ghFnLoadingRef, ghFnFilesInputRef, ghFnDirInputRef, ghManifestFunctions, ghMissingRoutes, ghFnTotalBytes, fnDialogTarget, setFnDialogTarget, engagementTarget, setEngagementTarget, profileSeed, setProfileSeed, leaderboardSort, setLeaderboardSort, leaderboardType, setLeaderboardType, defaultItems, defaultBoard, filteredItems, setLeaderboardItems, leaderboardItems, leaderboardLoading, setLeaderboardLoading, prevRunningCountRef, previousBoard, leaderboardRequest, loadLeaderboard, workspaceApp, pendingCount, unifiedCards, filteredCards, handleLaunchCard, handlePickLocalDir, handleLaunchLocalDir, handleLaunchDevUrl, invalidateGitHubFnSelection, handleUploadOpenChange, handleUploadSourceChange, openUploadDialog, handleSelectGitHubFnFiles, handlePickZip };
}
