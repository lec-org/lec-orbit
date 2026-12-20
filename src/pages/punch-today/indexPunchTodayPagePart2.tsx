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

import { usePunchTodayPagePart1 } from './indexPunchTodayPagePart1';

export function usePunchTodayPagePart2(prev: ReturnType<typeof usePunchTodayPagePart1>) {
  const { auth, config, attendance, networkStatus, teamActive, frenzyActive, weeklyStats, cardGame, points, teamRanking, myTitles, toggleCheckInOut, refreshNetworkStatus, openTitleCabinet, updateConfig, setLoginModalOpen, setActiveTab, scheduleLoaded, scheduleLoading, scheduleLoadError, scheduleDetail, loadScheduleAll, calendarLoaded, calendarLoading, calendarLoadError, calendarEvents, studioEvents, calendarTasks, loadCalendarSnapshot, toggleCalendarTask, resolvedTheme, storageKey, storedLayout, setStoredLayout, editMode, setEditMode, drawerOpen, setDrawerOpen, editSnapshotRef, undoRevision, resetUndo, recordUndo, undo, handleCloseDrawer, boardRef, gridMetrics, setGridMetrics, commitLayout, handleEnterEditMode, handleCancelEditMode, handleFinishEditMode, schedulePreloadKeyRef, calendarPreloadKeyRef, calendarPreloadKey, handleRetrySchedule, handleRetryCalendar, editModeRef, resolvedLayout, dragState, setDragState, dragStateRef, nowMs, setNowMs, schedule, dutyMessage, setDuty, duty, busy, setBusy, punchPending, recheckingEnv, setRecheckingEnv, selectedMember, setSelectedMember, profileSeed, setProfileSeed, memberOpen, setMemberOpen, memberAnchor, setMemberAnchor, clockMs, summary, liveSessionSeconds, todayTotalSeconds, weekTargetSeconds, weekTotalSeconds, weekPercent, subject, handleRecheckEnvironment, handleTogglePunch, openMemberDetail, isDragging, gridMetricsRef, commitLayoutRef } = prev;
  useEffect(() => {
    if (!isDragging) return;

    // 闭包锁定本次拖拽启动时的 captureEl 与 pointerId，
    // 避免切号、取消编辑或完成布局先置空 dragStateRef.current 导致 cleanup 中 releaseCapture() 提前返回
    const captureEl = dragStateRef.current?.captureEl ?? null;
    const capturedPointerId = dragStateRef.current?.pointerId ?? null;

    let rafId: number | null = null;
    let latestEvent: PointerEvent | null = null;

    const flushPointerMove = () => {
      rafId = null;
      const e = latestEvent;
      const cur = dragStateRef.current;
      if (!e || !cur || e.pointerId !== cur.pointerId) return;
      const metrics = gridMetricsRef.current;

      // 鼠标接近画布上下边缘 56px 时平滑滚动，方便拖放到第二屏
      const board = boardRef.current;
      if (board) {
        const bRect = board.getBoundingClientRect();
        if (e.clientY > bRect.bottom - 56) {
          board.scrollTop += 14;
        } else if (e.clientY < bRect.top + 56) {
          board.scrollTop = Math.max(0, board.scrollTop - 14);
        }
      }

      const currentScrollTop = board?.scrollTop ?? cur.startScrollTop;
      const scrollDeltaY = currentScrollTop - cur.startScrollTop;
      const deltaX = e.clientX - cur.startClientX;
      const deltaY = e.clientY - cur.startClientY + scrollDeltaY;
      const stepX = cur.cellWidth + metrics.gap;
      const stepY = cur.cellHeight + metrics.gap;

      if (cur.mode === 'move') {
        const dxCols = Math.round(deltaX / stepX);
        const dyRows = Math.round(deltaY / stepY);
        const nextX = Math.max(0, Math.min(metrics.cols - cur.origin.w, cur.origin.x + dxCols));
        const nextY = Math.max(0, Math.min(cur.rows - cur.origin.h, cur.origin.y + dyRows));
        const result = moveHomeWidget(
          cur.baseItems,
          cur.id,
          nextX,
          nextY,
          metrics.cols,
        );
        const nextState: DragInteraction = {
          ...cur,
          deltaX,
          deltaY,
          preview: { ...cur.origin, x: nextX, y: nextY },
          valid: result.ok,
        };
        // 同步更新 dragStateRef，确保松手瞬间立即冲刷 rAF 后 onPointerUp 能读到最新目标格位
        dragStateRef.current = nextState;
        setDragState(nextState);
      } else {
        const def = HOME_WIDGET_CATALOG[cur.id];
        const dw = Math.round(deltaX / stepX);
        const dh = Math.round(deltaY / stepY);
        const targetW = Math.max(
          Math.min(def.minW, metrics.cols),
          Math.min(Math.min(def.maxW, metrics.cols - cur.origin.x), cur.origin.w + dw),
        );
        const targetH = Math.max(
          def.minH,
          Math.min(def.maxH, cur.origin.h + dh),
        );
        const result = resizeHomeWidget(
          cur.baseItems,
          cur.id,
          targetW,
          targetH,
          metrics.cols,
        );
        const nextState: DragInteraction = {
          ...cur,
          deltaX,
          deltaY,
          preview: { ...cur.origin, w: targetW, h: targetH },
          valid: result.ok,
        };
        dragStateRef.current = nextState;
        setDragState(nextState);
      }
    };

    const releaseCapture = () => {
      if (!captureEl || capturedPointerId === null) return;
      try {
        if (captureEl.hasPointerCapture?.(capturedPointerId)) {
          captureEl.releasePointerCapture(capturedPointerId);
        }
      } catch {
        // 忽略已卸载或已释放元素的异常
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const cur = dragStateRef.current;
      if (!cur || e.pointerId !== cur.pointerId) return;
      latestEvent = e;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(flushPointerMove);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const initial = dragStateRef.current;
      if (!initial || e.pointerId !== initial.pointerId) return;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      latestEvent = e;
      flushPointerMove();

      const cur = dragStateRef.current;
      releaseCapture();
      if (!cur) return;
      const metrics = gridMetricsRef.current;

      if (cur.mode === 'move') {
        const res = moveHomeWidget(
          cur.baseItems,
          cur.id,
          cur.preview.x,
          cur.preview.y,
          metrics.cols,
        );
        if (res.ok) {
          commitLayoutRef.current(res.items);
        }
      } else {
        const res = resizeHomeWidget(
          cur.baseItems,
          cur.id,
          cur.preview.w,
          cur.preview.h,
          metrics.cols,
        );
        if (res.ok) {
          commitLayoutRef.current(res.items);
        } else if (res.reason) {
          notifyToast({
            tone: 'info',
            title: '无法调整到该尺寸',
            description: res.reason,
          });
        }
      }
      dragStateRef.current = null;
      setDragState(null);
    };

    const cancelDrag = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      releaseCapture();
      dragStateRef.current = null;
      setDragState(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancelDrag();
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', cancelDrag);
    window.addEventListener('blur', cancelDrag);
    window.addEventListener('keydown', onKeyDown);
    captureEl?.addEventListener('lostpointercapture', cancelDrag);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      releaseCapture();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', cancelDrag);
      window.removeEventListener('blur', cancelDrag);
      window.removeEventListener('keydown', onKeyDown);
      captureEl?.removeEventListener('lostpointercapture', cancelDrag);
    };
  }, [isDragging]);
  const editCanvasRows = Math.min(
    HOME_GRID_MAX_ROWS,
    Math.max(gridMetrics.rows, resolvedLayout.usedRows + 2),
  );
  const startDrag = (
    mode: 'move' | 'resize',
    item: HomeWidgetPlacement,
    e: ReactPointerEvent<HTMLElement>,
  ) => {
    if (!editMode || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (mode === 'move' && target?.closest('[data-widget-control="true"]')) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);

    // 起拖瞬间按画布真实宽度即时测算 cellWidth，消除非编辑态跳过 cellWidth 更新后的潜在步长偏差
    const rect = boardRef.current?.getBoundingClientRect();
    const liveMetrics =
      rect && rect.width > 0 && rect.height > 0
        ? computeGridMetrics(rect.width, rect.height, HOME_GRID_GAP)
        : gridMetrics;

    setDragState({
      mode,
      id: item.id,
      pointerId: e.pointerId,
      captureEl: e.currentTarget,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startScrollTop: boardRef.current?.scrollTop ?? 0,
      cellWidth: liveMetrics.cellWidth,
      cellHeight: liveMetrics.cellHeight,
      deltaX: 0,
      deltaY: 0,
      origin: { ...item },
      preview: { ...item },
      valid: true,
      rows: editCanvasRows,
      baseItems: resolvedLayout.items.map((p) => ({ ...p })),
    });
  };
  const handleQuickResize = (id: HomeWidgetId, w: number, h: number) => {
    const res = resizeHomeWidget(resolvedLayout.items, id, w, h, gridMetrics.cols);
    if (res.ok) {
      commitLayout(res.items);
    } else if (res.reason) {
      notifyToast({
        tone: 'info',
        title: '无法切换到该尺寸',
        description: res.reason,
      });
    }
  };
  const handleRemoveWidget = (id: HomeWidgetId) => {
    const res = removeHomeWidget(resolvedLayout.items, id);
    if (res.ok) {
      commitLayout(res.items, undefined, undefined, `已移除「${HOME_WIDGET_CATALOG[id].title}」`);
    } else if (res.reason) {
      notifyToast({
        tone: 'info',
        title: '核心组件已锁定',
        description: res.reason,
      });
    }
  };
  const handleAddWidget = (id: HomeWidgetId) => {
    const res = addHomeWidget(resolvedLayout.items, id, gridMetrics.cols);
    if (res.ok) {
      commitLayout(res.items);
      notifyToast({
        tone: 'success',
        title: `已添加「${HOME_WIDGET_CATALOG[id].title}」`,
        description: '可直接拖动调整位置，或拖动右下角手柄缩放尺寸。',
      });
    } else {
      notifyToast({
        tone: 'info',
        title: '无法添加',
        description: res.reason,
      });
    }
  };
  const handleApplyPreset = (preset: HomeLayoutPreset) => {
    // 关闭模态抽屉后，键盘用户也能到达撤销通知。
    setDrawerOpen(false);
    commitLayout(
      preset.items.map((item) => ({ ...item })),
      preset.baseCols,
      preset.baseRows,
      `已套用「${preset.name}」排版`,
    );
  };
  const handleResetLayout = () => {
    const doc = createDefaultHomeLayoutDocument();
    commitLayout(doc.items, doc.baseCols, doc.baseRows, '已恢复默认排版');
  };
  const todayLabel = useMemo(
    () =>
      new Intl.DateTimeFormat('zh-CN', {
        month: 'long',
        day: 'numeric',
        weekday: 'long',
      }).format(new Date(nowMs)),
    [Math.floor(nowMs / 60_000)],
  );
  const activeWidgetIds = useMemo(
    () => new Set<HomeWidgetId>(resolvedLayout.items.map((item) => item.id)),
    [resolvedLayout.items],
  );
  const renderContext: HomeWidgetRenderContext = {
    nowMs,
    authenticated: auth.authenticated,
    isStudioMember: auth.isStudioMember,
    currentSubject: auth.profile?.subject ?? null,
    currentUsername: auth.profile?.username ?? null,
    currentDisplayName: auth.profile?.name ?? null,
    resolvedTheme,
    editMode,
    attendance,
    liveSessionSeconds,
    todayTotalSeconds,
    weekTotalSeconds,
    cardGame,
    weekTargetSeconds,
    weekPercent,
    frenzyActive,
    frenzyFlamesEnabled: config.frenzyFlamesEnabled,
    networkStatus,
    punchBusy: busy,
    onTogglePunch: () => void handleTogglePunch(),
    points,
    remindersEnabled: config.remindersEnabled,
    onToggleReminders: (checked) => void updateConfig({ remindersEnabled: checked }),
    teamActive,
    selectedMemberId: memberOpen ? selectedMember?.userId ?? null : null,
    onSelectMember: openMemberDetail,
    onOpenProfile: setProfileSeed,
    duty,
    dutySchedule: schedule,
    dutyMessage,
    scheduleDetail,
    scheduleLoadError,
    scheduleLoading,
    onRetrySchedule: handleRetrySchedule,
    calendarEvents,
    studioEvents,
    calendarTasks,
    calendarLoadError,
    calendarLoading,
    onRetryCalendar: handleRetryCalendar,
    onToggleTask: (taskId, completed) => void toggleCalendarTask(taskId, completed),
    teamRanking,
    onNavigateTab: setActiveTab,
  };
  const renderRows = editMode ? editCanvasRows : Math.max(1, resolvedLayout.usedRows);
  const rowHeightPx = Math.round(gridMetrics.cellHeight);
  const totalSlotCount = gridMetrics.cols * renderRows;
  const resolvePunchTodayPage = () => {
    if (editMode) {
      return <GlassToolbar role="toolbar" aria-label="自定义布局工具" className={styles.editToolbar}>
        <span className={styles.gridSpecBadge} title="列数随窗口宽度调整，布局可向下延展">
          <LayoutGrid size={13} /> {gridMetrics.cols} 列 · 自由延展
        </span>
        <div role="group" aria-label="调整布局" className={styles.editGroup}>
          <Button variant="ghost" size="sm" shape="pill" icon={<Plus size={13} />} onClick={() => setDrawerOpen(true)}>
            小组件库
          </Button>
          <Button variant="ghost" size="sm" shape="pill" icon={<RotateCcw size={13} />} onClick={handleResetLayout}>
            重置
          </Button>
        </div>
        <div role="group" aria-label="结束编辑" className={styles.editGroup}>
          <Button variant="ghost" size="sm" shape="pill" onClick={handleCancelEditMode}>取消</Button>
          <Button variant="primary" size="sm" shape="pill" icon={<Check size={13} />} onClick={handleFinishEditMode}>
            完成布局
          </Button>
        </div>
      </GlassToolbar>;
    }
    const renderNetworkStatus = () => {
      if (networkStatus) {
        const renderNetworkCheck = () => {
          if (recheckingEnv) {
            if (networkStatus.isAllowlisted) {
              return '正在刷新网络状态…';
            }
            return '正在检测环境…';
          }
          if (networkStatus.isAllowlisted) {
            return '打卡白名单已生效';
          }
          if (networkStatus.wifiFingerprintEnabled) {
            if (networkStatus.allowed) {
              return `工作室环境（${networkStatus.matchedCount ?? 0} 信号）`;
            }
            return '未在工作室环境内（点此重扫）';
          }
          if (networkStatus.allowed) {
            return '允许签到网络';
          }
          return '当前网络禁止签到';
        };
        const resolveIcon = () => {
          if (recheckingEnv) {
            return <RefreshCw size={13} className={styles.spinIcon} />;
          }
          if (!networkStatus.isAllowlisted && networkStatus.wifiFingerprintEnabled) {
            return <Wifi size={13} />;
          }
          return <ShieldCheck size={13} />;
        };
        return <Button variant="ghost" size="sm"
          type="button"
          className={styles.statusTrigger}
          onClick={() => void handleRecheckEnvironment()}
          disabled={recheckingEnv}
          title={networkStatus.isAllowlisted
            ? '签到、签退无需通过 IP 和 Wi-Fi 检查，打卡时长照常记录。点击刷新网络状态。'
            : networkStatus.scanError || networkStatus.reason || '点击重新检测当前工作室环境'}
        >
          <Tag
            tone={networkStatus.allowed ? 'success' : 'warning'}
            icon={
              resolveIcon()
            }
          >
            {renderNetworkCheck()}
          </Tag>
        </Button>;
      }
      return <Tag tone="neutral">同步网络策略中</Tag>;
    };
    return <>
      {renderNetworkStatus()}
      <Button
        variant="secondary"
        size="sm"
        icon={<SlidersHorizontal size={13} />}
        onClick={handleEnterEditMode}
      >
        自定义看板
      </Button>
    </>;
  };
  return { editCanvasRows, startDrag, handleQuickResize, handleRemoveWidget, handleAddWidget, handleApplyPreset, handleResetLayout, todayLabel, activeWidgetIds, renderContext, renderRows, rowHeightPx, totalSlotCount, resolvePunchTodayPage };
}
