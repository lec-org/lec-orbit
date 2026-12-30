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
import { useSessionStore, selectAccountScope } from '@/stores/useOrbitStore';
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

const ENGINE_FILTERS: EngineFilter[] = ['all', 'web', 'cocos', 'unity', 'godot'];

export function HubPage(): JSX.Element {
  const scope = useSessionStore(selectAccountScope);
  return <HubWorkspace key={scope} scope={scope} />;
}

import { useHubWorkspacePart1 } from './hooks/useHubWorkspaceState';
import { useHubWorkspacePart2 } from './hooks/useHubUploadActions';
import { useHubWorkspacePart3 } from './hooks/useHubWorkspacePanels';
import { useHubWorkspacePart4 } from './hooks/useHubWorkspaceView';
import { MiniAppShareDialog } from './MiniAppShareDialog';
import {
  ExtensionPermissionPromptDialog,
  ExtensionPermissionsDialog,
} from '@/components/ExtensionPermissionDialogs';
import { extensionScopeLabel } from '@shared/extension';
import { workshopActionLabels, describeWorkshopAction, MiniAppWorkspaceHost } from './hubWorkspaceShared';
import type { HubFilterTab, LeaderboardSort, LeaderboardTypeFilter, EngineFilter } from './hubWorkspaceShared';

function HubWorkspace({ scope }: { scope: string }): JSX.Element {
  const part1 = useHubWorkspacePart1({ scope });
  const part2 = useHubWorkspacePart2(part1);
  const part3 = useHubWorkspacePart3({ ...part1, ...part2 });
  const part4 = useHubWorkspacePart4({ ...part1, ...part2, ...part3 });
  const { auth, canReview, canManageApps, hubRuntime, hubBuiltins, hubInstalled, hubCatalog, hubPresence, hubLoading, hubError, refreshHubData, refreshHubLocal, pollHubPresence, refreshHubPresence, launchingAppIds, installProgressByAppId, launchTasks, tab, setTab, engineFilter, setEngineFilter, query, setQuery, devOpen, setDevOpen, devTab, setDevTab, pickedDirPath, setPickedDirPath, pickedDirManifest, setPickedDirManifest, devDirMode, setDevDirMode, devUrl, setDevUrl, devUrlName, setDevUrlName, devUrlAppId, setDevUrlAppId, devUrlMode, setDevUrlMode, devUrlIso, setDevUrlIso, uploadOpen, setUploadOpen, uploadTarget, setUploadTarget, uploadSource, setUploadSource, zipInfo, setZipInfo, uploadChannel, setUploadChannel, setUploadVisibility, resolvedUploadVisibility, lookupOpen, setLookupOpen, lookupAppId, setLookupAppId, detailAppId, setDetailAppId, refreshMyCatalog, workshopAction, setWorkshopAction, workshopActionSubmitting, setWorkshopActionSubmitting, workshopActionError, setWorkshopActionError, uploadChangelog, setUploadChangelog, directPublish, setDirectPublish, uploadSubmitting, setUploadSubmitting, uploadErr, setUploadErr, ghUrl, setGhUrl, ghSha256, setGhSha256, ghIconUrl, setGhIconUrl, ghManifestText, setGhManifestText, ghFnFiles, setGhFnFiles, ghFnLoading, setGhFnLoading, ghFnReadSeqRef, ghFnLoadingRef, ghFnFilesInputRef, ghFnDirInputRef, ghManifestFunctions, ghMissingRoutes, ghFnTotalBytes, fnDialogTarget, setFnDialogTarget, engagementTarget, setEngagementTarget, profileSeed, setProfileSeed, leaderboardSort, setLeaderboardSort, leaderboardType, setLeaderboardType, defaultItems, defaultBoard, filteredItems, setLeaderboardItems, leaderboardItems, leaderboardLoading, setLeaderboardLoading, prevRunningCountRef, previousBoard, leaderboardRequest, loadLeaderboard, workspaceApp, pendingCount, unifiedCards, filteredCards, handleLaunchCard, handlePickLocalDir, handleLaunchLocalDir, handleLaunchDevUrl, invalidateGitHubFnSelection, handleUploadOpenChange, handleUploadSourceChange, openUploadDialog, handleSelectGitHubFnFiles, handlePickZip, handleSubmitUpload, approveVersion, openWorkshopAction, submitWorkshopAction, handleClearCache, resolveSegItems, segItems, getSubmissionLabel, renderUploadSource, renderDeveloperTools, canLaunchShortcut, renderLeaderboard, renderPresence, resolveHubWorkspace, capabilityFilter, setCapabilityFilter, extensionCapabilityOptions, extensionStates, permissionPrompt, permissionPromptBusy, permissionPromptError, confirmPermissionPrompt, cancelPermissionPrompt, cancelExtensionUninstall, confirmExtensionUninstall, uninstallTarget, uninstallBusy, permissionsTarget, permissionsBusy, permissionsError, closeExtensionPermissions, grantFromPermissions, revokeFromPermissions, resolvedUploadKind, uploadVisibilityOptions, uploadVisibilityHelp, uploadReviewDescription, handleLaunchDetail } = { ...part1, ...part2, ...part3, ...part4 };
  if (workspaceApp) {
    return <MiniAppWorkspaceHost app={workspaceApp} />;
  }
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.heading}>工坊</h1>

        <div className={styles.headerActions}>
          <Button
            variant="secondary"
            size="sm"
            icon={<ExternalLink size={14} />}
            onClick={() => setLookupOpen(true)}
          >
            按 ID 打开
          </Button>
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
              placeholder="搜索作品名称、标签或作者"
              value={query}
              onValueChange={setQuery}
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={13} />}
            disabled={hubLoading}
            onClick={() => {
              void refreshHubData();
              if (tab === 'mine') void refreshMyCatalog();
            }}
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
          {tab === 'extension' ? (
            <div className={styles.engineFilters}>
              <Button variant="ghost" size="sm"
                type="button"
                className={`${styles.filterChip} ${capabilityFilter === 'all' ? styles.filterChipActive : ''}`}
                onClick={() => setCapabilityFilter('all')}
              >
                全部能力
              </Button>
              {extensionCapabilityOptions.map((scope) => (
                <Button variant="ghost" size="sm"
                  key={scope}
                  type="button"
                  className={`${styles.filterChip} ${capabilityFilter === scope ? styles.filterChipActive : ''}`}
                  onClick={() => setCapabilityFilter(scope)}
                >
                  {extensionScopeLabel(scope)}
                </Button>
              ))}
            </div>
          ) : (
            <div className={styles.engineFilters}>
              {ENGINE_FILTERS.map((eng) => (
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
          )}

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
        title="本地调试"
      >
        <div className={styles.dialogBody}>
          <SegmentedControl
            value={devTab}
            onValueChange={(v) => setDevTab(v as 'dir' | 'url')}
            options={[
              { value: 'dir', label: '本地构建目录（适合游戏引擎）' },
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
          ? `请保留清单中的作品 ID「${uploadTarget.appId}」，建议调高版本号（version）后重新打包。${uploadReviewDescription}历史版本和存档会保留。`
          : '构建包超过 100 MB 时，请通过 GitHub Releases 链接导入。'}
      >
        <form className={styles.dialogBody} onSubmit={handleSubmitUpload}>
          <SegmentedControl
            value={uploadSource}
            onValueChange={(v) => handleUploadSourceChange(v as 'zip' | 'github')}
            options={[
              { value: 'zip', label: '上传 ZIP / .lecapp（≤ 100MB）' },
              { value: 'github', label: 'GitHub Releases 导入' },
            ]}
          />

          {renderUploadSource()}

          {!uploadTarget && <div className={styles.modeSelectRow}>
            <span className={styles.fieldLabel}>发布通道</span>
            <SegmentedControl
              value={uploadChannel}
              onValueChange={(v) => setUploadChannel(v as 'release' | 'preview')}
              options={[
                { value: 'release', label: '正式版' },
                { value: 'preview', label: '体验版（仅作者可见）' },
              ]}
            />
          </div>}

          <div className={styles.modeSelectRow}>
            <span className={styles.fieldLabel}>可见性</span>
            <SegmentedControl
              value={resolvedUploadVisibility}
              onValueChange={(v) => {
                if (v === 'public' || v === 'unlisted') setUploadVisibility(v);
              }}
              options={uploadVisibilityOptions}
            />
          </div>

          <Callout tone="info">
            {uploadVisibilityHelp}
          </Callout>

          <Input
            placeholder="更新日志（选填，例如：新增双人对战模式）"
            value={uploadChangelog}
            onValueChange={setUploadChangelog}
          />

          {!uploadTarget && canReview && uploadChannel === 'release' && resolvedUploadKind !== 'extension' && (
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
      <OrbitModalDialog
        open={lookupOpen}
        onOpenChange={setLookupOpen}
        size="sm"
        title="按作品 ID 打开详情"
        description="内部成员可输入作品 ID 查看详情；unlisted 不会出现在公开目录中。"
      >
        <div className={styles.dialogBody}>
          <Input
            placeholder="输入作品 ID（例如 team-tool）"
            value={lookupAppId}
            onValueChange={setLookupAppId}
          />
          <div className={styles.dialogFooter}>
            <Button variant="secondary" size="sm" onClick={() => setLookupOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!lookupAppId.trim()}
              onClick={() => {
                const appId = lookupAppId.trim();
                setLookupOpen(false);
                setLookupAppId('');
                setDetailAppId(appId);
              }}
            >
              打开详情
            </Button>
          </div>
        </div>
      </OrbitModalDialog>
      <MiniAppShareDialog appId={detailAppId} onClose={() => setDetailAppId(null)} onLaunch={handleLaunchDetail} />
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
      <ExtensionPermissionPromptDialog
        prompt={permissionPrompt}
        busy={permissionPromptBusy}
        error={permissionPromptError}
        onCancel={cancelPermissionPrompt}
        onConfirm={() => void confirmPermissionPrompt()}
      />
      <ExtensionPermissionsDialog
        open={Boolean(permissionsTarget)}
        appId={permissionsTarget?.appId ?? ''}
        appName={permissionsTarget?.appName ?? ''}
        manifest={permissionsTarget?.manifest ?? null}
        state={permissionsTarget ? extensionStates[permissionsTarget.appId] : undefined}
        busy={permissionsBusy}
        error={permissionsError}
        onOpenChange={(open) => { if (!open) closeExtensionPermissions(); }}
        onGrant={(appId, scopes) => void grantFromPermissions(appId, scopes)}
        onRevoke={(appId, scopes) => void revokeFromPermissions(appId, scopes)}
      />
      <OrbitAlertDialog
        open={Boolean(uninstallTarget)}
        onOpenChange={(open) => { if (!open) cancelExtensionUninstall(); }}
        title={uninstallTarget ? `卸载《${uninstallTarget.appName}》扩展？` : '卸载扩展'}
        description="卸载后会移除本机安装包，已授予的扩展权限仍保留在本机账号下，可重新安装后继续使用。"
        confirmLabel="确认卸载"
        busy={uninstallBusy}
        onConfirm={() => void confirmExtensionUninstall()}
      />
    </div>
  );
}
