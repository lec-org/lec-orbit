import { canAccessAdminWorkspace, orbitRoleLabel } from '@shared/permissions';
import { DesktopUpdateStage, PunchReceiptState } from '../shared/business-enums';
import { AttendeeReply } from '../shared/calendar-enums';
import { OrbitNavKey, WorkspaceDisplayMode } from '../shared/business-enums';
/** Orbit 桌面主壳：左上角头像信息卡、精简侧栏导航、卡牌工坊、内嵌文档与悬浮球/授权子窗路由。 */
import {
  Fragment,
  Suspense,
  lazy,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from 'react';
import { OrbitCommandPalette } from '@/components/OrbitCommandPalette';
import { OrbitBackdrop, useBackdropFlow } from '@/components/ui/OrbitBackdrop';
import { backdropPresets, resolveBackdropPreset } from '@/components/ui/backdropPresets';
import { OrbitGlassDropdownMenu } from '@/components/ui/OrbitOverlayLayer';
import { GlassDropdownMenuTrigger, GlassDropdownMenuContent, GlassDropdownMenuItem } from '@lec-space/ui/dropdown-menu';
import { GlassDock, GlassDockItem, GlassDockSeparator } from '@lec-space/ui/dock';
import { GlassSidebar, GlassSidebarContent, GlassSidebarFooter, GlassSidebarItem } from '@lec-space/ui/sidebar';
import { SidebarTooltip } from '@/components/SidebarTooltip';
import { Avatar } from '@lec-space/ui/avatar';
import { Badge } from '@lec-space/ui/plain-badge';
import { Button } from '@lec-space/ui/plain-button';
import { Tag } from '@lec-space/ui/tag';
import {
  Bell,
  BookOpen,
  CalendarDays,
  Clock3,
  Download,
  LogOut,
  Settings,
  Users,
} from '@lec-space/icons';
import { ChevronDown, PanelLeftClose, PanelLeftOpen, Compass, Gamepad2, GraduationCap, ShieldCheck, Sparkles, Terminal, X } from 'lucide-react';
import { formatReadableDuration, getCurrentIsoWeek } from '@shared/punch';
import { DEFAULT_WEEK_TARGET_SECONDS } from '@shared/punch';
import { evaluateFocusReminder } from '@shared/reminders';
import { evaluateCalendarReminders } from '@shared/calendar';
import { evaluateClassReminder } from '@shared/schedule';
import { compareOrbitSemver } from '@shared/updateChangelog';
import { MiniAppBackgroundTray } from '@/components/MiniAppBackgroundTray';
import { MiniAppLaunchProgressModal } from '@/components/MiniAppLaunchProgressModal';
import { UpdateChangelogDialog } from '@/components/UpdateChangelogDialog';
import { getOrbitClient, isDesktopRuntime } from '@/services/orbitClient';
import { connectOrbitWebSocket } from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { OrbitUIProvider } from '@/components/ui/OrbitUIProvider';
import { useCalendarStore } from '@/stores/useCalendarStore';
import { useHubLaunchStore } from '@/stores/useHubLaunchStore';
import { useOrbitStore, type OrbitNavTab } from '@/stores/useOrbitStore';
import { useScheduleStore } from '@/stores/useScheduleStore';
import { ApprovePage } from '@/pages/approve';
// 管理中心页包含 TipTap 富文本邮件编辑器，按需懒加载避免拖累其他用户的首屏渲染与包体
const CaptainAdminPage = lazy(() =>
  import('@/pages/captain-admin').then((m) => ({ default: m.CaptainAdminPage })),
);
import { DocWorkspacePage } from '@/pages/doc-workspace';
const DesktopPetPage = lazy(() => import('@/pages/desktop-pet').then(m => ({ default: m.DesktopPetPage })));
const FloatingBallPage = lazy(() => import('@/pages/floating-ball').then(m => ({ default: m.FloatingBallPage })));
import { HubPage } from '@/pages/hub';
import { MiniAppSidepanelHost } from '@/pages/hub/MiniAppSidepanelHost';
import { MiniAppStandaloneShell } from '@/pages/hub/MiniAppStandaloneShell';
import { InboxPage } from '@/pages/inbox';
import { LoginModal } from '@/pages/login';
import { ProductNavPage } from '@/pages/product-nav';
import { PunchCardsPage } from '@/pages/punch-cards';
import { PunchGrowthPage } from '@/pages/punch-growth';
import { StudioHubWorkspace } from '@/pages/punch-studio/StudioHubWorkspace';
import { PunchTodayPage } from '@/pages/punch-today';
import { SchedulePage } from '@/pages/schedule';
import { SettingsPage } from '@/pages/settings';
import styles from './App.module.css';

interface NavItem {
  id: OrbitNavTab;
  label: string;
  /** 该入口之前开启新的导航分组。 */
  startsGroup?: boolean;
  icon: ReactNode;
  badgeCount?: number;
}

const SIDEBAR_PREFS_STORAGE_KEY = 'orbit:sidebar-prefs:v1';
/** 压缩窄栏宽度：82px 完整包住 macOS 顶部三色红绿灯并留出呼吸边距 */
const SIDEBAR_COLLAPSED_WIDTH = 82;
const SIDEBAR_DEFAULT_WIDTH = 214;
const SIDEBAR_MIN_EXPANDED_WIDTH = 180;
const SIDEBAR_MAX_EXPANDED_WIDTH = 260;
/** 滞回阈值：向左拖过 122px 吸附折叠，向右拖过 138px 展开，避免在临界线反复抖动 */
const SIDEBAR_COLLAPSE_ENTER_X = 122;
const SIDEBAR_COLLAPSE_EXIT_X = 138;

interface SidebarPrefs {
  mode: 'dock' | 'sidebar';
  expandedWidth: number;
}

function clampSidebarExpandedWidth(width: number): number {
  return Math.max(
    SIDEBAR_MIN_EXPANDED_WIDTH,
    Math.min(SIDEBAR_MAX_EXPANDED_WIDTH, Math.round(width)),
  );
}

function readInitialSidebarPrefs(): SidebarPrefs {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_PREFS_STORAGE_KEY);
    if (raw) {
      // 旧版同名键保存 collapsed，保留用户主动选择的文字侧栏和拖拽宽度。
      const parsed = JSON.parse(raw) as Partial<SidebarPrefs> & { collapsed?: boolean };
      return {
        mode: parsed.mode === 'sidebar' || (parsed.mode === undefined && parsed.collapsed === false) ? 'sidebar' : 'dock',
        expandedWidth:
          typeof parsed.expandedWidth === 'number' && Number.isFinite(parsed.expandedWidth)
            ? clampSidebarExpandedWidth(parsed.expandedWidth)
            : SIDEBAR_DEFAULT_WIDTH,
      };
    }
    const legacy = window.localStorage.getItem('orbit:sidebar-collapsed:v1');
    if (legacy === '0' || legacy === '1') {
      return { mode: legacy === '0' ? 'sidebar' : 'dock', expandedWidth: SIDEBAR_DEFAULT_WIDTH };
    }
  } catch {
    // 忽略本地存储异常
  }
  return { mode: 'dock', expandedWidth: SIDEBAR_DEFAULT_WIDTH };
}

function saveSidebarPrefs(prefs: SidebarPrefs): void {
  try {
    window.localStorage.setItem(SIDEBAR_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 忽略本地存储异常
  }
}

/** 仅在矮窗被更新或后台任务占用空间时缩小图标，同时把用户偏好的基础尺寸与放大倍率交给 Dock 算法。 */
function OrbitDock({ children, count, nativeTooltip, live, preferredSize, magnification }: {
  children: ReactNode;
  count: number;
  nativeTooltip: boolean;
  live: boolean;
  preferredSize: number;
  magnification: number;
}) {
  const stage = useRef<HTMLElement>(null);
  const [baseSize, setBaseSize] = useState(preferredSize);
  useLayoutEffect(() => {
    const node = stage.current;
    if (!node) return;
    const resize = () => setBaseSize(Math.max(22, Math.min(preferredSize, Math.floor((node.clientHeight - 88) / count))));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, [count, preferredSize]);
  const distance = Math.round(112 + Math.max(0, magnification - 1) * 48);
  return (
    // 前景导航不参与背景取样。低磨砂保留底板细格和渐变，托盘只保留方片自身的投影。
    <nav data-glass-skip="" className={styles.dockStage} aria-label="主导航" ref={stage}>
      <GlassDock data-orbit-nav-glass="" live={live} orientation="vertical" baseSize={baseSize} magnification={magnification} distance={distance}
        tint={0.25} blur={1.25} optics={{ shadow: 0 }} className={`${styles.dock} orbit-no-drag`}
        tooltipMode={nativeTooltip ? 'native' : 'popover'}>
        {children}
      </GlassDock>
    </nav>
  );
}

import { useAppPart1 } from './AppAppPart1';
import { useAppPart2 } from './AppAppPart2';

export function App(): JSX.Element {
  const part1 = useAppPart1();
  const part2 = useAppPart2(part1);
  const { isFloatingBall, approveMatch, approveChallengeId, miniAppWinMatch, standaloneMiniAppId, isDesktopPet, isAuxiliaryWindow, ready, activeTab, config, auth, canAccessAdmin, authEpoch, attendance, weeklyStats, notifications, orbitNotifications, orbitAnnouncements, loginModalOpen, updateInfo, updateBannerDismissed, hubRuntime, docCanCoverTooltip, blogCanCoverTooltip, bootstrap, setActiveTab, setCaptainAdminSection, setAuthState, retryAuthRestore, signOut, setDocState, setHubRuntime, setBlogState, setUpdateInfo, dismissUpdateBanner, setLoginModalOpen, toggleCheckInOut, applyOrbitWsEvent, syncStaleData, sendAttendanceHeartbeat, isCheckedIn, updateConfig, profileMenuOpen, setProfileMenuOpen, sidebarPrefs, setSidebarPrefs, sidebarResizing, setSidebarResizing, shellRef, sidebarPrefsRef, dockBaseSize, dockMagnification, collapsedSidebarWidth, sidebarCollapsed, sidebarWidth, updateDialogOpen, setUpdateDialogOpen, whatsNewState, setWhatsNewState, notifiedVersionRef, whatsNewCheckedRef, systemDark, setSystemDark, activeBackdropPreset, backdropMotionEnabled, isBackdropFlowing, getEffectiveTheme, resolvedTheme, unreadCount, toggleSidebarCollapsed, activeSidebarDragCleanupRef, handleSidebarEdgePointerDown, navItems, isMac, displayName, roleLabel, profileLabel, profileIdentity, resolveProfileTrigger, profileTrigger, nativeSidebarTooltips, shortcut, commandButton, handleSignOut, modeLabel, modeButton, navigation, resolveFooter, footer } = { ...part1, ...part2 };
  if (isDesktopPet) return <Suspense fallback={null}><DesktopPetPage /></Suspense>;
  if (isFloatingBall) {
    return (
      <OrbitUIProvider colorScheme={config.theme}>
        <Suspense fallback={null}><FloatingBallPage /></Suspense>
      </OrbitUIProvider>
    );
  }
  if (standaloneMiniAppId) {
    return (
      <OrbitUIProvider colorScheme={config.theme}>
          <MiniAppStandaloneShell appId={standaloneMiniAppId} />
      </OrbitUIProvider>
    );
  }
  if (approveChallengeId) {
    return (
      <OrbitUIProvider colorScheme={config.theme} withToastRegion>
        <ApprovePage initialChallengeId={approveChallengeId} />
      </OrbitUIProvider>
    );
  }
  return (
    <OrbitUIProvider colorScheme={config.theme} syncNativeOverlay withToastRegion>
        <div
          ref={shellRef}
          className={`${styles.shell} ${!isMac ? styles.shellWin : ''} ${
            sidebarResizing ||
            activeTab === OrbitNavKey.Doc ||
            activeTab === 'blogs' ||
            activeTab === 'hub' ||
            hubRuntime.apps.some((a) => a.mode === WorkspaceDisplayMode.Sidepanel)
              ? styles.shellResizing
              : ''
          }`}
          style={{ ['--orbit-sidebar-width' as string]: `${sidebarWidth}px` }}
        >
          <OrbitBackdrop preset={activeBackdropPreset} motion={backdropMotionEnabled} theme={resolvedTheme} flowing={isBackdropFlowing} />
          {isMac && (
            <div className={`${styles.macTopDragStrip} orbit-drag`} aria-hidden="true" />
          )}
          {!isMac && (
            <header className={`${styles.winTitlebar} orbit-drag`} aria-label="窗口标题栏">
              <img src="./icon.png" alt="" className={styles.winTitleIcon} />
              <span className={styles.winTitleText}>Orbit · 伴程</span>
            </header>
          )}
          <aside
            data-nav-mode={sidebarPrefs.mode}
            className={`${styles.sidebar} ${isMac ? styles.sidebarMac : ''} ${
              sidebarCollapsed ? styles.sidebarCollapsed : ''
            } orbit-drag`}
          >
            <div className={`${styles.topBar} orbit-drag`}>
              <OrbitGlassDropdownMenu key={auth.profile?.subject ?? "guest"} avoidNativeView open={auth.authenticated && profileMenuOpen} onOpenChange={setProfileMenuOpen}>
                {profileTrigger}

                {auth.authenticated && (
                  /* GlassDropdownMenu 的 stretch 液态拉伸按纵向计算分离点；采用正下方左对齐展开，避免 side="right" 顶对齐触发方向翻转抖动与 seam 正方形裁切残影。 */
                  <GlassDropdownMenuContent
                    className={`${styles.profilePopover} orbit-no-drag`}
                    side="bottom" align="start"
                    aria-label="个人信息卡"
                  >
                    {/* 所有自定义内容块均标记 data-glass-item，跟随液态玻璃展开完成后统一逐项淡入，避免提前悬空显字。 */}
                    <div data-glass-item="" className={styles.popoverHeader}>
                      <Avatar src={auth.profile?.avatar} alt={displayName} fallback={displayName.slice(0, 1)} size="md" />
                      <div className={styles.popoverIdentity}>
                        <div className={styles.popoverNameRow}>
                          <span className={styles.popoverName}>{displayName}</span>
                          <Tag tone={canAccessAdmin ? 'warning' : 'brand'}>{roleLabel}</Tag>
                        </div>
                        {auth.profile?.username && (
                          <span className={styles.popoverHandle}>@{auth.profile.username}</span>
                        )}
                      </div>
                    </div>

                    <div data-glass-item="" className={styles.popoverStats}>
                      <div className={styles.popoverStatItem}>
                        <span className={styles.popoverStatLabel}>当前状态</span>
                        <span className={styles.popoverStatValue}>
                          {attendance?.isCheckedIn ? '专注打卡中' : '未打卡'}
                        </span>
                      </div>
                      <div className={styles.popoverStatItem}>
                        <span className={styles.popoverStatLabel}>本周累计</span>
                        <span className={styles.popoverStatValue}>
                          {formatReadableDuration(
                            weeklyStats?.totalDurationSeconds ?? attendance?.weekDurationSeconds ?? 0,
                          )}
                        </span>
                      </div>
                    </div>

                    <div data-glass-item="" className={styles.quickPresets} role="group" aria-label="窗口底板">
                      <span>底板</span>
                      {Object.values(backdropPresets).map(preset => (
                        <button key={preset.id} type="button" title={preset.name} aria-label={preset.name}
                          aria-pressed={activeBackdropPreset === preset.id}
                          style={{ background: resolvedTheme === 'dark' ? preset.previewDark : preset.previewLight }}
                          onClick={() => void updateConfig({ backdropPreset: preset.id }).catch(() =>
                            notifyToast({ tone: 'error', title: '窗口底板保存失败' }))} />
                      ))}
                    </div>
                    <div data-glass-item="" className={styles.popoverDivider} />

                    <GlassDropdownMenuItem value="settings" onSelect={() => setActiveTab(OrbitNavKey.Settings)}><Settings size={14} />设置</GlassDropdownMenuItem>
                    <GlassDropdownMenuItem value="sign-out" destructive onSelect={handleSignOut}><LogOut size={14} />退出登录</GlassDropdownMenuItem>
                  </GlassDropdownMenuContent>
                )}
              </OrbitGlassDropdownMenu>
            </div>

            {sidebarCollapsed ? (
              <>
                <OrbitDock live={isBackdropFlowing} count={navItems.length} preferredSize={dockBaseSize} magnification={dockMagnification} nativeTooltip={nativeSidebarTooltips}>
                  {navigation}
                </OrbitDock>
                <div className={styles.dockFooter}>{footer}</div>
              </>
            ) : (
              <GlassSidebar data-orbit-nav-glass="" live={isBackdropFlowing} width="100%" className={styles.glassSidebar}>
                <GlassSidebarContent className={styles.sidebarNav} aria-label="主导航">{navigation}</GlassSidebarContent>
                <GlassSidebarFooter className={styles.sidebarFooter}>{footer}</GlassSidebarFooter>
              </GlassSidebar>
            )}

            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="左右拖动自由调整侧边栏宽度，双击快速切换"
              title="左右拖动调整宽度，向左拖可压缩为窄栏（双击快速切换）"
              className={`${styles.sidebarResizeHandle} ${
                sidebarResizing ? styles.sidebarResizeHandleActive : ''
              } orbit-no-drag`}
              onPointerDown={handleSidebarEdgePointerDown}
              onDoubleClick={() => toggleSidebarCollapsed()}
            />
          </aside>

          <div className={styles.mainArea}>
            <main className={styles.content}>
              {!ready ? (
                <div className={styles.loadingState}>正在初始化工作台…</div>
              ) : (
                <>
                  {activeTab === OrbitNavKey.PunchToday && <PunchTodayPage />}
                  {activeTab === OrbitNavKey.Schedule && <SchedulePage />}
                  {activeTab === OrbitNavKey.PunchGrowth && <PunchGrowthPage />}
                  {activeTab === OrbitNavKey.PunchCards && <PunchCardsPage />}
                  {(activeTab === OrbitNavKey.PunchStudio || activeTab === 'blogs') && <StudioHubWorkspace activeTab={activeTab} />}
                  {activeTab === OrbitNavKey.Doc && <DocWorkspacePage />}
                  {activeTab === OrbitNavKey.Hub && <HubPage />}
                  {activeTab === OrbitNavKey.Inbox && <InboxPage />}
                  {activeTab === OrbitNavKey.CaptainAdmin && canAccessAdmin && (
                    <Suspense fallback={<div className={styles.loadingState}>正在加载管理中心…</div>}>
                      <CaptainAdminPage />
                    </Suspense>
                  )}
                  {activeTab === OrbitNavKey.Products && <ProductNavPage />}
                  {activeTab === OrbitNavKey.Settings && <SettingsPage theme={resolvedTheme} />}
                </>
              )}
            </main>

            {(() => {
              const sidepanelApp = hubRuntime.apps.find((a) => a.mode === WorkspaceDisplayMode.Sidepanel);
              return sidepanelApp ? <MiniAppSidepanelHost app={sidepanelApp} /> : null;
            })()}
          </div>

          {/* 更新前弹窗：展示新版本改动明细、参与修复的 @成员 与一键下载/重启更新 */}
          <UpdateChangelogDialog
            open={updateDialogOpen}
            onOpenChange={setUpdateDialogOpen}
            mode="update"
            version={updateInfo?.latestVersion ?? updateInfo?.currentVersion ?? '0.2.0'}
            previousVersion={updateInfo?.currentVersion}
            publishedAt={updateInfo?.publishedAt}
            releaseUrl={updateInfo?.releaseUrl}
            rawNotes={updateInfo?.releaseNotes}
            changelog={updateInfo?.changelog}
            updateInfo={updateInfo}
          />

          {/* 更新后首次启动自动弹窗（What's New）：展示本次改了啥、都是谁修的 */}
          {whatsNewState && (
            <UpdateChangelogDialog
              open={whatsNewState.open}
              onOpenChange={(nextOpen) => {
                setWhatsNewState((prev) => (prev ? { ...prev, open: nextOpen } : null));
                if (!nextOpen) {
                  void updateConfig({ lastSeenAppVersion: whatsNewState.version });
                }
              }}
              mode="whats-new"
              version={whatsNewState.version}
              previousVersion={whatsNewState.previousVersion}
            />
          )}

          <OrbitCommandPalette sidebarCollapsed={sidebarCollapsed} toggleSidebar={toggleSidebarCollapsed} />
          <MiniAppLaunchProgressModal />
          <LoginModal open={loginModalOpen} onOpenChange={setLoginModalOpen} />
        </div>
    </OrbitUIProvider>
  );
}
