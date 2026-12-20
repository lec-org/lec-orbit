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

import { DocWorkspacePage } from '@/pages/doc-workspace';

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



// 管理中心页包含 TipTap 富文本邮件编辑器，按需懒加载避免拖累其他用户的首屏渲染与包体
export const CaptainAdminPage = lazy(() =>
  import('@/pages/captain-admin').then((m) => ({ default: m.CaptainAdminPage })),
);

export const DesktopPetPage = lazy(() => import('@/pages/desktop-pet').then(m => ({ default: m.DesktopPetPage })));

export const FloatingBallPage = lazy(() => import('@/pages/floating-ball').then(m => ({ default: m.FloatingBallPage })));

export interface NavItem {
  id: OrbitNavTab;
  label: string;
  /** 该入口之前开启新的导航分组。 */
  startsGroup?: boolean;
  icon: ReactNode;
  badgeCount?: number;
}

export const SIDEBAR_PREFS_STORAGE_KEY = 'orbit:sidebar-prefs:v1';

/** 压缩窄栏宽度：82px 完整包住 macOS 顶部三色红绿灯并留出呼吸边距 */
export const SIDEBAR_COLLAPSED_WIDTH = 82;

export const SIDEBAR_DEFAULT_WIDTH = 214;

export const SIDEBAR_MIN_EXPANDED_WIDTH = 180;

export const SIDEBAR_MAX_EXPANDED_WIDTH = 260;

/** 滞回阈值：向左拖过 122px 吸附折叠，向右拖过 138px 展开，避免在临界线反复抖动 */
export const SIDEBAR_COLLAPSE_ENTER_X = 122;

export const SIDEBAR_COLLAPSE_EXIT_X = 138;

export interface SidebarPrefs {
  mode: 'dock' | 'sidebar';
  expandedWidth: number;
}

export function clampSidebarExpandedWidth(width: number): number {
  return Math.max(
    SIDEBAR_MIN_EXPANDED_WIDTH,
    Math.min(SIDEBAR_MAX_EXPANDED_WIDTH, Math.round(width)),
  );
}

export function readInitialSidebarPrefs(): SidebarPrefs {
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

export function saveSidebarPrefs(prefs: SidebarPrefs): void {
  try {
    window.localStorage.setItem(SIDEBAR_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 忽略本地存储异常
  }
}

/** 仅在矮窗被更新或后台任务占用空间时缩小图标，同时把用户偏好的基础尺寸与放大倍率交给 Dock 算法。 */
export function OrbitDock({ children, count, nativeTooltip, live, preferredSize, magnification }: {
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
