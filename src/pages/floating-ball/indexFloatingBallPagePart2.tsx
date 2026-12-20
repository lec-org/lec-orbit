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

const DRAG_THRESHOLD_PX = 6;
const DOCK_TUCK_DELAY_MS = 420;
const POST_DRAG_GUARD_MS = 260;
const EXPAND_THROTTLE_MS = 240;
const PUNCH_COOLDOWN_MS = 1500;
const ALERT_ACK_DURATION_MS = 950;
const SUB_TOAST_DURATION_MS = 1500;

/** 236px 大圆扇形按钮 SVG 路径（左上 / 左下 / 左侧整弧 / 右侧整弧）。 */
const SECTOR_PATH_TOP_LEFT =
  'M 18.20 94.28 Q 12.21 93.86 12.84 87.89 A 88 88 0 0 1 25.45 53.25 Q 28.81 48.27 33.66 51.80 L 66.83 75.90 Q 71.68 79.43 68.59 84.56 A 35 35 0 0 0 66.01 91.64 Q 65.09 97.56 59.10 97.14 Z';
const SECTOR_PATH_BOTTOM_LEFT =
  'M 33.66 148.20 Q 28.81 151.73 25.45 146.75 A 88 88 0 0 1 12.84 112.11 Q 12.21 106.14 18.20 105.72 L 59.10 102.86 Q 65.09 102.44 66.01 108.36 A 35 35 0 0 0 68.59 115.44 Q 71.68 120.57 66.83 124.10 Z';
const SECTOR_PATH_LEFT_FULL =
  'M 33.66 51.80 Q 28.81 48.27 25.45 53.25 A 88 88 0 0 0 25.45 146.75 Q 28.81 151.73 33.66 148.20 L 66.83 124.10 Q 71.68 120.57 68.59 115.44 A 35 35 0 0 1 68.59 84.56 Q 71.68 79.43 66.83 75.90 Z';
const SECTOR_PATH_RIGHT_FULL =
  'M 166.34 51.80 Q 171.19 48.27 174.55 53.25 A 88 88 0 0 1 174.55 146.75 Q 171.19 151.73 166.34 148.20 L 133.17 124.10 Q 128.32 120.57 131.41 115.44 A 35 35 0 0 0 131.41 84.56 Q 128.32 79.43 133.17 75.90 Z';

/** 展开态内部视图类型。 */
type ExpandedView = 'main' | 'detail';

/** 展开详情页签类型。 */
type DetailTab = 'water' | 'sit';

/** 浮窗当前视觉模式。 */
type BallVisualMode = FloatingVisualState['mode'];

/** 单次打卡外环颜色分级。 */
type SessionTone = 'normal' | 'warn' | 'limit';

/** 106px 提醒确认后的短暂回执状态。 */
interface AlertAckState {
  kind: FloatingAlertKind;
  text: string;
}

/** 236px 展开态顶部副指标行短暂回执状态。 */
interface SubToastState {
  kind: FloatingHealthKind | 'success' | 'error';
  text: string;
}

/** 让 SVG 扇区响应 Enter 和空格，每次按住只执行一次。 */
function activateSectorByKey(event: ReactKeyboardEvent, activate: () => void): void {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  if (!event.repeat) activate();
}

/** 创建默认健康快照。 */
function createDefaultHealthSnapshot(): FloatingHealthSnapshot {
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
function createInitialFloatingState(): FloatingBallState {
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
function formatShortHM(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** 将毫升格式化为简洁升数文本（如 1.25、2）。 */
function formatLiters(ml: number): string {
  return (ml / 1000).toFixed(2).replace(/\.?0+$/, '');
}

/** 将周目标秒数格式化为小时文本（整数省略小数点）。 */
function formatTargetHours(seconds: number): string {
  const hours = seconds / 3600;
  return Number.isInteger(hours) ? `${hours}h` : `${hours.toFixed(1)}h`;
}

/** 按优先级解析当前应接管 106px 层的提醒类型（即将超时 > 喝水 > 久坐）。 */
function resolveActiveAlertKind(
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
function resolveSessionTone(elapsedSec: number): SessionTone {
  if (elapsedSec >= CHECKOUT_URGENT_SECONDS) return 'limit';
  if (elapsedSec >= CHECKOUT_WARN_SECONDS) return 'warn';
  return 'normal';
}

/** 解析系统明暗方案（light / dark）。 */
function resolveSurfaceScheme(theme: ThemePreference, systemDark: boolean): 'light' | 'dark' {
  if (theme === 'dark') return 'dark';
  if (theme === 'light') return 'light';
  return systemDark ? 'dark' : 'light';
}

/** 解析最终球体本体配色（auto 时与系统明暗反差匹配）。 */
function resolveEffectiveBallTheme(
  ballTheme: FloatingBallTheme,
  surfaceScheme: 'light' | 'dark',
): 'dark' | 'light' {
  if (ballTheme === 'dark') return 'dark';
  if (ballTheme === 'light') return 'light';
  return surfaceScheme === 'dark' ? 'light' : 'dark';
}

/** 返回 106px 提醒接管层按钮的提示文案。 */
function resolveAlertPromptText(kind: FloatingAlertKind): string {
  if (kind === 'checkout') return '即将超时';
  if (kind === 'water') return '该喝水了';
  return '该起身了';
}

/** 返回 Hover 态底部状态小字文案。 */
function resolveHoverStatusText(checkedIn: boolean, authenticated?: boolean): string {
  if (checkedIn) return '打卡中';
  if (authenticated) return '未打卡';
  return '未登录';
}

/** 渲染桌面打卡浮窗主页面。 */
import { useFloatingBallPagePart1 } from './indexFloatingBallPagePart1';

export function useFloatingBallPagePart2(prev: ReturnType<typeof useFloatingBallPagePart1>) {
  const { state, setState, tickDelta, setTickDelta, systemDark, setSystemDark, hovered, setHovered, tuckReady, setTuckReady, dragOffset, setDragOffset, dockEdge, isDragging, previousEdge, visualExpanded, setVisualExpanded, expView, setExpView, detailTab, setDetailTab, alertAck, setAlertAck, subToast, setSubToast, punchCooling, setPunchCooling, dragControllerRef, ballRef, dragVisualOffsetRef, awaitingSnapRef, isDraggingRef, ignoreMouseRef, expandActionRef, collapseActionRef, visualRef, hoveredRef, prevExpandedRef, lastPointerRef, evaluatePointerRef, liveStateRef, punchPendingRef, mountedRef, lastDragEndAtRef, lastExpandToggleAtRef, lastPunchAtRef, alertAckTimerRef, subToastTimerRef, coolTimerRef, syncIgnoreMouse, liveElapsed, liveWeek, weekTarget, sessionRatio, weekRatio, sessionTone, weekDone, health, showWater, showSit, showDetail, showBothDetails, effectiveDetailTab, waterGoalReached, waterDue, sitDue, checkoutDue, activeAlert, hasAlertSurface, mode, canTuck, tucked, visualOffset, currentAlertKind, surfaceScheme, effectiveBallTheme, companionActive, isWithinPostDragGuard, requestExpand, requestCollapse, flashSubToast, showAlertAck, triggerPunch, handleConfirmAlert, handleDismissAlert, handleDrinkSector, handleStandSector, stopPointerPropagation, outerProgressRatio, outerOffset, innerOffset, hmsText, hmText } = prev;
  const renderExpMetrics = (): JSX.Element => {
    if (subToast) {
      const [toneClass, dotClass] = {
        water: [styles.expMetricsWater, styles.dotWater],
        sit: [styles.expMetricsSit, styles.dotSit],
        success: [styles.expMetricsSuccess, styles.dotSession],
        error: [styles.expMetricsCheckout, styles.dotCheckout],
      }[subToast.kind];
      return (
        <div
          key={`toast:${subToast.kind}:${subToast.text}`}
          role="status"
          className={`${styles.expMetrics} ${toneClass} ${styles.expMetricsAnim}`}
        >
          <span className={styles.metricChip}>
            <span className={`${styles.metricDot} ${dotClass}`} />
            <span className={styles.metricReceipt} title={subToast.text}>{subToast.text}</span>
          </span>
        </div>
      );
    }

    if (checkoutDue) {
      return (
        <div
          key="due:checkout"
          className={`${styles.expMetrics} ${styles.expMetricsCheckout} ${styles.expMetricsAnim}`}
        >
          <span className={styles.metricChip}>
            <span className={`${styles.metricDot} ${styles.dotCheckout}`} />
            <span>即将超时 · 请尽快下卡</span>
          </span>
        </div>
      );
    }

    if (waterDue && sitDue) {
      return (
        <div key="due:both" className={`${styles.expMetrics} ${styles.expMetricsAnim}`}>
          <span className={`${styles.metricChip} ${styles.expMetricsWater}`}>
            <span className={`${styles.metricDot} ${styles.dotWater}`} />
            <span>待喝水</span>
          </span>
          <span className={`${styles.metricChip} ${styles.expMetricsSit}`}>
            <span className={`${styles.metricDot} ${styles.dotSit}`} />
            <span>待起身</span>
          </span>
        </div>
      );
    }

    if (waterDue) {
      return (
        <div
          key="due:water"
          className={`${styles.expMetrics} ${styles.expMetricsWater} ${styles.expMetricsAnim}`}
        >
          <span className={styles.metricChip}>
            <span className={`${styles.metricDot} ${styles.dotWater}`} />
            <span>待喝水</span>
          </span>
        </div>
      );
    }

    if (sitDue) {
      return (
        <div
          key="due:sit"
          className={`${styles.expMetrics} ${styles.expMetricsSit} ${styles.expMetricsAnim}`}
        >
          <span className={styles.metricChip}>
            <span className={`${styles.metricDot} ${styles.dotSit}`} />
            <span>待起身</span>
          </span>
        </div>
      );
    }

    const sessionPct = `${Math.round(sessionRatio * 100)}%`;
    const weekHours = liveWeek === undefined ? '待同步' : `${(liveWeek / 3600).toFixed(1)}/${formatTargetHours(weekTarget)}`;
    return (
      <div key="normal" className={styles.expMetrics}>
        <span className={styles.metricChip} title="单次打卡 / 5h">
          <span className={`${styles.metricDot} ${styles.dotSession}`} />
          <span>{sessionPct}</span>
        </span>
        <span className={styles.metricChip} title={liveWeek === undefined ? '本周总时长待同步' : `本周总时长 / ${formatTargetHours(weekTarget)}`}>
          <span className={`${styles.metricDot} ${styles.dotWeek}`} />
          <span>{weekHours}</span>
        </span>
      </div>
    );
  };
  const renderDetailBody = (): JSX.Element => {
    const currentL = formatLiters(health.waterMl);
    const goalL = formatLiters(health.waterGoalMl);
    const ratio = health.waterGoalMl > 0 ? Math.max(0, health.waterMl / health.waterGoalMl) : 0;
    const pct = Math.round(ratio * 100);
    const filledPips = Math.min(8, Math.round(ratio * 8));
    const remainWaterMin = Math.ceil(Math.max(0, health.waterIntervalSec - health.waterElapsedSec) / 60);

    let remindWaterText = `${remainWaterMin}m 后提醒`;
    if (waterGoalReached) {
      remindWaterText = '今日饮水量已达标';
    } else if (!health.waterEnabled) {
      remindWaterText = '喝水提醒已关闭';
    } else if (waterDue) {
      remindWaterText = '已到喝水时间';
    } else if (!state.checkedIn) {
      remindWaterText = `已暂停 · 剩 ${remainWaterMin}m`;
    }

    const remainSitMin = Math.ceil(Math.max(0, health.sitIntervalSec - health.sitElapsedSec) / 60);
    let remindSitText = `${remainSitMin}m 后提醒`;
    if (!health.sitEnabled) {
      remindSitText = '久坐提醒已关闭';
    } else if (sitDue) {
      remindSitText = '已久坐超时';
    } else if (!state.checkedIn) {
      remindSitText = `已暂停 · 剩 ${remainSitMin}m`;
    }

    const sitElapsedMin = Math.floor(Math.max(0, health.sitElapsedSec) / 60);
    const sitElapsedLabel = `已经${sitElapsedMin}m没有起身`;

    return (
      <div className={styles.detailStage} data-tab={effectiveDetailTab}>
        {showWater && (
          <div
            className={`${styles.detailPanel} ${styles.detailPanelWater}`}
            role="tabpanel"
            aria-hidden={effectiveDetailTab !== 'water'}
          >
            <div className={styles.detailWaterHead}>
              <div className={styles.detailMainStat}>
                {currentL}
                <small>/{goalL}L</small>
              </div>
              <span className={styles.detailPct}>{pct}%</span>
            </div>
            <div className={styles.cupsRow} aria-hidden="true">
              {Array.from({ length: 8 }, (_, idx) => (
                <span
                  key={idx}
                  className={`${styles.cupPip} ${idx < filledPips ? styles.cupPipFilled : ''}`}
                />
              ))}
            </div>
            <div className={`${styles.detailSub} ${waterGoalReached ? styles.detailSubWater : ''}`}>
              {remindWaterText}
            </div>
          </div>
        )}

        {showSit && (
          <div
            className={`${styles.detailPanel} ${styles.detailPanelSit}`}
            role="tabpanel"
            aria-hidden={effectiveDetailTab !== 'sit'}
          >
            <div className={styles.detailMainStat}>
              {health.standCount}
              <small>次</small>
            </div>
            <div className={`${styles.detailSub} ${styles.detailSubSit}`}>
              {sitElapsedLabel}
            </div>
            <div className={styles.detailSub}>{remindSitText}</div>
          </div>
        )}
      </div>
    );
  };
  const renderToggleIcon = (): JSX.Element => {
    if (!state.authenticated) {
      return <Lock size={19} />;
    }
    if (state.checkedIn) {
      return <Square size={18} fill="currentColor" />;
    }
    return <Play size={20} fill="currentColor" style={{ marginLeft: 2 }} />;
  };
  let toggleAriaLabel = '请先在主窗登录';
  if (state.authenticated) {
    toggleAriaLabel = state.checkedIn ? '签退' : '签到';
  }
  const singleDetailTitle = showWater ? '饮水' : '久坐';
  const dragController = dragControllerRef.current!;
  return { renderExpMetrics, renderDetailBody, renderToggleIcon, toggleAriaLabel, singleDetailTitle, dragController };
}
