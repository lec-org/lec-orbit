import { MiniAppPublicationState } from '../../../shared/business-enums';
/**
 * Orbit「工坊（Hub）」页面：
 * - 统一承载工作室内部小程序与小游戏（支持 Web / Cocos / Unity / Godot）
 * - 支持三态启动与切换：右侧伴随栏（sidepanel）、主区全幅（workspace）、独立窗口（standalone）
 * - 内置本地目录/DevServer 实时调试台 + ZIP 上传（<=100MB RustFS）& GitHub Releases 大包导入 + 审核流
 */
import { type FormEvent } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Input, Textarea } from '@lec-space/ui/input';
import { Field, FieldLabel } from '@lec-space/ui/field';
import { CopyButton } from '@lec-space/ui/copy-button';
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
  type MiniAppVisibility,
  type OrbitAppManifest,
  type RunningMiniAppState,
} from '@shared/miniapp';
import { getOrbitClient } from '@/services/orbitClient';
import { orbitServerApi } from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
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

import { useHubWorkspacePart1 } from './useHubWorkspaceState';
import { workshopActionLabels, getPendingRelease } from '../hubWorkspaceShared';
import type { WorkshopAction, UnifiedHubCard } from '../hubWorkspaceShared';
import {
  hubExtensionKindLabel,
  resolveDefaultUploadVisibility,
  resolveHubExtensionKind,
  uploadReviewHint,
  uploadVisibilityCallout,
  uploadVisibilityOptionLabel,
} from '../hubExtensionUx';
import type { ExtensionKind } from '@shared/extension';
export function useHubWorkspacePart2(prev: ReturnType<typeof useHubWorkspacePart1>) {
  const { auth, canReview, canManageApps, hubRuntime, hubBuiltins, hubInstalled, hubCatalog, myCatalogItems, hubPresence, hubLoading, hubError, refreshHubData, refreshHubLocal, pollHubPresence, refreshHubPresence, launchingAppIds, installProgressByAppId, launchTasks, tab, setTab, engineFilter, setEngineFilter, query, setQuery, devOpen, setDevOpen, devTab, setDevTab, pickedDirPath, setPickedDirPath, pickedDirManifest, setPickedDirManifest, devDirMode, setDevDirMode, devUrl, setDevUrl, devUrlName, setDevUrlName, devUrlAppId, setDevUrlAppId, devUrlMode, setDevUrlMode, devUrlIso, setDevUrlIso, uploadOpen, setUploadOpen, uploadTarget, setUploadTarget, uploadSource, setUploadSource, zipInfo, setZipInfo, uploadChannel, setUploadChannel, uploadVisibility, setUploadVisibility, refreshMyCatalog, ghManifestPreview, workshopAction, setWorkshopAction, workshopActionSubmitting, setWorkshopActionSubmitting, workshopActionError, setWorkshopActionError, uploadChangelog, setUploadChangelog, directPublish, setDirectPublish, uploadSubmitting, setUploadSubmitting, uploadErr, setUploadErr, ghUrl, setGhUrl, ghSha256, setGhSha256, ghIconUrl, setGhIconUrl, ghManifestText, setGhManifestText, ghFnFiles, setGhFnFiles, ghFnLoading, setGhFnLoading, ghFnReadSeqRef, ghFnLoadingRef, ghFnFilesInputRef, ghFnDirInputRef, ghManifestFunctions, ghMissingRoutes, ghFnTotalBytes, fnDialogTarget, setFnDialogTarget, engagementTarget, setEngagementTarget, profileSeed, setProfileSeed, leaderboardSort, setLeaderboardSort, leaderboardType, setLeaderboardType, defaultItems, defaultBoard, filteredItems, setLeaderboardItems, leaderboardItems, leaderboardLoading, setLeaderboardLoading, prevRunningCountRef, previousBoard, leaderboardRequest, loadLeaderboard, workspaceApp, pendingCount, unifiedCards, filteredCards, handleLaunchCard, handlePickLocalDir, handleLaunchLocalDir, handleLaunchDevUrl, invalidateGitHubFnSelection, handleUploadOpenChange, handleUploadSourceChange, openUploadDialog, handleSelectGitHubFnFiles, handlePickZip } = prev;
  const resolveUploadManifest = () => {
    if (uploadTarget) {
      const existing = myCatalogItems.find((item) => item.id === uploadTarget.appId)
        ?? hubCatalog.find((item) => item.id === uploadTarget.appId);
      const existingManifest = existing?.activeVersion?.manifest ?? existing?.latestVersion?.manifest;
      if (existingManifest) return existingManifest;
    }
    if (uploadSource === 'zip') return zipInfo?.manifest ?? null;
    return ghManifestPreview;
  };
  const resolveUploadVisibilityDefault = () => {
    if (uploadTarget) {
      const existing = myCatalogItems.find((item) => item.id === uploadTarget.appId)
        ?? hubCatalog.find((item) => item.id === uploadTarget.appId);
      if (existing?.visibility) return existing.visibility;
    }
    const manifest = resolveUploadManifest();
    if (manifest) return resolveDefaultUploadVisibility(manifest);
    return 'public';
  };
  const resolvedUploadVisibility = uploadVisibility ?? resolveUploadVisibilityDefault();
  const resolvedUploadKind: ExtensionKind | null = (() => {
    const manifest = resolveUploadManifest();
    return manifest ? resolveHubExtensionKind(manifest) : null;
  })();
  const uploadVisibilityOptions: Array<{ value: MiniAppVisibility; label: string }> = [
    { value: 'public', label: uploadVisibilityOptionLabel('public', resolvedUploadKind) },
    { value: 'unlisted', label: uploadVisibilityOptionLabel('unlisted', resolvedUploadKind) },
  ];
  const uploadVisibilityHelp = uploadVisibilityCallout(resolvedUploadKind);
  const uploadReviewDescription = uploadReviewHint(resolvedUploadVisibility, resolvedUploadKind);
  const handleSubmitUpload = async (e: FormEvent) => {
    e.preventDefault();
    if (uploadSource === 'github' && (ghFnLoadingRef.current || ghFnLoading)) {
      setUploadErr('正在读取云函数源码，请稍后再提交');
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
        visibility: resolvedUploadVisibility,
      };
      let uploaded: MiniAppCatalogItem | null = null;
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
        uploaded = await orbitServerApi.uploadMiniAppZip({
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
            setUploadErr(`已声明 manifest.functions，请先选择 ${manifest.functions.dir}/ 下的云函数源码文件`);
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
        uploaded = await orbitServerApi.importGitHubMiniApp({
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
      setUploadVisibility(null);
      await refreshHubData({ afterWrite: true });
      if (tab === 'mine') void refreshMyCatalog();
      const resolveTitle = () => {
        if (uploaded?.publishMode === 'team_direct') {
          return uploadTarget ? '新版本已团队直发' : '作品已团队直发';
        }
        if (submission.directPublish) {
          return '作品已直接上架';
        }
        if (uploadTarget) {
          return '新版本已提交审核';
        }
        return '作品上传成功';
      };
      const resolveDescription = () => {
        if (submission.visibility === 'unlisted') {
          if (resolvedUploadKind === 'extension' && uploaded?.publishMode !== 'team_direct') {
            return '扩展需审核；通过后仅内部成员可通过作品 ID 或链接查看，不进入公开目录、搜索与排行榜。';
          }
          return '仅内部成员可通过作品 ID 或链接查看，不进入公开目录、搜索与排行榜。';
        }
        if (resolvedUploadKind === 'extension' && submission.channel !== 'preview' && !submission.directPublish) {
          return '扩展需人工审核；通过后所有成员都能在工坊看到此版本。';
        }
        if (submission.channel === 'preview') return undefined;
        if (submission.directPublish) return '所有成员都可以在工坊打开这部作品。';
        return '审核通过后，所有成员都能看到此版本。';
      };
      notifyToast({
        tone: 'success',
        title: resolveTitle(),
        description: resolveDescription(),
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
      if (tab === 'mine') void refreshMyCatalog();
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
    { value: 'tool', label: '工具' },
    { value: 'minigame', label: '小游戏' },
    { value: 'extension', label: '扩展' },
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
              类型：{hubExtensionKindLabel(resolveHubExtensionKind(zipInfo.manifest))} · 引擎：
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
          placeholder="GitHub Releases ZIP 下载直链（https://github.com/.../releases/download/...）"
          value={ghUrl}
          onValueChange={setGhUrl}
        />
      </Field>
      {ghUrl && <CopyButton value={ghUrl} label="复制构建包链接" />}
      <Input
        placeholder="64 位 SHA256 校验值"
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
                已找到所有路由的入口文件：{ghManifestFunctions.routes.join('、')}
              </span>
            )}
            {!ghFnLoading && ghManifestFunctions && ghMissingRoutes.length > 0 && (
              <span className={styles.ghFnWarn}>
                以下路由缺少入口文件：{ghMissingRoutes.join('、')}（需 .ts / .js / .mjs）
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
  return { handleSubmitUpload, approveVersion, openWorkshopAction, submitWorkshopAction, handleClearCache, resolveSegItems, segItems, getSubmissionLabel, renderUploadSource, resolvedUploadVisibility, resolvedUploadKind, uploadVisibilityOptions, uploadVisibilityHelp, uploadReviewDescription };
}
