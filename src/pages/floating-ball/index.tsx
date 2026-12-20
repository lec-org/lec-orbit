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
import { useFloatingBallPagePart2 } from './indexFloatingBallPagePart2';

export function FloatingBallPage(): JSX.Element {
  const part1 = useFloatingBallPagePart1();
  const part2 = useFloatingBallPagePart2(part1);
  const { state, setState, tickDelta, setTickDelta, systemDark, setSystemDark, hovered, setHovered, tuckReady, setTuckReady, dragOffset, setDragOffset, dockEdge, isDragging, previousEdge, visualExpanded, setVisualExpanded, expView, setExpView, detailTab, setDetailTab, alertAck, setAlertAck, subToast, setSubToast, punchCooling, setPunchCooling, dragControllerRef, ballRef, dragVisualOffsetRef, awaitingSnapRef, isDraggingRef, ignoreMouseRef, expandActionRef, collapseActionRef, visualRef, hoveredRef, prevExpandedRef, lastPointerRef, evaluatePointerRef, liveStateRef, punchPendingRef, mountedRef, lastDragEndAtRef, lastExpandToggleAtRef, lastPunchAtRef, alertAckTimerRef, subToastTimerRef, coolTimerRef, syncIgnoreMouse, liveElapsed, liveWeek, weekTarget, sessionRatio, weekRatio, sessionTone, weekDone, health, showWater, showSit, showDetail, showBothDetails, effectiveDetailTab, waterGoalReached, waterDue, sitDue, checkoutDue, activeAlert, hasAlertSurface, mode, canTuck, tucked, visualOffset, currentAlertKind, surfaceScheme, effectiveBallTheme, companionActive, isWithinPostDragGuard, requestExpand, requestCollapse, flashSubToast, showAlertAck, triggerPunch, handleConfirmAlert, handleDismissAlert, handleDrinkSector, handleStandSector, stopPointerPropagation, outerProgressRatio, outerOffset, innerOffset, hmsText, hmText, renderExpMetrics, renderDetailBody, renderToggleIcon, toggleAriaLabel, singleDetailTitle, dragController } = { ...part1, ...part2 };
  return (
    <div
      className={styles.root}
      data-surface-scheme={surfaceScheme}
      data-ball-theme={effectiveBallTheme}
      onPointerDown={(ev) => {
        if (ev.target !== ev.currentTarget) return;
        if (visualExpanded) {
          requestCollapse();
        } else if (dockEdge && isPointerInsideFloatingHitArea({
          ...visualRef.current,
          clientX: ev.clientX, clientY: ev.clientY,
          canvasWidth: window.innerWidth, canvasHeight: window.innerHeight,
        })) {
          // 屏边桥接区位于实际球体之外，也要支持直接点击和拖出。
          dragController.onPointerDown(ev);
        }
      }}
      onPointerMove={dragController.onPointerMove}
      onPointerUp={(ev) => dragController.onPointerUp(ev, mode !== 'expanded')}
      onPointerCancel={dragController.onPointerInterrupted}
      onLostPointerCapture={dragController.onPointerInterrupted}
    >
      <div
        ref={ballRef}
        className={styles.ball}
        style={{
          '--dock-tx': `${visualOffset.x}px`,
          '--dock-ty': `${visualOffset.y}px`,
          '--dock-progress': `${sessionRatio * 100}%`,
        } as CSSProperties}
        data-dock-edge={dockEdge ?? 'none'}
        data-tucked={String(tucked)}
        data-dragging={String(isDragging)}
        data-reanchor={String(previousEdge.current !== dockEdge)}
        data-mode={mode}
        data-hovered={String(hovered)}
        data-visual={state.visual}
        data-exp-view={showDetail ? expView : 'main'}
        data-alert-kind={currentAlertKind}
        data-running={String(state.checkedIn)}
        data-session-tone={sessionTone}
        data-week-done={String(weekDone)}
        role="button"
        tabIndex={0}
        aria-label="Orbit 打卡浮窗"
        onKeyDown={(ev) => {
          if (ev.target === ev.currentTarget && !visualExpanded) activateSectorByKey(ev, requestExpand);
        }}
        onPointerDown={dragController.onPointerDown}
      >
        {/* 主进度双环（外环：单次 5h；内环：展开态个人周目标） */}
        <svg className={styles.ringsSvg} viewBox="0 0 240 240" aria-hidden="true">
          <circle className={`${styles.ringTrack} ${styles.ringTrackOuter}`} cx="120" cy="120" r="111" />
          <circle
            className={`${styles.ringProg} ${styles.ringProgOuter}`}
            cx="120"
            cy="120"
            r="111"
            pathLength={100}
            strokeDasharray={100}
            strokeDashoffset={outerOffset}
            style={{ opacity: outerProgressRatio > 0.0001 ? 1 : 0 }}
          />
          {liveWeek !== undefined && (
            <g className={styles.ringInnerGroup}>
              <circle className={`${styles.ringTrack} ${styles.ringTrackInner}`} cx="120" cy="120" r="104" />
              <circle
                className={`${styles.ringProg} ${styles.ringProgInner}`}
                cx="120"
                cy="120"
                r="104"
                pathLength={100}
                strokeDasharray={100}
                strokeDashoffset={innerOffset}
                style={{ opacity: weekRatio > 0.0001 ? 1 : 0 }}
              />
            </g>
          )}
        </svg>

        {/* 球体内核 */}
        <div className={styles.orbCore}>
          <div className={styles.layerDockTab} aria-hidden="true">
            <span className={styles.dockTrack} />
            <span className={styles.dockDot} />
          </div>
          {/* 层 1A：常态精灵 */}
          <div className={styles.layerBot} aria-hidden={state.visual === 'minimal'}>
            <OrbitCompanion active={companionActive} />
          </div>

          {/* 层 1B：极简常态 HH:MM */}
          <div className={styles.layerMinimal} aria-hidden={state.visual !== 'minimal'}>
            <span className={styles.minimalTime}>{hmText}</span>
          </div>

          {/* 层 2：Hover 106px 时分秒 + 状态小字 */}
          <div className={styles.layerHover} aria-hidden="true">
            <span className={styles.hoverTime}>{hmsText}</span>
            <span className={styles.hoverStatus}>
              {resolveHoverStatusText(state.checkedIn, state.authenticated)}
            </span>
          </div>

          {/* 层 3：106px 提醒接管层 */}
          <div className={styles.layerAlert}>
            <button
              type="button"
              className={`${styles.alertConfirmBtn} ${alertAck ? styles.alertConfirmBtnDone : ''}`}
              aria-label={currentAlertKind === 'checkout' ? '即将超时，展开浮窗' : undefined}
              onPointerDown={stopPointerPropagation}
              onClick={(ev) => {
                ev.stopPropagation();
                handleConfirmAlert();
              }}
            >
              <span>{alertAck?.text ?? resolveAlertPromptText(currentAlertKind)}</span>
            </button>
            <button
              type="button"
              className={`${styles.alertDismissBtn} ${alertAck ? styles.alertDismissBtnCheck : ''}`}
              aria-label={alertAck ? '已完成' : '关闭提醒'}
              title={alertAck ? '已完成' : '关闭提醒'}
              onPointerDown={stopPointerPropagation}
              onClick={(ev) => {
                ev.stopPropagation();
                handleDismissAlert();
              }}
            >
              {alertAck ? <Check size={13} strokeWidth={2.8} /> : <X size={12} strokeWidth={2.6} />}
            </button>
          </div>

          {/* 层 4：236px 展开大圆 */}
          <div className={styles.layerExpanded}>
            {/* 主视图 */}
            <div className={`${styles.expView} ${styles.expMain}`}>
              <div className={styles.expTop}>
                <div className={styles.expTime}>{hmsText}</div>
                {renderExpMetrics()}
              </div>

              {showDetail && (
                <svg className={styles.sectorWheel} viewBox="0 0 200 200" aria-label="快捷扇形按钮">
                  {/* 左侧扇形：喝一口（仅启用饮水提醒时显示；单独启用时占满左侧整弧） */}
                  {showWater && (
                    <g
                      className={`${styles.sectorBtn} ${styles.sectorWater} ${waterDue ? styles.sectorDue : ''}`}
                      role="button"
                      tabIndex={0}
                      aria-label="喝一口"
                      onKeyDown={(ev) => activateSectorByKey(ev, handleDrinkSector)}
                      onPointerDown={stopPointerPropagation}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        handleDrinkSector();
                      }}
                    >
                      <title>喝一口</title>
                      <path
                        className={styles.sectorShape}
                        d={showSit ? SECTOR_PATH_TOP_LEFT : SECTOR_PATH_LEFT_FULL}
                      />
                      <GlassWater
                        className={styles.sectorIcon}
                        x={showSit ? 34.2 : 30.22}
                        y={showSit ? 70.6 : 91.5}
                        width={showSit ? 16.32 : 17.28}
                        height={showSit ? 16.32 : 17.28}
                        strokeWidth={2.8}
                      />
                    </g>
                  )}

                  {/* 左侧扇形：起身了（仅启用久坐提醒时显示；单独启用时占满左侧整弧） */}
                  {showSit && (
                    <g
                      className={`${styles.sectorBtn} ${styles.sectorSit} ${sitDue ? styles.sectorDue : ''}`}
                      role="button"
                      tabIndex={0}
                      aria-label="起身了"
                      onKeyDown={(ev) => activateSectorByKey(ev, handleStandSector)}
                      onPointerDown={stopPointerPropagation}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        handleStandSector();
                      }}
                    >
                      <title>起身了</title>
                      <path
                        className={styles.sectorShape}
                        d={showWater ? SECTOR_PATH_BOTTOM_LEFT : SECTOR_PATH_LEFT_FULL}
                      />
                      <PersonSitting
                        className={styles.sectorIcon}
                        x={showWater ? 34.2 : 30.22}
                        y={showWater ? 113.0 : 91.5}
                        width={showWater ? 16.32 : 17.28}
                        height={showWater ? 16.32 : 17.28}
                        strokeWidth={2.8}
                      />
                    </g>
                  )}

                  {/* 右侧扇形：详情（饮水或久坐至少开启一项时显示） */}
                  <g
                    className={`${styles.sectorBtn} ${styles.sectorDetail}`}
                    role="button"
                    tabIndex={0}
                    aria-label="详情"
                    onKeyDown={(ev) => activateSectorByKey(ev, () => setExpView('detail'))}
                    onPointerDown={stopPointerPropagation}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setExpView('detail');
                    }}
                  >
                    <title>详情</title>
                    <path className={styles.sectorShape} d={SECTOR_PATH_RIGHT_FULL} />
                    <AlignLeft
                      className={styles.sectorIcon}
                      x={152.5}
                      y={91.5}
                      width={17.28}
                      height={17.28}
                      strokeWidth={2.8}
                    />
                  </g>
                </svg>
              )}

              <button
                type="button"
                className={styles.btnToggle}
                disabled={punchCooling || !state.authenticated}
                aria-label={toggleAriaLabel}
                title={toggleAriaLabel}
                onPointerDown={stopPointerPropagation}
                onClick={(ev) => {
                  ev.stopPropagation();
                  void triggerPunch();
                }}
              >
                {renderToggleIcon()}
              </button>

              <button
                type="button"
                className={styles.btnRoundBottom}
                aria-label="收起浮窗"
                title="收起"
                onPointerDown={stopPointerPropagation}
                onClick={(ev) => {
                  ev.stopPropagation();
                  requestCollapse();
                }}
              >
                <X size={14} strokeWidth={2.4} />
              </button>
            </div>

            {/* 详情视图 */}
            {showDetail && (
              <div className={`${styles.expView} ${styles.expDetail}`}>
                {showBothDetails ? (
                  <div
                    className={styles.detailTabs}
                    data-tab={effectiveDetailTab}
                    role="tablist"
                    aria-label="健康提醒详情"
                  >
                    <span className={styles.detailTabSlider} aria-hidden="true" />
                    <button
                      type="button"
                      className={styles.detailTab}
                      role="tab"
                      aria-selected={effectiveDetailTab === 'water'}
                      onPointerDown={stopPointerPropagation}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setDetailTab('water');
                      }}
                    >
                      饮水
                    </button>
                    <button
                      type="button"
                      className={styles.detailTab}
                      role="tab"
                      aria-selected={effectiveDetailTab === 'sit'}
                      onPointerDown={stopPointerPropagation}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setDetailTab('sit');
                      }}
                    >
                      久坐
                    </button>
                  </div>
                ) : (
                  <div className={styles.detailSingleTitle}>{singleDetailTitle}</div>
                )}

                {renderDetailBody()}

                <button
                  type="button"
                  className={styles.btnRoundBottom}
                  aria-label="返回"
                  title="返回"
                  onPointerDown={stopPointerPropagation}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    setExpView('main');
                  }}
                >
                  <ChevronLeft size={14} strokeWidth={2.4} />
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
