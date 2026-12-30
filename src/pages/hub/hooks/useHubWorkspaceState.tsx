import { hasOrbitPermission, OrbitPermission } from '@shared/permissions';
import { WorkspaceDisplayMode } from '../../../shared/business-enums';
/**
 * Orbit「工坊（Hub）」页面：
 * - 统一承载工作室内部小程序与小游戏（支持 Web / Cocos / Unity / Godot）
 * - 支持三态启动与切换：右侧伴随栏（sidepanel）、主区全幅（workspace）、独立窗口（standalone）
 * - 内置本地目录/DevServer 实时调试台 + ZIP 上传（<=100MB RustFS）& GitHub Releases 大包导入 + 审核流
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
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
  type MiniAppDetail,
  type MiniAppVersionItem,
  type MiniAppDisplayMode,
  type MiniAppEngine,
  type MiniAppInstallProgress,
  type MiniAppPermissionScope,
  type MiniAppVisibility,
  type OrbitAppManifest,
  type RunningMiniAppState,
} from '@shared/miniapp';
import { SENSITIVE_EXTENSION_SCOPES } from '@shared/extension';
import { type MemberProfileSeed } from '@/components/MemberProfileDialog';
import { launchHubApp } from '@/services/hubLaunchFlow';
import { getOrbitClient } from '@/services/orbitClient';
import { orbitServerApi, type MiniAppLeaderboardItem } from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { useHubLaunchStore } from '@/stores/useHubLaunchStore';
import { getHubLaunchState, useHubStore, useSessionStore } from '@/stores/useOrbitStore';
import { orbitQueries, queryKey } from '@/services/queryCache';
import {
  MiniAppEngagementDialog,
  type MiniAppEngagementTarget,
} from '../MiniAppEngagementDialog';
import {
  MiniAppFunctionsDialog,
  type MiniAppFunctionsDialogTarget,
} from '../MiniAppFunctionsDialog';
import {
  findMissingFunctionRoutes,
  parseManifestFunctionsPreview,
  readSelectedGitHubFunctionFiles,
  type SelectedGitHubFunctionFile,
} from '../githubFunctionsHelper';
import styles from '../Hub.module.css';
import { getPendingRelease, getCardVersion, canLaunchVersion } from '../hubWorkspaceShared';
import type { HubFilterTab, LeaderboardSort, LeaderboardTypeFilter, EngineFilter, WorkshopWork, WorkshopAction, UnifiedHubCard } from '../hubWorkspaceShared';
import { manifestSensitiveScopes, parseHubAppDeepLink, resolveHubExtensionKind } from '../hubExtensionUx';
import { useHubExtensionActions } from './useHubExtensionActions';

export function useHubWorkspacePart1({ scope }: { scope: string }) {
  const auth = useSessionStore((s) => s.auth);
  const canReview = hasOrbitPermission(auth, OrbitPermission.MiniappReview);
  const canManageApps = hasOrbitPermission(auth, OrbitPermission.MiniappManage);
  const hubRuntime = useHubStore((s) => s.hubRuntime);
  const hubBuiltins = useHubStore((s) => s.hubBuiltins);
  const hubInstalled = useHubStore((s) => s.hubInstalled);
  const hubCatalog = useHubStore((s) => s.hubCatalog);
  const hubPresence = useHubStore((s) => s.hubPresence);
  const hubLoading = useHubStore((s) => s.hubLoading);
  const hubError = useHubStore((s) => s.hubError);
  const refreshHubData = useHubStore((s) => s.refreshHubData);
  const refreshHubLocal = useHubStore((s) => s.refreshHubLocal);
  const pollHubPresence = useSessionStore(s => s.pollHubPresence);
  const refreshHubPresence = useHubStore((s) => s.refreshHubPresence);
  const launchingAppIds = useHubLaunchStore((s) => s.launchingAppIds);
  const installProgressByAppId = useHubLaunchStore((s) => s.installProgressByAppId);
  const launchTasks = useHubLaunchStore((s) => s.tasksByAppId);
  const [tab, setTab] = useState<HubFilterTab>('all');
  const [engineFilter, setEngineFilter] = useState<EngineFilter>('all');
  const [capabilityFilter, setCapabilityFilter] = useState<MiniAppPermissionScope | 'all'>('all');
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
  const [uploadVisibility, setUploadVisibility] = useState<MiniAppVisibility | null>(null);
  const [lookupOpen, setLookupOpen] = useState(false);
  const [lookupAppId, setLookupAppId] = useState('');
  const [detailAppId, setDetailAppId] = useState<string | null>(() => (
    typeof window === 'undefined' ? null : parseHubAppDeepLink(window.location.hash)
  ));
  const [myCatalogItems, setMyCatalogItems] = useState<MiniAppCatalogItem[]>([]);
  const myCatalogRequestRef = useRef(0);
  const refreshMyCatalog = async () => {
    if (!auth.authenticated) {
      setMyCatalogItems([]);
      return;
    }
    const request = ++myCatalogRequestRef.current;
    try {
      const items = await orbitServerApi.listMiniApps({ mine: true });
      if (request !== myCatalogRequestRef.current) return;
      setMyCatalogItems(items.filter((item) => typeof item.id === 'string' && item.id.length > 0));
    } catch {
      // 我的作品读取失败不阻塞公开目录展示。
    }
  };
  useEffect(() => {
    if (tab !== 'mine' || !auth.authenticated) return undefined;
    void refreshMyCatalog();
    return () => {
      myCatalogRequestRef.current += 1;
    };
  }, [tab, auth.authenticated, auth.profile?.subject]);
  useEffect(() => {
    const syncDetailFromHash = () => {
      const appId = parseHubAppDeepLink(window.location.hash);
      if (appId) setDetailAppId(appId);
    };
    window.addEventListener('hashchange', syncDetailFromHash);
    return () => window.removeEventListener('hashchange', syncDetailFromHash);
  }, []);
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
  const ghManifestPreview = useMemo(() => {
    const text = ghManifestText.trim();
    if (!text) return null;
    try {
      const parsed: unknown = JSON.parse(text);
      const result = OrbitAppManifestSchema.safeParse(parsed);
      return result.success ? result.data : null;
    } catch {
      return null;
    }
  }, [ghManifestText]);
  const [fnDialogTarget, setFnDialogTarget] = useState<MiniAppFunctionsDialogTarget | null>(null);
  useLayoutEffect(() => {
    setFnDialogTarget(null);
  }, [scope]);
  const [engagementTarget, setEngagementTarget] = useState<MiniAppEngagementTarget | null>(null);
  const [profileSeed, setProfileSeed] = useState<MemberProfileSeed | null>(null);
  const [leaderboardSort, setLeaderboardSort] = useState<LeaderboardSort>('composite');
  const [leaderboardType, setLeaderboardType] = useState<LeaderboardTypeFilter>('all');
  const defaultItems = useHubStore(s => s.hubLeaderboard);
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
        await useHubStore.getState().refreshHubDefaultLeaderboard();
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

    // 1. 线上工坊目录；“我的作品”视图合并 mine=true 结果以包含 unlisted 作品
    const catalogSource = tab === 'mine' ? [...myCatalogItems, ...hubCatalog] : hubCatalog;
    for (const item of catalogSource) {
      if (!item?.id || seen.has(item.id)) continue;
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
        manifest: targetVer.manifest,
        isBuiltin: false,
        isInstalled: Boolean(inst && inst.version === targetVer.version),
        installedSizeBytes: inst?.sizeBytes ?? targetVer.bundleSize,
        iconUrl: versionManifest ? targetVer.iconUrl ?? item.iconUrl : item.iconUrl,
        ownerName: item.ownerName,
        playCount: item.playCount,
        catalogItem: item,
      });
    }

    // 2. 内置种子验证 Demo（零依赖开箱即测）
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
        manifest: builtin.manifest,
        isBuiltin: true,
        isInstalled: true,
        ownerName: 'LEC 示例',
      });
    }

    return cards;
  }, [hubBuiltins, hubCatalog, hubInstalled, myCatalogItems, tab]);
  const extensionAppIds = useMemo(
    () => unifiedCards
      .filter((card) => !card.isBuiltin
        && resolveHubExtensionKind(card.manifest, card.catalogItem?.visibility) === 'extension')
      .map((card) => card.appId),
    [unifiedCards],
  );
  const extensionCapabilityOptions = useMemo(() => {
    const present = new Set<MiniAppPermissionScope>();
    for (const card of unifiedCards) {
      if (resolveHubExtensionKind(card.manifest, card.catalogItem?.visibility) !== 'extension') continue;
      for (const scope of manifestSensitiveScopes(card.manifest)) present.add(scope);
    }
    return SENSITIVE_EXTENSION_SCOPES.filter((scope) => present.has(scope));
  }, [unifiedCards]);
  const extensionActions = useHubExtensionActions({ scope, extensionAppIds, refreshHubLocal });
  const filteredCards = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return unifiedCards.filter((card) => {
      const isUnlisted = card.catalogItem?.visibility === 'unlisted';
      if (isUnlisted && tab !== 'mine' && !(tab === 'pending' && canReview)) return false;
      const kind = resolveHubExtensionKind(card.manifest, card.catalogItem?.visibility);
      if (tab === 'tool' && kind !== 'tool') return false;
      if (tab === 'minigame' && kind !== 'game') return false;
      if (tab === 'extension') {
        if (kind !== 'extension') return false;
        if (capabilityFilter !== 'all' && !manifestSensitiveScopes(card.manifest).includes(capabilityFilter)) {
          return false;
        }
      }
      if (tab === 'mine') {
        if (!card.catalogItem || card.catalogItem.ownerId !== auth.profile?.subject) return false;
      }
      if (tab === 'pending') {
        if (!getPendingRelease(card.catalogItem)) return false;
      }
      if (engineFilter !== 'all' && kind !== 'extension' && card.engine !== engineFilter) return false;
      if (!needle) return true;
      const hay = [card.name, card.appId, card.description, card.ownerName ?? '', ...card.tags]
        .join(' ')
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [unifiedCards, tab, engineFilter, query, auth.profile?.subject, canReview, capabilityFilter]);
  const launchResolvedCard = (
    card: UnifiedHubCard,
    targetVer: MiniAppVersionItem | null | undefined,
    explicitMode?: MiniAppDisplayMode,
  ) => launchHubApp({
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
  }, getHubLaunchState);
  const handleLaunchCard = async (card: UnifiedHubCard, explicitMode?: MiniAppDisplayMode) => {
    const targetVer = card.catalogItem && !card.isBuiltin ? getCardVersion(card.catalogItem, tab) : undefined;
    if (!canLaunchVersion(card, targetVer)) return;
    const kind = resolveHubExtensionKind(card.manifest, card.catalogItem?.visibility);
    if (kind === 'extension' || manifestSensitiveScopes(card.manifest).length > 0) {
      const allowed = await extensionActions.ensureLaunchPermissions(card.appId, card.name, card.manifest);
      if (!allowed) return;
    }
    return launchResolvedCard(card, targetVer, explicitMode);
  };
  const handleLaunchDetail = async (detail: MiniAppDetail) => {
    const targetVer = detail.activeVersion ?? detail.latestVersion;
    if (!targetVer) return;
    const installed = hubInstalled.find(
      (item) => item.appId === detail.id && item.version === targetVer.version,
    );
    const card: UnifiedHubCard = {
      appId: detail.id,
      name: detail.name,
      type: detail.type,
      engine: detail.engine,
      version: targetVer.version,
      description: detail.description,
      tags: detail.tags,
      defaultMode: targetVer.manifest.window.defaultMode,
      supportedModes: targetVer.manifest.window.supportedModes,
      crossOriginIsolated: targetVer.manifest.runtime.crossOriginIsolated,
      manifest: targetVer.manifest,
      isBuiltin: false,
      isInstalled: Boolean(installed),
      iconUrl: detail.iconUrl,
      ownerName: detail.ownerName,
      playCount: detail.playCount,
      catalogItem: detail,
    };
    if (!canLaunchVersion(card, targetVer)) return;
    const kind = resolveHubExtensionKind(card.manifest, detail.visibility);
    if (kind === 'extension' || manifestSensitiveScopes(card.manifest).length > 0) {
      const allowed = await extensionActions.ensureLaunchPermissions(card.appId, card.name, card.manifest);
      if (!allowed) return;
    }
    return launchResolvedCard(card, targetVer);
  };
  const handlePickLocalDir = async () => {
    const res = await getOrbitClient().hub.pickLocalDir();
    if (res.cancelled) return;
    if (!res.ok || !res.dirPath || !res.manifest) {
      notifyToast({
        tone: 'error',
        title: '目录校验失败',
        description: res.error || '请确认所选目录下有有效的 orbit.manifest.json 文件。',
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
        description: '保存文件后自动刷新，无需手动点击顶部的「刷新」。',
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
    setUploadVisibility(null);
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
  return { auth, canReview, canManageApps, hubRuntime, hubBuiltins, hubInstalled, hubCatalog, hubPresence, hubLoading, hubError, refreshHubData, refreshHubLocal, pollHubPresence, refreshHubPresence, launchingAppIds, installProgressByAppId, launchTasks, tab, setTab, engineFilter, setEngineFilter, capabilityFilter, setCapabilityFilter, extensionCapabilityOptions, extensionStates: extensionActions.extensionStates, extensionBusyIds: extensionActions.extensionBusyIds, permissionPrompt: extensionActions.permissionPrompt, permissionPromptBusy: extensionActions.permissionPromptBusy, permissionPromptError: extensionActions.permissionPromptError, confirmPermissionPrompt: extensionActions.confirmPermissionPrompt, cancelPermissionPrompt: extensionActions.cancelPermissionPrompt, setExtensionEnabled: extensionActions.setExtensionEnabled, requestExtensionUninstall: extensionActions.requestExtensionUninstall, cancelExtensionUninstall: extensionActions.cancelExtensionUninstall, confirmExtensionUninstall: extensionActions.confirmExtensionUninstall, uninstallTarget: extensionActions.uninstallTarget, uninstallBusy: extensionActions.uninstallBusy, grantExtensionScopes: extensionActions.grantExtensionScopes, revokeExtensionScopes: extensionActions.revokeExtensionScopes, permissionsTarget: extensionActions.permissionsTarget, permissionsBusy: extensionActions.permissionsBusy, permissionsError: extensionActions.permissionsError, openExtensionPermissions: extensionActions.openExtensionPermissions, closeExtensionPermissions: extensionActions.closeExtensionPermissions, grantFromPermissions: extensionActions.grantFromPermissions, revokeFromPermissions: extensionActions.revokeFromPermissions, query, setQuery, devOpen, setDevOpen, devTab, setDevTab, pickedDirPath, setPickedDirPath, pickedDirManifest, setPickedDirManifest, devDirMode, setDevDirMode, devUrl, setDevUrl, devUrlName, setDevUrlName, devUrlAppId, setDevUrlAppId, devUrlMode, setDevUrlMode, devUrlIso, setDevUrlIso, uploadOpen, setUploadOpen, uploadTarget, setUploadTarget, uploadSource, setUploadSource, zipInfo, setZipInfo, uploadChannel, setUploadChannel, uploadVisibility, setUploadVisibility, lookupOpen, setLookupOpen, lookupAppId, setLookupAppId, detailAppId, setDetailAppId, myCatalogItems, refreshMyCatalog, ghManifestPreview, workshopAction, setWorkshopAction, workshopActionSubmitting, setWorkshopActionSubmitting, workshopActionError, setWorkshopActionError, uploadChangelog, setUploadChangelog, directPublish, setDirectPublish, uploadSubmitting, setUploadSubmitting, uploadErr, setUploadErr, ghUrl, setGhUrl, ghSha256, setGhSha256, ghIconUrl, setGhIconUrl, ghManifestText, setGhManifestText, ghFnFiles, setGhFnFiles, ghFnLoading, setGhFnLoading, ghFnReadSeqRef, ghFnLoadingRef, ghFnFilesInputRef, ghFnDirInputRef, ghManifestFunctions, ghMissingRoutes, ghFnTotalBytes, fnDialogTarget, setFnDialogTarget, engagementTarget, setEngagementTarget, profileSeed, setProfileSeed, leaderboardSort, setLeaderboardSort, leaderboardType, setLeaderboardType, defaultItems, defaultBoard, filteredItems, setLeaderboardItems, leaderboardItems, leaderboardLoading, setLeaderboardLoading, prevRunningCountRef, previousBoard, leaderboardRequest, loadLeaderboard, workspaceApp, pendingCount, unifiedCards, filteredCards, handleLaunchCard, handleLaunchDetail, handlePickLocalDir, handleLaunchLocalDir, handleLaunchDevUrl, invalidateGitHubFnSelection, handleUploadOpenChange, handleUploadSourceChange, openUploadDialog, handleSelectGitHubFnFiles, handlePickZip };
}
