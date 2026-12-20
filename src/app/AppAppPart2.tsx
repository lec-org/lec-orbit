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

export function useAppPart2(prev: ReturnType<typeof useAppPart1>) {
  const { isFloatingBall, approveMatch, approveChallengeId, miniAppWinMatch, standaloneMiniAppId, isDesktopPet, isAuxiliaryWindow, ready, activeTab, config, auth, canAccessAdmin, authEpoch, attendance, weeklyStats, notifications, orbitNotifications, orbitAnnouncements, loginModalOpen, updateInfo, updateBannerDismissed, hubRuntime, docCanCoverTooltip, blogCanCoverTooltip, bootstrap, setActiveTab, setCaptainAdminSection, setAuthState, retryAuthRestore, signOut, setDocState, setHubRuntime, setBlogState, setUpdateInfo, dismissUpdateBanner, setLoginModalOpen, toggleCheckInOut, applyOrbitWsEvent, syncStaleData, sendAttendanceHeartbeat, isCheckedIn, updateConfig, profileMenuOpen, setProfileMenuOpen, sidebarPrefs, setSidebarPrefs, sidebarResizing, setSidebarResizing, shellRef, sidebarPrefsRef, dockBaseSize, dockMagnification, collapsedSidebarWidth, sidebarCollapsed, sidebarWidth, updateDialogOpen, setUpdateDialogOpen, whatsNewState, setWhatsNewState, notifiedVersionRef, whatsNewCheckedRef, systemDark, setSystemDark } = prev;
  const activeBackdropPreset = resolveBackdropPreset(config.backdropPreset);
  const backdropMotionEnabled = config.backdropMotion ?? true;
  const isBackdropFlowing = useBackdropFlow(!isAuxiliaryWindow && backdropMotionEnabled && backdropPresets[activeBackdropPreset].supportsMotion);
  const getEffectiveTheme = () => {
    if (config.theme === 'system') {
      if (systemDark) {
        return 'dark';
      }
      return 'light';
    }
    return config.theme;
  };
  const resolvedTheme: 'light' | 'dark' =
    getEffectiveTheme();
  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
  }, [resolvedTheme]);
  useEffect(() => {
    document.documentElement.dataset.platform = getOrbitClient().platform;
  }, []);
  const unreadCount = useMemo(() => {
    const punchUnread = notifications.filter(
      (n) => n.status !== PunchReceiptState.Acknowledged && n.status !== 'read',
    ).length;
    const orbitNotifUnread = orbitNotifications.filter((n) => !n.isRead).length;
    const annUnread = orbitAnnouncements.filter((a) => !a.isReadByMe).length;
    return punchUnread + orbitNotifUnread + annUnread;
  }, [notifications, orbitNotifications, orbitAnnouncements]);
  const toggleSidebarCollapsed = () => {
    setSidebarPrefs((prev) => {
      const nextMode = prev.mode === 'dock' ? 'sidebar' : 'dock';
      let nextExpandedWidth = prev.expandedWidth;
      if (nextMode === 'sidebar') {
        // 展开侧栏时结合当前伴随栏占位动态夹紧，防止 960px 窄窗下折叠→开伴随栏→展开侧栏压扁主区
        const sidepanelOffset = parseInt(
          getComputedStyle(document.documentElement).getPropertyValue('--orbit-sidepanel-offset') || '0',
          10,
        );
        const safeSidepanel = Number.isFinite(sidepanelOffset) ? sidepanelOffset : 0;
        const maxDynamic = Math.max(
          SIDEBAR_MIN_EXPANDED_WIDTH,
          Math.min(SIDEBAR_MAX_EXPANDED_WIDTH, window.innerWidth - safeSidepanel - 360 - 24),
        );
        nextExpandedWidth = Math.min(nextExpandedWidth, maxDynamic);
      }
      const next: SidebarPrefs = { mode: nextMode, expandedWidth: nextExpandedWidth };
      saveSidebarPrefs(next);
      return next;
    });
  };
  const activeSidebarDragCleanupRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--orbit-sidebar-width', `${sidebarWidth}px`);
    window.dispatchEvent(new CustomEvent('orbit:sidebar-width-change', { detail: sidebarWidth }));
  }, [sidebarWidth]);
  useEffect(() => {
    const onWinResize = () => {
      const cur = sidebarPrefsRef.current;
      if (cur.mode === 'dock') return;
      const sidepanelOffset = parseInt(
        getComputedStyle(document.documentElement).getPropertyValue('--orbit-sidepanel-offset') || '0',
        10,
      );
      const safeSidepanel = Number.isFinite(sidepanelOffset) ? sidepanelOffset : 0;
      const maxDynamic = Math.max(
        SIDEBAR_MIN_EXPANDED_WIDTH,
        Math.min(SIDEBAR_MAX_EXPANDED_WIDTH, window.innerWidth - safeSidepanel - 360 - 24),
      );
      if (cur.expandedWidth > maxDynamic) {
        const next = { ...cur, expandedWidth: maxDynamic };
        setSidebarPrefs(next);
      }
    };
    window.addEventListener('resize', onWinResize);
    return () => {
      window.removeEventListener('resize', onWinResize);
      activeSidebarDragCleanupRef.current?.();
      activeSidebarDragCleanupRef.current = null;
    };
  }, []);
  const handleSidebarEdgePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    activeSidebarDragCleanupRef.current?.();
    const handleEl = e.currentTarget;
    const pointerId = e.pointerId;
    handleEl.setPointerCapture?.(pointerId);

    setSidebarResizing(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    let latestPrefs: SidebarPrefs = { ...sidebarPrefsRef.current };
    let pendingX: number | null = null;
    let rafId: number | null = null;
    let finished = false;

    const applyFrame = () => {
      rafId = null;
      if (pendingX === null) return;
      const pointerX = pendingX;
      pendingX = null;

      const shellEl = shellRef.current;
      const shouldCollapse = latestPrefs.mode === 'dock'
        ? pointerX < SIDEBAR_COLLAPSE_EXIT_X
        : pointerX < SIDEBAR_COLLAPSE_ENTER_X;

      if (shouldCollapse) {
        if (latestPrefs.mode !== 'dock') {
          latestPrefs = { ...latestPrefs, mode: 'dock' };
          shellEl?.style.setProperty('--orbit-sidebar-width', `${collapsedSidebarWidth}px`);
          document.documentElement.style.setProperty('--orbit-sidebar-width', `${collapsedSidebarWidth}px`);
          setSidebarPrefs(latestPrefs);
        }
      } else {
        // 动态保护主内容区至少留出 360px（兼容开启右侧伴随栏时的最小窗口 960px）
        const sidepanelOffset = parseInt(
          getComputedStyle(document.documentElement).getPropertyValue('--orbit-sidepanel-offset') || '0',
          10,
        );
        const safeSidepanel = Number.isFinite(sidepanelOffset) ? sidepanelOffset : 0;
        const maxDynamicWidth = Math.max(
          SIDEBAR_MIN_EXPANDED_WIDTH,
          Math.min(SIDEBAR_MAX_EXPANDED_WIDTH, window.innerWidth - safeSidepanel - 360 - 24),
        );
        const nextWidth = Math.min(maxDynamicWidth, clampSidebarExpandedWidth(pointerX));
        const wasCollapsed = latestPrefs.mode === 'dock';
        latestPrefs = { mode: 'sidebar', expandedWidth: nextWidth };
        // 直接改写 CSS 变量，展开态无级拖动全程 0 React Re-render
        shellEl?.style.setProperty('--orbit-sidebar-width', `${nextWidth}px`);
        document.documentElement.style.setProperty('--orbit-sidebar-width', `${nextWidth}px`);
        if (wasCollapsed) {
          setSidebarPrefs(latestPrefs);
        }
      }
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      pendingX = ev.clientX;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(applyFrame);
      }
    };

    const finishDrag = () => {
      if (finished) return;
      finished = true;
      activeSidebarDragCleanupRef.current = null;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        applyFrame();
      }
      try {
        if (handleEl.hasPointerCapture?.(pointerId)) {
          handleEl.releasePointerCapture(pointerId);
        }
      } catch {
        // 忽略已卸载元素异常
      }
      setSidebarResizing(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      setSidebarPrefs(latestPrefs);
      saveSidebarPrefs(latestPrefs);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', finishDrag);
      window.removeEventListener('blur', finishDrag);
      handleEl.removeEventListener('lostpointercapture', finishDrag);
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      finishDrag();
    };

    activeSidebarDragCleanupRef.current = finishDrag;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', finishDrag);
    window.addEventListener('blur', finishDrag);
    handleEl.addEventListener('lostpointercapture', finishDrag);
  };
  const navItems: NavItem[] = useMemo(
    () => [
      { id: OrbitNavKey.PunchToday, label: '今日专注', icon: <Clock3 size={16} /> },
      { id: OrbitNavKey.Schedule, label: '日程课表', icon: <GraduationCap size={16} /> },
      { id: OrbitNavKey.PunchGrowth, label: '成长记录', icon: <CalendarDays size={16} /> },
      { id: OrbitNavKey.PunchCards, startsGroup: true, label: '卡牌工坊', icon: <Sparkles size={16} /> },
      { id: OrbitNavKey.PunchStudio, label: '工作室', icon: <Users size={16} /> },
      { id: OrbitNavKey.Doc, label: '团队文档', icon: <BookOpen size={16} /> },
      {
        id: OrbitNavKey.Hub,
        label: '工坊',
        icon: <Gamepad2 size={16} />,
        badgeCount: hubRuntime.apps.length || undefined,
      },
      { id: OrbitNavKey.Inbox, startsGroup: true, label: '通知中心', icon: <Bell size={16} />, badgeCount: unreadCount },
      ...(canAccessAdmin
        ? [
            {
              id: OrbitNavKey.CaptainAdmin as OrbitNavTab,
              label: '管理中心',
              icon: <ShieldCheck size={16} />,
            },
          ]
        : []),
      { id: OrbitNavKey.Products, label: '应用导航', icon: <Compass size={16} /> },
    ],
    [unreadCount, hubRuntime.apps.length, canAccessAdmin],
  );
  useEffect(() => {
    if (!ready) return;
    if (activeTab === OrbitNavKey.CaptainAdmin && !auth.permissionsPending && !canAccessAdmin) {
      setCaptainAdminSection(null);
      setActiveTab(OrbitNavKey.PunchToday);
    }
  }, [ready, activeTab, auth.permissionsPending, canAccessAdmin, setActiveTab, setCaptainAdminSection]);
  const isMac = getOrbitClient().platform === 'darwin';
  useEffect(() => {
    if (isAuxiliaryWindow) return;
    const { pet } = getOrbitClient();
    const offNav = pet.onNavigateMain(tab => setActiveTab(tab, tab === OrbitNavKey.Settings ? 'pet' : undefined));
    const offWallet = pet.onWalletChanged(() => {
      window.dispatchEvent(new Event('orbit:wallet-changed'));
      const store = useOrbitStore.getState();
      if (store.auth.authenticated) void store.refreshCardGame({ silent: true, afterWrite: true });
    });
    return () => { offNav(); offWallet(); };
  }, [isAuxiliaryWindow, setActiveTab]);
  const displayName = auth.profile?.name || auth.profile?.username || '未登录';
  const roleLabel = orbitRoleLabel(auth);
  const profileLabel = auth.authenticated ? `${displayName} 的账号菜单` : '登录 LecSSO';
  const profileIdentity = (
    <span className={styles.profileIdentity}>
      <span className={styles.avatarWrap}>
        <Avatar className={styles.sidebarAvatar} src={auth.profile?.avatar} alt="" fallback={displayName.slice(0, 1)} />
        <span aria-hidden="true" className={`${styles.presenceDot} ${attendance?.isCheckedIn ? styles.presenceDotActive : ''}`} />
      </span>
      {!sidebarCollapsed && (
        <>
          <span className={styles.profileInfo}>
            <span className={styles.profileName}>{auth.authenticated ? displayName : '登录 LecSSO'}</span>
            <span className={styles.profileRole}>{roleLabel}</span>
          </span>
          {auth.authenticated && <ChevronDown size={14} className={styles.profileChevron} aria-hidden="true" />}
        </>
      )}
    </span>
  );
  const resolveProfileTrigger = () => {
    if (auth.authenticated && ready) {
      return <GlassDropdownMenuTrigger key={sidebarCollapsed ? 'dock' : 'sidebar'} className={`${styles.avatarTrigger} orbit-no-drag`} aria-label={profileLabel}>
        {profileIdentity}
      </GlassDropdownMenuTrigger>;
    }
    return <button type="button" className={`${styles.avatarTrigger} orbit-no-drag`} aria-label={profileLabel}
      disabled={!ready} onClick={() => setLoginModalOpen(true)}>{profileIdentity}</button>;
  };
  const profileTrigger = resolveProfileTrigger();
  const nativeSidebarTooltips = ready && isDesktopRuntime() && (
    (activeTab === OrbitNavKey.Doc && docCanCoverTooltip) ||
    (activeTab === OrbitNavKey.Blogs && blogCanCoverTooltip) ||
    (activeTab === OrbitNavKey.Hub && hubRuntime.apps.some((app) =>
      app.mode === WorkspaceDisplayMode.Workspace && !app.overlayHidden))
  );
  const shortcut = isMac ? '⌘K' : 'Ctrl K';
  const commandButton = (
    <button
      type="button"
      className={`${styles.commandButton} orbit-no-drag`}
      aria-label="打开命令面板"
      aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
      aria-disabled={!ready || undefined}
      onClick={() => { if (ready) useOrbitStore.getState().setCommandPaletteOpen(true); }}
    >
      <Terminal size={16} aria-hidden="true" />
      {!sidebarCollapsed && <><span>快捷命令</span><kbd>{shortcut}</kbd></>}
    </button>
  );
  const handleSignOut = () => {
    setProfileMenuOpen(false);
    void signOut();
  };
  const modeLabel = sidebarCollapsed ? '展开侧栏' : '收起侧栏';
  const modeButton = (
    <button type="button" aria-label={modeLabel} className={`${styles.commandButton} orbit-no-drag`} onClick={toggleSidebarCollapsed}>
      {sidebarCollapsed ? <PanelLeftOpen size={16} /> : <><PanelLeftClose size={16} /><span>{modeLabel}</span></>}
    </button>
  );
  const navigation = navItems.map((item) => {
    const active = activeTab === item.id || (item.id === OrbitNavKey.PunchStudio && activeTab === OrbitNavKey.Blogs);
    const select = () => {
      if (item.id === OrbitNavKey.CaptainAdmin && active) setCaptainAdminSection(null);
      else setActiveTab(item.id);
    };
    const count = item.badgeCount || undefined;
    const resolveNavigation = () => {
      if (sidebarCollapsed) {
        const resolveAriaLabel = () => {
          if (count) {
            return `${item.label}，${count} ${item.id === OrbitNavKey.Inbox ? '条未读' : '个运行中'}`;
          }
          return item.label;
        };
        return <GlassDockItem data-tab={item.id} active={active}
          aria-current={active ? 'page' : undefined} label={item.label} icon={item.icon}
          aria-label={resolveAriaLabel()}
          badge={count && <Badge count={count} tone={item.id === OrbitNavKey.Inbox ? 'danger' : 'neutral'} size="sm" />}
          onClick={select} />;
      }
      return <GlassSidebarItem className={styles.sidebarItem} icon={item.icon} badge={count} active={active} onClick={select}>
        {item.label}
      </GlassSidebarItem>;
    };
    return (
      <Fragment key={item.id}>
        {item.startsGroup && (sidebarCollapsed ? <GlassDockSeparator /> : <hr className={styles.groupDivider} />)}
        {resolveNavigation()}
      </Fragment>
    );
  });
  const resolveFooter = () => {
    if (!updateInfo) return null;
    if (sidebarCollapsed) {
      return <button
        type="button"
        className={`${styles.updateRailBtn} orbit-no-drag`}
        title={
          updateInfo.stage === DesktopUpdateStage.Downloaded
            ? `v${updateInfo.latestVersion} 已就绪，点击重启更新`
            : `发现新版本 v${updateInfo.latestVersion}，点击查看更新`
        }
        onClick={() => {
          if (updateInfo.stage === DesktopUpdateStage.Downloaded) {
            void getOrbitClient().system.installUpdate();
          } else {
            setUpdateDialogOpen(true);
          }
        }}
      >
        <Download size={16} />
        <span className={styles.updateRailDot} />
      </button>;
    }
    const renderUpdateActions = () => {
      if (updateInfo.stage === DesktopUpdateStage.Downloaded) {
        return <>
          <Button
            variant="primary"
            size="sm"
            className={styles.updatePrimaryBtn}
            onClick={() => void getOrbitClient().system.installUpdate()}
          >
            {updateInfo.canAutoInstall ? '重启以更新' : '打开安装包'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setUpdateDialogOpen(true)}
          >
            改了啥
          </Button>
        </>;
      }
      if (updateInfo.stage === 'downloading') {
        return <span className={styles.updatePctText}>
          {(updateInfo.progressPercent ?? 0) >= 95 && updateInfo.canAutoInstall
            ? '正在准备更新包…'
            : `已下载 ${updateInfo.progressPercent ?? 0}%`}
        </span>;
      }
      return <>
        <Button
          variant="primary"
          size="sm"
          icon={<Download size={13} />}
          className={styles.updatePrimaryBtn}
          onClick={() => void getOrbitClient().system.downloadUpdate()}
        >
          下载
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setUpdateDialogOpen(true)}
        >
          改了啥
        </Button>
      </>;
    };
    const getUpdateBannerTitle = () => {
      if (updateInfo.stage === DesktopUpdateStage.Downloaded) {
        return `v${updateInfo.latestVersion} 已就绪`;
      }
      if (updateInfo.stage === 'downloading') {
        return `后台更新 v${updateInfo.latestVersion}`;
      }
      return `新版本 v${updateInfo.latestVersion}`;
    };
    return <div className={styles.updateCard}>
      <div className={styles.updateCardHead}>
        <span className={styles.updateCardTitle}>
          {getUpdateBannerTitle()}
        </span>
        {updateInfo.stage === DesktopUpdateStage.Available && (
          <button
            type="button"
            className={styles.updateDismissBtn}
            aria-label="稍后提醒"
            onClick={dismissUpdateBanner}
          >
            <X size={12} />
          </button>
        )}
      </div>

      {updateInfo.stage === DesktopUpdateStage.Downloading && (
        <div className={styles.updateProgressTrack}>
          <div
            className={styles.updateProgressFill}
            style={{ width: `${updateInfo.progressPercent ?? 0}%` }}
          />
        </div>
      )}

      <div className={styles.updateCardActions}>
        {renderUpdateActions()}
      </div>
    </div>;
  };
  const footer = (
    <>
      <MiniAppBackgroundTray sidebarCollapsed={sidebarCollapsed} nativeTooltip={nativeSidebarTooltips} />

      {updateInfo &&
        (updateInfo.stage === DesktopUpdateStage.Downloading ||
          updateInfo.stage === 'downloaded' ||
          (updateInfo.available && !updateBannerDismissed)) &&
        resolveFooter()}

      {sidebarCollapsed ? (
        <>
          <SidebarTooltip native={nativeSidebarTooltips} label={`快捷命令 · ${shortcut}`}>{commandButton}</SidebarTooltip>
          <SidebarTooltip native={nativeSidebarTooltips} label={modeLabel}>{modeButton}</SidebarTooltip>
        </>
      ) : <>{commandButton}{modeButton}</>}
    </>
  );
  return { activeBackdropPreset, backdropMotionEnabled, isBackdropFlowing, getEffectiveTheme, resolvedTheme, unreadCount, toggleSidebarCollapsed, activeSidebarDragCleanupRef, handleSidebarEdgePointerDown, navItems, isMac, displayName, roleLabel, profileLabel, profileIdentity, resolveProfileTrigger, profileTrigger, nativeSidebarTooltips, shortcut, commandButton, handleSignOut, modeLabel, modeButton, navigation, resolveFooter, footer };
}
