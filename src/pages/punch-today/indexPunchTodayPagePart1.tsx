import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { useOrbitOverlay } from '@/components/ui';
/**
 * LecPunch 今日专注主屏（自由小组件单屏看板）：
 * - 画布严格锁死在视口内，根据软件窗口大小通过 ResizeObserver 动态计算网格规格（cols × rows）
 * - 支持编辑态拖拽换位、右下角跨格缩放、快捷尺寸切换、小组件库自由增删与官方排版预设
 * - 核心必选组件（专注打卡、本周值日生）支持调位置和大小但不可删除
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Avatar } from '@lec-space/ui/avatar';
import { Button, IconButton } from '@lec-space/ui/plain-button';
import { GlassToolbar } from '@lec-space/ui/toolbar';
import { Card } from '@lec-space/ui/plain-card';
import { Tag } from '@lec-space/ui/tag';
import { PopoverContent } from '@lec-space/ui/plain-popover';
import { OrbitPopover } from '@/components/ui/OrbitOverlayLayer';
import { useUndo } from '@lec-space/ui/undo';
import { RefreshCw, ShieldCheck } from '@lec-space/icons';
import {
  Award,
  Check,
  GripVertical,
  IdCard,
  LayoutGrid,
  Lock,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Wifi,
  X,
} from 'lucide-react';
import {
  formatReadableDuration,
  punchClockSummary,
  getCurrentIsoWeek,
  type TeamActiveMember,
} from '@shared/punch';
import {
  HOME_GRID_GAP,
  HOME_GRID_MAX_ROWS,
  HOME_WIDGET_CATALOG,
  addHomeWidget,
  buildHomeLayoutStorageKey,
  computeGridMetrics,
  createDefaultHomeLayoutDocument,
  moveHomeWidget,
  removeHomeWidget,
  resizeHomeWidget,
  resolveViewportLayout,
  sanitizeHomeLayout,
  sanitizeHomeLayoutDocument,
  type HomeGridMetrics,
  type HomeLayoutDocument,
  type HomeLayoutPreset,
  type HomeWidgetId,
  type HomeWidgetPlacement,
} from '@shared/homeWidgets';
import { dutyWeek, type DutySchedule } from '@shared/duty';
import { MemberProfileDialog, type MemberProfileSeed } from '@/components/MemberProfileDialog';
import { TitleBadgeList } from '@/components/TitleBadge';
import { getOrbitClient } from '@/services/orbitClient';
import { orbitServerApi } from '@/services/orbitServerApi';
import { dutyRefreshFailure } from '@/services/dutySync';
import { notifyToast } from '@/services/orbitToast';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { useScheduleStore } from '@/stores/useScheduleStore';
import { useCalendarStore } from '@/stores/useCalendarStore';
import { HomeWidgetContent, type HomeWidgetRenderContext } from './HomeWidgetCards';
import { HomeWidgetDrawer } from './HomeWidgetDrawer';
import styles from './PunchToday.module.css';

interface DragInteraction {
  mode: 'move' | 'resize';
  id: HomeWidgetId;
  pointerId: number;
  captureEl: HTMLElement | null;
  startClientX: number;
  startClientY: number;
  startScrollTop: number;
  cellWidth: number;
  cellHeight: number;
  deltaX: number;
  deltaY: number;
  origin: HomeWidgetPlacement;
  preview: HomeWidgetPlacement;
  valid: boolean;
  /** 操作期间使用的有效行数，防止拖拽中途改变网格行高 */
  rows: number;
  baseItems: HomeWidgetPlacement[];
}

/** 跟随 Orbit 外观配置与系统深浅色解析当前生效主题，避免特效背景硬编码浅底。 */
function useResolvedTheme(preference: 'system' | 'light' | 'dark'): 'light' | 'dark' {
  const [systemDark, setSystemDark] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches,
  );

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  if (preference === 'system') {
    if (systemDark) {
      return 'dark';
    }
    return 'light';
  }
  return preference;
}

function readStoredLayout(storageKey: string): HomeLayoutDocument {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return createDefaultHomeLayoutDocument();
    const parsed = JSON.parse(raw) as unknown;
    return sanitizeHomeLayoutDocument(parsed);
  } catch {
    return createDefaultHomeLayoutDocument();
  }
}

function saveStoredLayout(storageKey: string, doc: HomeLayoutDocument): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(doc));
  } catch {
    // 忽略受限环境下的本地存储异常
  }
}


export function usePunchTodayPagePart1() {
  const auth = useOrbitStore((s) => s.auth);
  const config = useOrbitStore((s) => s.config);
  const attendance = useOrbitStore((s) => s.attendance);
  const networkStatus = useOrbitStore((s) => s.networkStatus);
  const teamActive = useOrbitStore((s) => s.teamActive);
  const frenzyActive = useOrbitStore((s) => s.feverActive);
  const weeklyStats = useOrbitStore((s) => s.weeklyStats);
  const cardGame = useOrbitStore((s) => s.cardGame);
  const points = useOrbitStore((s) => s.points);
  const teamRanking = useOrbitStore((s) => s.teamRanking);
  const myTitles = useOrbitStore((s) => s.myTitles);
  const toggleCheckInOut = useOrbitStore((s) => s.toggleCheckInOut);
  const refreshNetworkStatus = useOrbitStore((s) => s.refreshNetworkStatus);
  const openTitleCabinet = useOrbitStore((s) => s.openTitleCabinet);
  const updateConfig = useOrbitStore((s) => s.updateConfig);
  const setLoginModalOpen = useOrbitStore((s) => s.setLoginModalOpen);
  const setActiveTab = useOrbitStore((s) => s.setActiveTab);
  const scheduleLoaded = useScheduleStore((s) => s.loaded);
  const scheduleLoading = useScheduleStore((s) => s.loading);
  const scheduleLoadError = useScheduleStore((s) => s.loadError);
  const scheduleDetail = useScheduleStore((s) => s.activeDetail);
  const loadScheduleAll = useScheduleStore((s) => s.loadAll);
  const calendarLoaded = useCalendarStore((s) => s.loaded);
  const calendarLoading = useCalendarStore((s) => s.loading);
  const calendarLoadError = useCalendarStore((s) => s.loadError);
  const calendarEvents = useCalendarStore((s) => s.events);
  const studioEvents = useCalendarStore((s) => s.studioEvents);
  const calendarTasks = useCalendarStore((s) => s.tasks);
  const loadCalendarSnapshot = useCalendarStore((s) => s.loadSnapshot);
  const toggleCalendarTask = useCalendarStore((s) => s.toggleTask);
  const resolvedTheme = useResolvedTheme(config.theme);
  const storageKey = useMemo(
    () => buildHomeLayoutStorageKey(auth.authenticated ? auth.profile?.subject : null),
    [auth.authenticated, auth.profile?.subject],
  );
  const [storedLayout, setStoredLayout] = useState<HomeLayoutDocument>(() =>
    readStoredLayout(storageKey),
  );
  const [editMode, setEditMode] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const editSnapshotRef = useRef<HomeLayoutDocument | null>(null);
  const undoRevision = useRef(0);
  const { reset: resetUndo, set: recordUndo, undo } = useUndo(storedLayout, {
    limit: 1,
    onUndo(restored) {
      setStoredLayout(restored);
      saveStoredLayout(storageKey, restored);
    },
  });
  useEffect(() => {
    editSnapshotRef.current = null;
    setStoredLayout(readStoredLayout(storageKey));
    setEditMode(false);
    setDrawerOpen(false);
    dragStateRef.current = null;
    setDragState(null);
    setMemberOpen(false);
    setSelectedMember(null);
    setProfileSeed(null);
    setMemberAnchor(null);
    return () => {
      undoRevision.current++;
      if (editSnapshotRef.current) saveStoredLayout(storageKey, editSnapshotRef.current);
    };
  }, [storageKey]);
  const handleCloseDrawer = useCallback(() => {
    setDrawerOpen(false);
  }, []);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const [gridMetrics, setGridMetrics] = useState<HomeGridMetrics>(() =>
    computeGridMetrics(980, 600, HOME_GRID_GAP),
  );
  const commitLayout = useCallback(
    (next: HomeWidgetPlacement[], baseCols = gridMetrics.cols, baseRows = gridMetrics.rows, undoLabel?: string) => {
      const sanitized = sanitizeHomeLayout(next);
      const doc: HomeLayoutDocument = {
        version: 2,
        baseCols,
        baseRows,
        items: sanitized,
      };
      const revision = ++undoRevision.current;
      if (undoLabel) {
        resetUndo(storedLayout);
        recordUndo(doc, undoLabel);
        notifyToast({ title: undoLabel, deduplicate: false, action: { label: '撤销', onClick: () => {
          if (revision === undoRevision.current) { undoRevision.current++; undo(); }
        } } });
      }
      setStoredLayout(doc);
      // 编辑态下暂不写盘，等待用户点击「完成布局」确认后再持久化，防止误点重置或拖乱后无法撤销
      if (!editModeRef.current) {
        saveStoredLayout(storageKey, doc);
      }
    },
    [storageKey, gridMetrics.cols, gridMetrics.rows, storedLayout, resetUndo, recordUndo, undo],
  );
  const handleEnterEditMode = () => {
    undoRevision.current++;
    editSnapshotRef.current = {
      ...storedLayout,
      items: storedLayout.items.map((item) => ({ ...item })),
    };
    setMemberOpen(false);
    setEditMode(true);
  };
  const handleCancelEditMode = () => {
    const snapshot = editSnapshotRef.current;
    editSnapshotRef.current = null;
    undoRevision.current++;
    if (snapshot) {
      saveStoredLayout(storageKey, snapshot);
      const changed = JSON.stringify(snapshot) !== JSON.stringify(storedLayout);
      setStoredLayout(snapshot);
      if (changed) {
        notifyToast({
          tone: 'info',
          title: '已取消本次布局修改',
          description: '看板已恢复为编辑前的排版。',
        });
      }
    }
    dragStateRef.current = null;
    setDragState(null);
    setDrawerOpen(false);
    setEditMode(false);
  };
  const handleFinishEditMode = () => {
    const snapshot = editSnapshotRef.current;
    if (!snapshot || JSON.stringify(snapshot) !== JSON.stringify(storedLayout)) {
      saveStoredLayout(storageKey, storedLayout);
    }
    editSnapshotRef.current = null;
    dragStateRef.current = null;
    setDragState(null);
    setDrawerOpen(false);
    setEditMode(false);
  };
  const schedulePreloadKeyRef = useRef<string | null>(null);
  const calendarPreloadKeyRef = useRef<string | null>(null);
  const calendarPreloadKey = `${storageKey}:${auth.authenticated && auth.isStudioMember ? 'studio' : 'local'}`;
  useEffect(() => {
    if (scheduleLoaded) {
      schedulePreloadKeyRef.current = storageKey;
      return;
    }
    if (scheduleLoading || scheduleLoadError || schedulePreloadKeyRef.current === storageKey) {
      return;
    }
    schedulePreloadKeyRef.current = storageKey;
    void loadScheduleAll();
  }, [storageKey, scheduleLoaded, scheduleLoading, scheduleLoadError, loadScheduleAll]);
  useEffect(() => {
    if (calendarLoaded) {
      calendarPreloadKeyRef.current = calendarPreloadKey;
      return;
    }
    if (
      calendarLoading ||
      calendarLoadError ||
      calendarPreloadKeyRef.current === calendarPreloadKey
    ) {
      return;
    }
    calendarPreloadKeyRef.current = calendarPreloadKey;
    void loadCalendarSnapshot({
      syncStudio: auth.authenticated && auth.isStudioMember,
      subject: auth.profile?.subject ?? null,
    });
  }, [
    calendarPreloadKey,
    calendarLoaded,
    calendarLoading,
    calendarLoadError,
    loadCalendarSnapshot,
    auth.authenticated,
    auth.isStudioMember,
    auth.profile?.subject,
  ]);
  const handleRetrySchedule = useCallback(() => {
    schedulePreloadKeyRef.current = storageKey;
    void loadScheduleAll();
  }, [storageKey, loadScheduleAll]);
  const handleRetryCalendar = useCallback(() => {
    calendarPreloadKeyRef.current = calendarPreloadKey;
    void loadCalendarSnapshot({
      syncStudio: auth.authenticated && auth.isStudioMember,
      subject: auth.profile?.subject ?? null,
    });
  }, [
    calendarPreloadKey,
    loadCalendarSnapshot,
    auth.authenticated,
    auth.isStudioMember,
    auth.profile?.subject,
  ]);
  const editModeRef = useRef(editMode);
  editModeRef.current = editMode;
  useEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    let rafId: number | null = null;
    const measure = () => {
      rafId = null;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const next = computeGridMetrics(rect.width, rect.height, HOME_GRID_GAP);
      setGridMetrics((prev) => {
        const gridShapeSame =
          prev.cols === next.cols &&
          prev.rows === next.rows &&
          Math.abs(prev.cellHeight - next.cellHeight) < 2;
        if (!gridShapeSame) return next;
        // 非编辑态下 CSS Grid 自动用 1fr 分配列宽，避免拖动侧栏时逐像素触发整页 React 重渲染
        if (!editModeRef.current) return prev;
        return Math.abs(prev.cellWidth - next.cellWidth) < 2 ? prev : next;
      });
    };
    const scheduleMeasure = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(measure);
      }
    };
    measure();
    const ro = new ResizeObserver(scheduleMeasure);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, []);
  const resolvedLayout = useMemo(
    () => resolveViewportLayout(storedLayout, gridMetrics.cols, gridMetrics.rows),
    [storedLayout, gridMetrics.cols, gridMetrics.rows],
  );
  const [dragState, setDragState] = useState<DragInteraction | null>(null);
  const dragStateRef = useRef<DragInteraction | null>(null);
  dragStateRef.current = dragState;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [{ schedule, message: dutyMessage }, setDuty] = useState<{
    schedule: DutySchedule | null;
    message: string;
  }>({ schedule: null, message: '' });
  useEffect(() => {
    setDuty({ schedule: null, message: '' });
    if (!auth.authenticated || !auth.isStudioMember) return;
    let active = true;
    const load = () =>
      orbitServerApi
        .getDutySchedule()
        .then((next) => {
          if (active) setDuty({ schedule: next, message: '' });
        })
        .catch((error) => {
          if (active) setDuty((prev) => dutyRefreshFailure(prev.schedule, error));
        });
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [auth.authenticated, auth.isStudioMember, auth.profile?.subject]);
  const duty = dutyWeek(nowMs, schedule);
  const [busy, setBusy] = useState(false);
  const punchPending = useRef(false);
  const [recheckingEnv, setRecheckingEnv] = useState(false);
  const [selectedMember, setSelectedMember] = useState<TeamActiveMember | null>(null);
  const [profileSeed, setProfileSeed] = useState<MemberProfileSeed | null>(null);
  const [memberOpen, setMemberOpen] = useState(false);
  const [memberAnchor, setMemberAnchor] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const intervalMs = attendance?.isCheckedIn ? 1000 : 30_000;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [attendance?.isCheckedIn]);
  const clockMs = attendance?.isCheckedIn ? nowMs : 0;
  const summary = useMemo(() => punchClockSummary(attendance, weeklyStats, clockMs), [attendance, weeklyStats, clockMs]);
  const { elapsedSeconds: liveSessionSeconds, todaySeconds: todayTotalSeconds, weekTargetSeconds } = summary;
  const weekTotalSeconds = summary.weekSeconds ?? null;
  const weekPercent = Math.min(
    100,
    Math.floor(((weekTotalSeconds ?? 0) / Math.max(1, weekTargetSeconds)) * 100),
  );
  const subject = auth.profile?.subject ?? null;
  useEffect(() => {
    if (!auth.authenticated) return;
    void getOrbitClient().system.updateTrayPunch(summary, subject);
  }, [summary, auth.authenticated, subject]);
  const handleRecheckEnvironment = async () => {
    if (!auth.authenticated || recheckingEnv) return;
    setRecheckingEnv(true);
    try {
      const next = await refreshNetworkStatus(true);
      if (!next) return;
      if (next.isAllowlisted) {
        notifyToast({
          tone: 'success',
          title: '打卡白名单已生效',
          description: '签到、签退无需通过 IP 和 Wi-Fi 检查，打卡时长照常记录。',
        });
      } else if (next.wifiFingerprintEnabled) {
        notifyToast({
          tone: next.allowed ? 'success' : 'info',
          title: next.allowed ? '已识别工作室环境' : '未识别到工作室环境',
          description: next.allowed
            ? `命中 ${next.matchedCount ?? 0} 个工作室信号点，可正常签到 / 签退。`
            : next.scanError || next.reason || '请确认身处工作室并开启本机 Wi-Fi 后重试。',
        });
      } else {
        notifyToast({
          tone: next.allowed ? 'success' : 'info',
          title: next.allowed ? '当前网络允许签到' : '当前网络禁止签到',
          description: next.clientIp ? `出口 IP：${next.clientIp}` : next.reason,
        });
      }
    } finally {
      setRecheckingEnv(false);
    }
  };
  const handleTogglePunch = useCallback(async () => {
    if (!auth.authenticated) {
      setLoginModalOpen(true);
      return;
    }
    // 同一帧内的重复激活也只提交一次签到或签退。
    if (punchPending.current) return;
    punchPending.current = true;
    setBusy(true);
    try {
      const res = await toggleCheckInOut();
      const resolveTitle = () => {
        if (res.ok) {
          if (attendance?.isCheckedIn) {
            return '已结束本次专注';
          }
          return '签到成功';
        }
        return '考勤操作失败';
      };
      notifyToast({
        tone: res.ok ? 'success' : 'error',
        title: resolveTitle(),
        description: res.message,
        action:
          res.status === 401
            ? { label: '重新登录', onClick: () => setLoginModalOpen(true) }
            : undefined,
      });
    } finally {
      punchPending.current = false;
      setBusy(false);
    }
  }, [auth.authenticated, attendance?.isCheckedIn, setLoginModalOpen, toggleCheckInOut]);
  const openMemberDetail = useCallback(
    (member: TeamActiveMember, e: ReactMouseEvent<HTMLElement>) => {
      if (editMode) return;
      if (memberOpen && selectedMember?.userId === member.userId) {
        setMemberOpen(false);
        return;
      }
      setSelectedMember(member);
      setMemberOpen(true);
      setMemberAnchor(e.currentTarget);
    },
    [editMode, memberOpen, selectedMember?.userId],
  );
  useEffect(() => {
    if (!memberOpen) return;
    const onDismiss = () => {
      setMemberOpen(false);
    };
    // 捕获阶段监听任意容器滚动（包括自由看板内部滚动），及时关闭浮层防止脱锚错位
    window.addEventListener('scroll', onDismiss, true);
    return () => {
      window.removeEventListener('scroll', onDismiss, true);
    };
  }, [memberOpen]);
  const isDragging = dragState !== null;
  useOrbitOverlay(isDragging);
  const gridMetricsRef = useRef(gridMetrics);
  gridMetricsRef.current = gridMetrics;
  const commitLayoutRef = useRef(commitLayout);
  commitLayoutRef.current = commitLayout;
  return { auth, config, attendance, networkStatus, teamActive, frenzyActive, weeklyStats, cardGame, points, teamRanking, myTitles, toggleCheckInOut, refreshNetworkStatus, openTitleCabinet, updateConfig, setLoginModalOpen, setActiveTab, scheduleLoaded, scheduleLoading, scheduleLoadError, scheduleDetail, loadScheduleAll, calendarLoaded, calendarLoading, calendarLoadError, calendarEvents, studioEvents, calendarTasks, loadCalendarSnapshot, toggleCalendarTask, resolvedTheme, storageKey, storedLayout, setStoredLayout, editMode, setEditMode, drawerOpen, setDrawerOpen, editSnapshotRef, undoRevision, resetUndo, recordUndo, undo, handleCloseDrawer, boardRef, gridMetrics, setGridMetrics, commitLayout, handleEnterEditMode, handleCancelEditMode, handleFinishEditMode, schedulePreloadKeyRef, calendarPreloadKeyRef, calendarPreloadKey, handleRetrySchedule, handleRetryCalendar, editModeRef, resolvedLayout, dragState, setDragState, dragStateRef, nowMs, setNowMs, schedule, dutyMessage, setDuty, duty, busy, setBusy, punchPending, recheckingEnv, setRecheckingEnv, selectedMember, setSelectedMember, profileSeed, setProfileSeed, memberOpen, setMemberOpen, memberAnchor, setMemberAnchor, clockMs, summary, liveSessionSeconds, todayTotalSeconds, weekTargetSeconds, weekTotalSeconds, weekPercent, subject, handleRecheckEnvironment, handleTogglePunch, openMemberDetail, isDragging, gridMetricsRef, commitLayoutRef };
}
