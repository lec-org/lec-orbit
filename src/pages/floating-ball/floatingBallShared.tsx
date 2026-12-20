/**
 * Orbit 打卡伴侣浮窗（58px 常态 / 106px Hover 与提醒接管 / 236px 双环大圆）：
 * - 常态支持原创 OrbitCompanion 精灵（含全局鼠标眼神跟随）与极简 HH:MM 双形态；
 * - 106px 提醒接管层支持 4h45m 即将超时（点击展开大圆）、喝水与久坐提醒，零调窗平滑展开；
 * - 236px 展开大圆内含单次 5h + 本周个人目标双环、3 扇区同心轮盘、直接签到/签退与喝水/久坐详情页；
 * - 透明外圈动态点击穿透 + 圆心锚定扩缩 + 防误触拖拽。
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import {
  AlignLeft,
  Check,
  ChevronLeft,
  GlassWater,
  Lock,
  PersonSitting,
  Play,
  Square,
  X,
} from 'lucide-react';

import type {
  FloatingAlertKind,
  FloatingBallState,
  FloatingBallTheme,
  FloatingHealthKind,
  FloatingHealthSnapshot,
  ThemePreference,
} from '@shared/ipc';

import {
  DEFAULT_WEEK_TARGET_SECONDS,
  MAX_SESSION_SECONDS,
  formatClockDuration,
} from '@shared/punch';

import { CHECKOUT_URGENT_SECONDS, CHECKOUT_WARN_SECONDS } from '@shared/reminders';

import { getOrbitClient } from '@/services/orbitClient';

import { OrbitCompanion } from './companion/OrbitCompanion';

import {
  getFloatingVisualOffset,
  isPointerInsideFloatingHitArea,
  type FloatingVisualState,
} from './floatingDockGeometry';

import {
  createFloatingDragController,
  type FloatingDragController,
  type FloatingScreenPoint,
} from './floatingDragController';

import { floatingProgress } from './progress';

import styles from './FloatingBall.module.css';



export const DRAG_THRESHOLD_PX = 6;

export const DOCK_TUCK_DELAY_MS = 420;

export const POST_DRAG_GUARD_MS = 260;

export const EXPAND_THROTTLE_MS = 240;

export const PUNCH_COOLDOWN_MS = 1500;

export const ALERT_ACK_DURATION_MS = 950;

export const SUB_TOAST_DURATION_MS = 1500;

/** 236px 大圆扇形按钮 SVG 路径（左上 / 左下 / 左侧整弧 / 右侧整弧）。 */
export const SECTOR_PATH_TOP_LEFT =
  'M 18.20 94.28 Q 12.21 93.86 12.84 87.89 A 88 88 0 0 1 25.45 53.25 Q 28.81 48.27 33.66 51.80 L 66.83 75.90 Q 71.68 79.43 68.59 84.56 A 35 35 0 0 0 66.01 91.64 Q 65.09 97.56 59.10 97.14 Z';

export const SECTOR_PATH_BOTTOM_LEFT =
  'M 33.66 148.20 Q 28.81 151.73 25.45 146.75 A 88 88 0 0 1 12.84 112.11 Q 12.21 106.14 18.20 105.72 L 59.10 102.86 Q 65.09 102.44 66.01 108.36 A 35 35 0 0 0 68.59 115.44 Q 71.68 120.57 66.83 124.10 Z';

export const SECTOR_PATH_LEFT_FULL =
  'M 33.66 51.80 Q 28.81 48.27 25.45 53.25 A 88 88 0 0 0 25.45 146.75 Q 28.81 151.73 33.66 148.20 L 66.83 124.10 Q 71.68 120.57 68.59 115.44 A 35 35 0 0 1 68.59 84.56 Q 71.68 79.43 66.83 75.90 Z';

export const SECTOR_PATH_RIGHT_FULL =
  'M 166.34 51.80 Q 171.19 48.27 174.55 53.25 A 88 88 0 0 1 174.55 146.75 Q 171.19 151.73 166.34 148.20 L 133.17 124.10 Q 128.32 120.57 131.41 115.44 A 35 35 0 0 0 131.41 84.56 Q 128.32 79.43 133.17 75.90 Z';

/** 展开态内部视图类型。 */
export type ExpandedView = 'main' | 'detail';

/** 展开详情页签类型。 */
export type DetailTab = 'water' | 'sit';

/** 浮窗当前视觉模式。 */
export type BallVisualMode = FloatingVisualState['mode'];

/** 单次打卡外环颜色分级。 */
export type SessionTone = 'normal' | 'warn' | 'limit';

/** 106px 提醒确认后的短暂回执状态。 */
export interface AlertAckState {
  kind: FloatingAlertKind;
  text: string;
}

/** 236px 展开态顶部副指标行短暂回执状态。 */
export interface SubToastState {
  kind: FloatingHealthKind | 'success' | 'error';
  text: string;
}

/** 让 SVG 扇区响应 Enter 和空格，每次按住只执行一次。 */
export function activateSectorByKey(event: ReactKeyboardEvent, activate: () => void): void {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  if (!event.repeat) activate();
}

/** 创建默认健康快照。 */
export function createDefaultHealthSnapshot(): FloatingHealthSnapshot {
  return {
    dateKey: '',
    waterEnabled: true,
    waterIntervalSec: 45 * 60,
    waterElapsedSec: 0,
    waterDismissed: false,
    waterMl: 0,
    waterGoalMl: 2000,
    waterCupMl: 250,
    lastDrinkText: null,
    sitEnabled: true,
    sitIntervalSec: 60 * 60,
    sitElapsedSec: 0,
    sitDismissed: false,
    standCount: 0,
    lastStandText: null,
    checkoutAlertActive: false,
    checkoutAlertDismissed: false,
  };
}

/** 创建默认浮窗初始状态。 */
export function createInitialFloatingState(): FloatingBallState {
  return {
    checkedIn: false,
    elapsedSeconds: 0,
    todaySeconds: 0,
    weekTargetSeconds: DEFAULT_WEEK_TARGET_SECONDS,
    networkAllowed: true,
    authenticated: false,
    statusLabel: '未打卡',
    expanded: false,
    theme: 'system',
    visual: 'companion',
    ballTheme: 'auto',
    health: createDefaultHealthSnapshot(),
  };
}

/** 将秒数格式化为极简 HH:MM 文本。 */
export function formatShortHM(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** 将毫升格式化为简洁升数文本（如 1.25、2）。 */
export function formatLiters(ml: number): string {
  return (ml / 1000).toFixed(2).replace(/\.?0+$/, '');
}

/** 将周目标秒数格式化为小时文本（整数省略小数点）。 */
export function formatTargetHours(seconds: number): string {
  const hours = seconds / 3600;
  return Number.isInteger(hours) ? `${hours}h` : `${hours.toFixed(1)}h`;
}

/** 按优先级解析当前应接管 106px 层的提醒类型（即将超时 > 喝水 > 久坐）。 */
export function resolveActiveAlertKind(
  checkedIn: boolean,
  liveElapsedSec: number,
  health: FloatingHealthSnapshot,
): FloatingAlertKind | null {
  const checkoutDue =
    checkedIn &&
    !health.checkoutAlertDismissed &&
    (health.checkoutAlertActive || liveElapsedSec >= CHECKOUT_URGENT_SECONDS);
  if (checkoutDue) return 'checkout';

  const waterGoalReached = health.waterGoalMl > 0 && health.waterMl >= health.waterGoalMl;
  const waterDue =
    health.waterEnabled &&
    !waterGoalReached &&
    health.waterElapsedSec >= health.waterIntervalSec &&
    !health.waterDismissed;
  if (waterDue) return 'water';

  const sitDue =
    health.sitEnabled &&
    health.sitElapsedSec >= health.sitIntervalSec &&
    !health.sitDismissed;
  if (sitDue) return 'sit';

  return null;
}

/** 根据单次打卡秒数返回外环颜色分级。 */
export function resolveSessionTone(elapsedSec: number): SessionTone {
  if (elapsedSec >= CHECKOUT_URGENT_SECONDS) return 'limit';
  if (elapsedSec >= CHECKOUT_WARN_SECONDS) return 'warn';
  return 'normal';
}

/** 解析系统明暗方案（light / dark）。 */
export function resolveSurfaceScheme(theme: ThemePreference, systemDark: boolean): 'light' | 'dark' {
  if (theme === 'dark') return 'dark';
  if (theme === 'light') return 'light';
  return systemDark ? 'dark' : 'light';
}

/** 解析最终球体本体配色（auto 时与系统明暗反差匹配）。 */
export function resolveEffectiveBallTheme(
  ballTheme: FloatingBallTheme,
  surfaceScheme: 'light' | 'dark',
): 'dark' | 'light' {
  if (ballTheme === 'dark') return 'dark';
  if (ballTheme === 'light') return 'light';
  return surfaceScheme === 'dark' ? 'light' : 'dark';
}

/** 返回 106px 提醒接管层按钮的提示文案。 */
export function resolveAlertPromptText(kind: FloatingAlertKind): string {
  if (kind === 'checkout') return '即将超时';
  if (kind === 'water') return '该喝水了';
  return '该起身了';
}

/** 返回 Hover 态底部状态小字文案。 */
export function resolveHoverStatusText(checkedIn: boolean, authenticated?: boolean): string {
  if (checkedIn) return '打卡中';
  if (authenticated) return '未打卡';
  return '未登录';
}
