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
import { useFloatingBallPagePart2 } from './indexFloatingBallPagePart2';
import { SECTOR_PATH_TOP_LEFT, SECTOR_PATH_BOTTOM_LEFT, SECTOR_PATH_LEFT_FULL, SECTOR_PATH_RIGHT_FULL, activateSectorByKey, resolveAlertPromptText, resolveHoverStatusText } from './floatingBallShared';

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
