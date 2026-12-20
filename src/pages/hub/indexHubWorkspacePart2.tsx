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
export function useHubWorkspacePart2(prev: ReturnType<typeof useHubWorkspacePart1>) {
  const { auth, canReview, canManageApps, hubRuntime, hubBuiltins, hubInstalled, hubCatalog, hubPresence, hubLoading, hubError, refreshHubData, refreshHubLocal, pollHubPresence, refreshHubPresence, launchingAppIds, installProgressByAppId, launchTasks, tab, setTab, engineFilter, setEngineFilter, query, setQuery, devOpen, setDevOpen, devTab, setDevTab, pickedDirPath, setPickedDirPath, pickedDirManifest, setPickedDirManifest, devDirMode, setDevDirMode, devUrl, setDevUrl, devUrlName, setDevUrlName, devUrlAppId, setDevUrlAppId, devUrlMode, setDevUrlMode, devUrlIso, setDevUrlIso, uploadOpen, setUploadOpen, uploadTarget, setUploadTarget, uploadSource, setUploadSource, zipInfo, setZipInfo, uploadChannel, setUploadChannel, workshopAction, setWorkshopAction, workshopActionSubmitting, setWorkshopActionSubmitting, workshopActionError, setWorkshopActionError, uploadChangelog, setUploadChangelog, directPublish, setDirectPublish, uploadSubmitting, setUploadSubmitting, uploadErr, setUploadErr, ghUrl, setGhUrl, ghSha256, setGhSha256, ghIconUrl, setGhIconUrl, ghManifestText, setGhManifestText, ghFnFiles, setGhFnFiles, ghFnLoading, setGhFnLoading, ghFnReadSeqRef, ghFnLoadingRef, ghFnFilesInputRef, ghFnDirInputRef, ghManifestFunctions, ghMissingRoutes, ghFnTotalBytes, fnDialogTarget, setFnDialogTarget, engagementTarget, setEngagementTarget, profileSeed, setProfileSeed, leaderboardSort, setLeaderboardSort, leaderboardType, setLeaderboardType, defaultItems, defaultBoard, filteredItems, setLeaderboardItems, leaderboardItems, leaderboardLoading, setLeaderboardLoading, prevRunningCountRef, previousBoard, leaderboardRequest, loadLeaderboard, workspaceApp, pendingCount, unifiedCards, filteredCards, handleLaunchCard, handlePickLocalDir, handleLaunchLocalDir, handleLaunchDevUrl, invalidateGitHubFnSelection, handleUploadOpenChange, handleUploadSourceChange, openUploadDialog, handleSelectGitHubFnFiles, handlePickZip } = prev;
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
  return { handleSubmitUpload, approveVersion, openWorkshopAction, submitWorkshopAction, handleClearCache, resolveSegItems, segItems, getSubmissionLabel, renderUploadSource };
}
