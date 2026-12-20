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
import { getUpdateVersion, UpdateChangelogDialog } from '@/components/UpdateChangelogDialog';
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

export function App(): JSX.Element {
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
      const version = getUpdateVersion(info);
      // 后台下载就绪时只提示一次，安装操作保留在侧栏。
      if (
        info.available &&
        info.latestVersion &&
        info.stage === DesktopUpdateStage.Downloaded &&
        notifiedVersionRef.current !== `ready:${info.latestVersion}`
      ) {
        notifiedVersionRef.current = `ready:${info.latestVersion}`;
        notifyToast({
          tone: 'success',
          title: version ? `Orbit v${version} 已就绪` : 'Orbit 新版本已就绪',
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
        notifyToast({
          tone: 'info',
          title: version ? `发现 Orbit 新版本 v${version}` : '发现 Orbit 新版本',
          description: changeCount > 0
            ? `${changeCount} 项改动${contribCount > 0 ? ` · ${contribCount} 位成员参与` : ''}`
            : undefined,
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


  // 升级后首次启动自动弹出「本次更新了什么 / 都是谁修的」弹窗，关闭后记录 lastSeenAppVersion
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

  // 应用主动静默同步：切回窗口及前台定时自动拉取，无需用户手动点刷新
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

  // 打卡中后台心跳：每 3 分钟自动上报 /attendance/keepalive（含周边 Wi-Fi 指纹），
  // 即使窗口最小化到托盘也持续校对在线状态、防 5 小时超时不同步并检测是否离开工作室环境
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

  // 专注提醒真实定时引擎：4h15m / 4h45m 防超 5 小时上限签退、周末考核冲刺提醒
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

  // 课前提醒心跳：独立于打卡状态运行，只要当前激活课表开启了上课提醒即按分钟评估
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

  /**
   * 60/120fps 零卡顿自由拖动侧边栏宽度：
   * - 拖动期间直接通过 rAF 更新壳层 CSS 变量 `--orbit-sidebar-width`，不触发顶层 <App /> 逐帧 React 重渲染；
   * - 仅在跨越滞回折叠阈值（<122px 折叠 / >138px 展开）及松手时提交一次 React 状态与持久化。
   */
  const activeSidebarDragCleanupRef = useRef<(() => void) | null>(null);

  // 同步当前侧栏宽度到 :root，并广播自定义事件通知右侧伴随栏立即联动夹紧（保证 960px 窄窗主区 >= 360px）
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

  // 等权限恢复后再判断深链，避免重载时误跳回首页。
  useEffect(() => {
    if (!ready) return;
    if (activeTab === OrbitNavKey.CaptainAdmin && !auth.permissionsPending && !canAccessAdmin) {
      setCaptainAdminSection(null);
      setActiveTab(OrbitNavKey.PunchToday);
    }
  }, [ready, activeTab, auth.permissionsPending, canAccessAdmin, setActiveTab, setCaptainAdminSection]);

  const isMac = getOrbitClient().platform === 'darwin';

  useEffect(() => {
    if (isAuxiliaryWindow || !ready) return;
    return getOrbitClient().hub.onManageOverlay?.(section => setActiveTab(OrbitNavKey.Settings, section));
  }, [isAuxiliaryWindow, ready, setActiveTab]);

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
  // 只有主区原生视图会盖住伸出左侧栏的提示。工坊目录、博客最新动态等仍使用 HTML 提示。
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
  const latestVersion = getUpdateVersion(updateInfo);
  const resolveFooter = () => {
    if (!updateInfo) return null;
    const readyLabel = latestVersion ? `v${latestVersion} 已就绪` : '新版本已就绪';
    if (sidebarCollapsed) {
      return <button
        type="button"
        className={`${styles.updateRailBtn} orbit-no-drag`}
        title={
          updateInfo.stage === DesktopUpdateStage.Downloaded
            ? `${readyLabel}，${updateInfo.canAutoInstall ? '重启以更新' : '打开安装包'}`
            : latestVersion ? `查看 v${latestVersion} 更新详情` : '查看更新详情'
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
            aria-label="查看更新详情"
            onClick={() => setUpdateDialogOpen(true)}
          >
            详情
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
          aria-label="查看更新详情"
          onClick={() => setUpdateDialogOpen(true)}
        >
          详情
        </Button>
      </>;
    };
    const getUpdateBannerTitle = () => {
      if (updateInfo.stage === DesktopUpdateStage.Downloaded) {
        return readyLabel;
      }
      if (updateInfo.stage === 'downloading') {
        return latestVersion ? `正在下载 v${latestVersion}` : '正在下载新版本';
      }
      return latestVersion ? `新版本 v${latestVersion}` : '新版本';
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
              aria-label="拖动调整侧栏宽度，双击展开或收起侧栏"
              title="拖动调整宽度，向左拖可收起侧栏。双击展开或收起。"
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
                <div className={styles.loadingState}>正在加载工作台…</div>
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
            version={latestVersion}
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
