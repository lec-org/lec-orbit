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


export function useAppPart1() {
  const isFloatingBall = window.location.hash === '#floating-ball';
  const approveMatch = window.location.hash.match(/^#approve\/([^/?#]+)/);
  const approveChallengeId = approveMatch ? decodeURIComponent(approveMatch[1]!) : null;
  const miniAppWinMatch = window.location.hash.match(/^#miniapp-window\/([^/?#]+)/);
  const standaloneMiniAppId = miniAppWinMatch ? decodeURIComponent(miniAppWinMatch[1]!) : null;
  const isDesktopPet = window.location.hash === '#desktop-pet';
  const isAuxiliaryWindow = isDesktopPet || isFloatingBall || Boolean(approveChallengeId) || Boolean(standaloneMiniAppId);
  const ready = useOrbitStore((s) => s.ready);
  const activeTab = useOrbitStore((s) => s.activeTab);
  const config = useOrbitStore((s) => s.config);
  const auth = useOrbitStore((s) => s.auth);
  const canAccessAdmin = canAccessAdminWorkspace(auth);
  const authEpoch = useOrbitStore((s) => s.authEpoch);
  const attendance = useOrbitStore((s) => s.attendance);
  const weeklyStats = useOrbitStore((s) => s.weeklyStats);
  const notifications = useOrbitStore((s) => s.notifications);
  const orbitNotifications = useOrbitStore((s) => s.orbitNotifications);
  const orbitAnnouncements = useOrbitStore((s) => s.orbitAnnouncements);
  const loginModalOpen = useOrbitStore((s) => s.loginModalOpen);
  const updateInfo = useOrbitStore((s) => s.updateInfo);
  const updateBannerDismissed = useOrbitStore((s) => s.updateBannerDismissed);
  const hubRuntime = useOrbitStore((s) => s.hubRuntime);
  const docCanCoverTooltip = useOrbitStore(({ docState }) =>
    docState.active && docState.mounted && !docState.overlayHidden && !docState.capsulePreparing);
  const blogCanCoverTooltip = useOrbitStore(({ blogState }) =>
    blogState.active && blogState.mounted && !blogState.overlayHidden && !blogState.loadError);
  const bootstrap = useOrbitStore((s) => s.bootstrap);
  const setActiveTab = useOrbitStore((s) => s.setActiveTab);
  const setCaptainAdminSection = useOrbitStore((s) => s.setCaptainAdminSection);
  const setAuthState = useOrbitStore((s) => s.setAuthState);
  const retryAuthRestore = useOrbitStore((s) => s.retryAuthRestore);
  const signOut = useOrbitStore((s) => s.signOut);
  const setDocState = useOrbitStore((s) => s.setDocState);
  const setHubRuntime = useOrbitStore((s) => s.setHubRuntime);
  const setBlogState = useOrbitStore((s) => s.setBlogState);
  const setUpdateInfo = useOrbitStore((s) => s.setUpdateInfo);
  const dismissUpdateBanner = useOrbitStore((s) => s.dismissUpdateBanner);
  const setLoginModalOpen = useOrbitStore((s) => s.setLoginModalOpen);
  const toggleCheckInOut = useOrbitStore((s) => s.toggleCheckInOut);
  const applyOrbitWsEvent = useOrbitStore((s) => s.applyOrbitWsEvent);
  const syncStaleData = useOrbitStore((s) => s.syncStaleData);
  const sendAttendanceHeartbeat = useOrbitStore((s) => s.sendAttendanceHeartbeat);
  const isCheckedIn = useOrbitStore((s) => Boolean(s.attendance?.isCheckedIn));
  const updateConfig = useOrbitStore((s) => s.updateConfig);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [sidebarPrefs, setSidebarPrefs] = useState<SidebarPrefs>(readInitialSidebarPrefs);
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const sidebarPrefsRef = useRef(sidebarPrefs);
  sidebarPrefsRef.current = sidebarPrefs;
  const dockBaseSize = Math.max(28, Math.min(46, Math.round(config.dockBaseSize ?? 38)));
  const dockMagnification = Math.max(1, Math.min(1.75, config.dockMagnification ?? 1.35));
  const collapsedSidebarWidth = Math.max(76, dockBaseSize + 44);
  const sidebarCollapsed = sidebarPrefs.mode === 'dock';
  const sidebarWidth = sidebarCollapsed ? collapsedSidebarWidth : sidebarPrefs.expandedWidth;
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [whatsNewState, setWhatsNewState] = useState<{
    open: boolean;
    version: string;
    previousVersion?: string;
  } | null>(null);
  const notifiedVersionRef = useRef<string | null>(null);
  const whatsNewCheckedRef = useRef(false);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false,
  );
  useEffect(() => {
    if (isAuxiliaryWindow) return;
    const orbit = getOrbitClient();
    const offAuth = orbit.auth.onStateChanged(setAuthState);
    void bootstrap();
    const offDoc = orbit.doc.onStateChanged(setDocState);
    const offHubRuntime = orbit.hub.onRuntimeChanged((snapshot) => {
      const prevWorkspace = useOrbitStore
        .getState()
        .hubRuntime.apps.find((a) => a.mode === WorkspaceDisplayMode.Workspace);
      const nextWorkspace = snapshot.apps.find((a) => a.mode === WorkspaceDisplayMode.Workspace);
      setHubRuntime(snapshot);
      // 独立窗或右侧栏切为主区展开时，自动切到「工坊」标签呈现主区容器（后台加载中的任务不抢焦点）
      const isBackgroundLaunch = Boolean(
        nextWorkspace && useHubLaunchStore.getState().tasksByAppId.get(nextWorkspace.appId)?.backgrounded,
      );
      if (!prevWorkspace && nextWorkspace && !isBackgroundLaunch && useOrbitStore.getState().activeTab !== OrbitNavKey.Hub) {
        setActiveTab(OrbitNavKey.Hub);
      }
    });
    const offHubInstallProgress = orbit.hub.onInstallProgress(useHubLaunchStore.getState().setInstallProgress);
    const offHubToast = orbit.hub.onToastRequested((payload) => {
      notifyToast({
        tone: payload.tone ?? 'info',
        title: payload.appName,
        description: payload.message,
      });
    });
    const offBlog = orbit.blog.onStateChanged(setBlogState);
    const offScheduleImport = orbit.schedule.onImportStateChanged((importState) => {
      useScheduleStore.getState().setImportState(importState);
    });
    const offUpdate = orbit.system.onUpdateStateChanged((info) => {
      setUpdateInfo(info);
      // 后台静默下载就绪时发出一次温和提示（不突兀弹窗，左下角卡片同步常驻「重启以更新」）
      if (
        info.available &&
        info.latestVersion &&
        info.stage === DesktopUpdateStage.Downloaded &&
        notifiedVersionRef.current !== `ready:${info.latestVersion}`
      ) {
        notifiedVersionRef.current = `ready:${info.latestVersion}`;
        notifyToast({
          tone: 'success',
          title: `Orbit v${info.latestVersion} 已就绪`,
          description: '新版本已在后台静默下载完成，可随时在左下角点击重启更新。',
          action: {
            label: info.canAutoInstall ? '重启以更新' : '打开安装包',
            onClick: () => void orbit.system.installUpdate(),
          },
        });
        return;
      }
      // 仅当当前平台不支持后台自动静默下载（如只读 DMG / Linux）时，在发现新版时温和提示一次
      if (
        info.available &&
        info.latestVersion &&
        info.stage === DesktopUpdateStage.Available &&
        !info.canAutoInstall &&
        notifiedVersionRef.current !== `avail:${info.latestVersion}`
      ) {
        notifiedVersionRef.current = `avail:${info.latestVersion}`;
        const changeCount = info.changelog?.items.length ?? 0;
        const contribCount = info.changelog?.contributors.length ?? 0;
        const resolveSummaryHint = () => {
          if (changeCount > 0) {
            return `包含 ${changeCount} 项改动${contribCount > 0 ? `（${contribCount} 位成员参与）` : ''}，可在左下角查看详情并下载。`;
          }
          return '包含最新功能与内置 LecDoc 更新，可在左下角查看详情并下载。';
        };
        const summaryHint = resolveSummaryHint();
        notifyToast({
          tone: 'info',
          title: `发现 Orbit 新版本 v${info.latestVersion}`,
          description: summaryHint,
          action: {
            label: '查看更新',
            onClick: () => setUpdateDialogOpen(true),
          },
        });
      }
    });
    const offQuickPunch = orbit.system.onQuickPunchRequested((request) => {
      if (request) {
        void useOrbitStore.getState().submitFloatingPunch(request).then((result) => {
          orbit.system.reportQuickPunchResult({ requestId: request.requestId, ...result });
        });
        return;
      }
      void toggleCheckInOut()
        .then((res) => {
          notifyToast({
            tone: res.ok ? 'success' : 'error',
            title: res.ok ? '考勤操作完成' : '考勤操作失败',
            description: res.message,
            action:
              res.status === 401
                ? { label: '重新登录', onClick: () => setLoginModalOpen(true) }
                : undefined,
          });
        });
    });
    const offHealthReminder = orbit.system.onHealthReminderDue((event) => {
      notifyToast({
        tone: 'info',
        title: event.title,
        description: event.body,
        action: {
          label: event.kind === 'water' ? '已喝水' : '已起身',
          onClick: () => {
            void getOrbitClient().floating.completeHealthAction(event.kind);
          },
        },
      });
    });
    return () => {
      offAuth();
      offDoc();
      offHubRuntime();
      offHubInstallProgress();
      offHubToast();
      offBlog();
      offScheduleImport();
      offUpdate();
      offQuickPunch();
      offHealthReminder();
    };
  }, [
    isAuxiliaryWindow,
    bootstrap,
    setAuthState,
    setDocState,
    setHubRuntime,
    setActiveTab,
    setBlogState,
    setUpdateInfo,
    setLoginModalOpen,
    toggleCheckInOut,
  ]);
  useEffect(() => {
    if (isAuxiliaryWindow || !ready || whatsNewCheckedRef.current) return;
    const currentVersion = updateInfo?.currentVersion?.trim();
    if (!currentVersion) return;
    whatsNewCheckedRef.current = true;

    const lastSeen = config.lastSeenAppVersion?.trim();
    if (!lastSeen) {
      // 首次引入版本追踪基线：静默记录当前版本，避免老用户未升级却误弹
      void updateConfig({ lastSeenAppVersion: currentVersion });
      return;
    }
    if (compareOrbitSemver(currentVersion, lastSeen) > 0) {
      setWhatsNewState({
        open: true,
        version: currentVersion,
        previousVersion: lastSeen,
      });
    }
  }, [isAuxiliaryWindow, ready, updateInfo?.currentVersion, config.lastSeenAppVersion, updateConfig]);
  useEffect(() => {
    if (isAuxiliaryWindow || !auth.authenticated) return;
    return connectOrbitWebSocket(event => {
      if (authEpoch === useOrbitStore.getState().authEpoch) applyOrbitWsEvent(event);
    }, connected => {
      const state = useOrbitStore.getState();
      if (authEpoch === state.authEpoch) state.setOrbitWsConnected(connected);
    });
  }, [isAuxiliaryWindow, auth.authenticated, authEpoch, applyOrbitWsEvent]);
  useEffect(() => {
    if (isAuxiliaryWindow) return;
    const onOnline = () => {
      const { auth: currentAuth } = useOrbitStore.getState();
      if (currentAuth.restoreStatus === 'unavailable') {
        void retryAuthRestore();
      } else {
        syncStaleData(3_000);
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [isAuxiliaryWindow, retryAuthRestore, syncStaleData]);
  useEffect(() => {
    if (isAuxiliaryWindow || !auth.authenticated) return;
    let hiddenAt = document.visibilityState === 'hidden' ? Date.now() : undefined;
    const onWake = () => {
      if (document.visibilityState !== 'visible') {
        hiddenAt ??= Date.now();
        return;
      }
      const resumed = hiddenAt !== undefined && Date.now() - hiddenAt >= 15_000;
      hiddenAt = undefined;
      syncStaleData(15_000, resumed);
    };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        syncStaleData(55_000);
      }
    }, 60_000);
    return () => {
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
      window.clearInterval(timer);
    };
  }, [isAuxiliaryWindow, auth.authenticated, syncStaleData]);
  useEffect(() => {
    if (isAuxiliaryWindow || !auth.authenticated || !isCheckedIn) return;
    const HEARTBEAT_INTERVAL_MS = 3 * 60_000;
    const timer = window.setInterval(() => {
      void sendAttendanceHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [isAuxiliaryWindow, auth.authenticated, isCheckedIn, sendAttendanceHeartbeat]);
  useEffect(() => {
    if (isAuxiliaryWindow || !auth.authenticated || !config.remindersEnabled) return;
    const STORAGE_KEY = 'orbit:sent-reminders:v1';
    const readSentKeys = (): Set<string> => {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        const parsed = raw ? (JSON.parse(raw) as unknown) : [];
        return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []);
      } catch {
        return new Set();
      }
    };
    const saveSentKey = (key: string) => {
      try {
        const next = [...readSentKeys(), key].slice(-60);
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // 忽略本地存储异常
      }
    };

    const tick = () => {
      const state = useOrbitStore.getState();
      if (!state.auth.authenticated || !state.config.remindersEnabled) return;
      const att = state.attendance;
      const isCheckedIn = Boolean(att?.isCheckedIn);
      let elapsedSeconds = att?.currentSessionSeconds ?? 0;
      if (isCheckedIn && att?.checkedInAt) {
        const startedMs = Date.parse(att.checkedInAt);
        if (!Number.isNaN(startedMs)) {
          elapsedSeconds = Math.max(elapsedSeconds, Math.floor((Date.now() - startedMs) / 1000));
        }
      }
      const weekTargetSeconds =
        state.weeklyStats?.targetDurationSeconds ?? att?.weekTargetSeconds ?? DEFAULT_WEEK_TARGET_SECONDS;
      const weekTotalSeconds =
        (state.weeklyStats?.totalDurationSeconds ?? att?.weekDurationSeconds ?? 0) +
        (isCheckedIn ? elapsedSeconds : 0);

      const notice = evaluateFocusReminder({
        now: new Date(),
        authenticated: state.auth.authenticated,
        remindersEnabled: state.config.remindersEnabled,
        isCheckedIn,
        sessionKey: att?.activeSessionId || att?.checkedInAt || 'active',
        elapsedSeconds,
        weekTotalSeconds,
        weekTargetSeconds,
        weekKey: state.weeklyStats?.week || getCurrentIsoWeek(),
        sentKeys: readSentKeys(),
      });
      if (!notice) return;
      saveSentKey(notice.key);
      void getOrbitClient().system.notify(notice.title, notice.body);
      notifyToast({
        tone: notice.tone,
        title: notice.title,
        description: notice.body,
        action: { label: '查看今日专注', onClick: () => setActiveTab(OrbitNavKey.PunchToday) },
      });
    };

    const initialTimer = window.setTimeout(tick, 10_000);
    const interval = window.setInterval(tick, 60_000);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [isAuxiliaryWindow, auth.authenticated, config.remindersEnabled, setActiveTab]);
  useEffect(() => {
    if (isAuxiliaryWindow) return;
    const CLASS_REMINDER_KEY = 'orbit:sent-class-reminders:v1';
    const readSent = (): Set<string> => {
      try {
        const raw = window.localStorage.getItem(CLASS_REMINDER_KEY);
        const parsed = raw ? (JSON.parse(raw) as unknown) : [];
        return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []);
      } catch {
        return new Set();
      }
    };
    const saveSent = (key: string) => {
      try {
        const next = [...readSent(), key].slice(-120);
        window.localStorage.setItem(CLASS_REMINDER_KEY, JSON.stringify(next));
      } catch {
        // 忽略本地存储异常
      }
    };

    const tickClassReminder = async () => {
      const schedule = useScheduleStore.getState();
      if (!schedule.activeDetail && !schedule.loaded && !schedule.loading && !schedule.loadError) {
        await schedule.loadAll();
      }
      const detail = useScheduleStore.getState().activeDetail;
      const calendar = useCalendarStore.getState();
      if (!calendar.loaded && !calendar.loading && !calendar.loadError) {
        await calendar.loadSnapshot();
      }
      const nowDate = new Date();
      const sent = readSent();

      // 将已开启订阅日历中的法定放假日（badge === 'off'）自动并入课表休假日以跳过提醒
      const calSnap = useCalendarStore.getState();
      const visibleSubIds = new Set(
        calSnap.subscriptions.filter((s) => s.visible).map((s) => s.id),
      );
      const subOffDates = calSnap.subscriptionItems
        .filter((item) => item.badge === 'off' && visibleSubIds.has(item.subscriptionId))
        .map((item) => item.startDate);
      const effectiveDetail =
        detail && subOffDates.length > 0
          ? {
              ...detail,
              schedule: {
                ...detail.schedule,
                holidays: Array.from(new Set([...detail.schedule.holidays, ...subOffDates])),
              },
            }
          : detail;

      const classNotice = evaluateClassReminder({
        now: nowDate,
        detail: effectiveDetail,
        sentKeys: sent,
      });
      if (classNotice) {
        saveSent(classNotice.key);
        void getOrbitClient().system.notify(classNotice.title, classNotice.body);
        notifyToast({
          tone: 'info',
          title: classNotice.title,
          description: classNotice.body,
          action: { label: '查看日程课表', onClick: () => setActiveTab(OrbitNavKey.Schedule) },
        });
      }

      const calState = useCalendarStore.getState();
      const orbitState = useOrbitStore.getState();
      const mySubject = orbitState.auth.profile?.subject ?? null;
      const myEnrollYear =
        mySubject
          ? (orbitState.studioMembers.find((m) => m.id === mySubject)?.enrollYear ?? null)
          : null;
      // 仅对当前用户受邀且未谢绝的工作室日程发出提醒，避免无关或已谢绝活动打扰
      const relevantStudioEvents = calState.studioEvents.filter((ev) => {
        if (mySubject && ev.attendeeResponses?.[mySubject] === AttendeeReply.Declined) {
          return false;
        }
        const uIds = ev.attendeeUserIds ?? [];
        const grds = ev.attendeeGrades ?? [];
        if (uIds.length === 0 && grds.length === 0) return true;
        if (mySubject && ev.creatorId === mySubject) return true;
        if (mySubject && uIds.includes(mySubject)) return true;
        if (myEnrollYear != null && grds.includes(myEnrollYear)) return true;
        return false;
      });
      const calNotices = evaluateCalendarReminders({
        now: nowDate,
        events: [...calState.events, ...relevantStudioEvents],
        tasks: calState.tasks,
        sentKeys: readSent(),
      });
      for (const calNotice of calNotices) {
        saveSent(calNotice.key);
        void getOrbitClient().system.notify(calNotice.title, calNotice.body);
        notifyToast({
          tone: 'info',
          title: calNotice.title,
          description: calNotice.body,
          action: { label: '查看日程课表', onClick: () => setActiveTab(OrbitNavKey.Schedule) },
        });
      }
    };

    // 切换账号或登录态变化时刷新当前 scope 的课表与日程
    void Promise.all([
      useScheduleStore.getState().loadAll(),
      useCalendarStore.getState().loadSnapshot(),
    ]);

    const first = window.setTimeout(() => void tickClassReminder(), 8_000);
    const timer = window.setInterval(() => void tickClassReminder(), 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [isAuxiliaryWindow, auth.profile?.subject, setActiveTab]);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const onChange = () => setSystemDark(mq.matches);
    // 对齐首次渲染与订阅之间的系统主题切换。
    onChange();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  return { isFloatingBall, approveMatch, approveChallengeId, miniAppWinMatch, standaloneMiniAppId, isDesktopPet, isAuxiliaryWindow, ready, activeTab, config, auth, canAccessAdmin, authEpoch, attendance, weeklyStats, notifications, orbitNotifications, orbitAnnouncements, loginModalOpen, updateInfo, updateBannerDismissed, hubRuntime, docCanCoverTooltip, blogCanCoverTooltip, bootstrap, setActiveTab, setCaptainAdminSection, setAuthState, retryAuthRestore, signOut, setDocState, setHubRuntime, setBlogState, setUpdateInfo, dismissUpdateBanner, setLoginModalOpen, toggleCheckInOut, applyOrbitWsEvent, syncStaleData, sendAttendanceHeartbeat, isCheckedIn, updateConfig, profileMenuOpen, setProfileMenuOpen, sidebarPrefs, setSidebarPrefs, sidebarResizing, setSidebarResizing, shellRef, sidebarPrefsRef, dockBaseSize, dockMagnification, collapsedSidebarWidth, sidebarCollapsed, sidebarWidth, updateDialogOpen, setUpdateDialogOpen, whatsNewState, setWhatsNewState, notifiedVersionRef, whatsNewCheckedRef, systemDark, setSystemDark };
}
