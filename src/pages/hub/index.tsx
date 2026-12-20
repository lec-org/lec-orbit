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

export function HubPage(): JSX.Element {
  const scope = useOrbitStore(selectAccountScope);
  return <HubWorkspace key={scope} scope={scope} />;
}

import { useHubWorkspacePart1 } from './indexHubWorkspacePart1';
import { useHubWorkspacePart2 } from './indexHubWorkspacePart2';
import { useHubWorkspacePart3 } from './indexHubWorkspacePart3';
import { useHubWorkspacePart4 } from './indexHubWorkspacePart4';
import { workshopActionLabels, describeWorkshopAction, MiniAppWorkspaceHost } from './hubWorkspaceShared';
import type { HubFilterTab, LeaderboardSort, LeaderboardTypeFilter, EngineFilter } from './hubWorkspaceShared';

function HubWorkspace({ scope }: { scope: string }): JSX.Element {
  const part1 = useHubWorkspacePart1({ scope });
  const part2 = useHubWorkspacePart2(part1);
  const part3 = useHubWorkspacePart3({ ...part1, ...part2 });
  const part4 = useHubWorkspacePart4({ ...part1, ...part2, ...part3 });
  const { auth, canReview, canManageApps, hubRuntime, hubBuiltins, hubInstalled, hubCatalog, hubPresence, hubLoading, hubError, refreshHubData, refreshHubLocal, pollHubPresence, refreshHubPresence, launchingAppIds, installProgressByAppId, launchTasks, tab, setTab, engineFilter, setEngineFilter, query, setQuery, devOpen, setDevOpen, devTab, setDevTab, pickedDirPath, setPickedDirPath, pickedDirManifest, setPickedDirManifest, devDirMode, setDevDirMode, devUrl, setDevUrl, devUrlName, setDevUrlName, devUrlAppId, setDevUrlAppId, devUrlMode, setDevUrlMode, devUrlIso, setDevUrlIso, uploadOpen, setUploadOpen, uploadTarget, setUploadTarget, uploadSource, setUploadSource, zipInfo, setZipInfo, uploadChannel, setUploadChannel, workshopAction, setWorkshopAction, workshopActionSubmitting, setWorkshopActionSubmitting, workshopActionError, setWorkshopActionError, uploadChangelog, setUploadChangelog, directPublish, setDirectPublish, uploadSubmitting, setUploadSubmitting, uploadErr, setUploadErr, ghUrl, setGhUrl, ghSha256, setGhSha256, ghIconUrl, setGhIconUrl, ghManifestText, setGhManifestText, ghFnFiles, setGhFnFiles, ghFnLoading, setGhFnLoading, ghFnReadSeqRef, ghFnLoadingRef, ghFnFilesInputRef, ghFnDirInputRef, ghManifestFunctions, ghMissingRoutes, ghFnTotalBytes, fnDialogTarget, setFnDialogTarget, engagementTarget, setEngagementTarget, profileSeed, setProfileSeed, leaderboardSort, setLeaderboardSort, leaderboardType, setLeaderboardType, defaultItems, defaultBoard, filteredItems, setLeaderboardItems, leaderboardItems, leaderboardLoading, setLeaderboardLoading, prevRunningCountRef, previousBoard, leaderboardRequest, loadLeaderboard, workspaceApp, pendingCount, unifiedCards, filteredCards, handleLaunchCard, handlePickLocalDir, handleLaunchLocalDir, handleLaunchDevUrl, invalidateGitHubFnSelection, handleUploadOpenChange, handleUploadSourceChange, openUploadDialog, handleSelectGitHubFnFiles, handlePickZip, handleSubmitUpload, approveVersion, openWorkshopAction, submitWorkshopAction, handleClearCache, resolveSegItems, segItems, getSubmissionLabel, renderUploadSource, renderDeveloperTools, canLaunchShortcut, renderLeaderboard, renderPresence, resolveHubWorkspace } = { ...part1, ...part2, ...part3, ...part4 };
  if (workspaceApp) {
    return <MiniAppWorkspaceHost app={workspaceApp} />;
  }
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
