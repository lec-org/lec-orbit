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



export interface DragInteraction {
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
export function useResolvedTheme(preference: 'system' | 'light' | 'dark'): 'light' | 'dark' {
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

export function readStoredLayout(storageKey: string): HomeLayoutDocument {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return createDefaultHomeLayoutDocument();
    const parsed = JSON.parse(raw) as unknown;
    return sanitizeHomeLayoutDocument(parsed);
  } catch {
    return createDefaultHomeLayoutDocument();
  }
}

export function saveStoredLayout(storageKey: string, doc: HomeLayoutDocument): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(doc));
  } catch {
    // 忽略受限环境下的本地存储异常
  }
}
