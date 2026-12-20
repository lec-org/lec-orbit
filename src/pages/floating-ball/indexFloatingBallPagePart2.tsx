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

/** 渲染桌面打卡浮窗主页面。 */
import { useFloatingBallPagePart1 } from './indexFloatingBallPagePart1';
import { formatLiters, formatTargetHours } from './floatingBallShared';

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
