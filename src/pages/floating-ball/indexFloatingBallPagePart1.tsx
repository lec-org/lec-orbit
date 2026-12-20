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

export function useFloatingBallPagePart1() {
  const [state, setState] = useState<FloatingBallState>(createInitialFloatingState);
  const [tickDelta, setTickDelta] = useState(0);
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    window.matchMedia('(prefers-color-scheme: dark)').matches,
  );
  const [hovered, setHovered] = useState(false);
  const [tuckReady, setTuckReady] = useState(false);
  const [dragOffset, setDragOffset] = useState<FloatingScreenPoint | null>(null);
  const dockEdge = state.autoHide === false ? null : state.dockEdge ?? null;
  const isDragging = dragOffset !== null;
  const previousEdge = useRef(dockEdge);
  useLayoutEffect(() => {
    previousEdge.current = dockEdge;
  }, [dockEdge]);
  const [visualExpanded, setVisualExpanded] = useState(false);
  const [expView, setExpView] = useState<ExpandedView>('main');
  const [detailTab, setDetailTab] = useState<DetailTab>('water');
  const [alertAck, setAlertAck] = useState<AlertAckState | null>(null);
  const [subToast, setSubToast] = useState<SubToastState | null>(null);
  const [punchCooling, setPunchCooling] = useState(false);
  const dragControllerRef = useRef<FloatingDragController | null>(null);
  const ballRef = useRef<HTMLDivElement>(null);
  const dragVisualOffsetRef = useRef({ x: 0, y: 0 });
  const awaitingSnapRef = useRef(false);
  const isDraggingRef = useRef(false);
  const ignoreMouseRef = useRef<boolean | null>(null);
  const expandActionRef = useRef<() => void>(() => {});
  const collapseActionRef = useRef<() => void>(() => {});
  const visualRef = useRef<FloatingVisualState>({ dockEdge, mode: 'idle', hovered: false, tucked: false });
  const hoveredRef = useRef(false);
  const prevExpandedRef = useRef(false);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const evaluatePointerRef = useRef<(clientX: number, clientY: number) => void>(() => {});
  const liveStateRef = useRef({ checkedIn: false, liveElapsed: 0 });
  const punchPendingRef = useRef(false);
  const mountedRef = useRef(true);
  const lastDragEndAtRef = useRef(0);
  const lastExpandToggleAtRef = useRef(0);
  const lastPunchAtRef = useRef(0);
  const alertAckTimerRef = useRef<number | null>(null);
  const subToastTimerRef = useRef<number | null>(null);
  const coolTimerRef = useRef<number | null>(null);
  const syncIgnoreMouse = (ignore: boolean) => {
    if (ignoreMouseRef.current === ignore) return;
    ignoreMouseRef.current = ignore;
    void getOrbitClient().floating.setIgnoreMouseEvents?.(ignore);
  };
  if (!dragControllerRef.current) {
    dragControllerRef.current = createFloatingDragController({
      thresholdPx: DRAG_THRESHOLD_PX,
      startDrag: (point) => {
        // 若在探出过渡中按下，冻结当前合成层位置，而非动画终点。
        let offset = getFloatingVisualOffset(visualRef.current);
        const transform = ballRef.current && window.getComputedStyle(ballRef.current).transform;
        if (transform && transform !== 'none' && typeof DOMMatrixReadOnly !== 'undefined') {
          const matrix = new DOMMatrixReadOnly(transform);
          offset = { x: matrix.m41, y: matrix.m42 };
        }
        dragVisualOffsetRef.current = offset;
        awaitingSnapRef.current = false;
        setDragOffset(offset);
        isDraggingRef.current = true;
        syncIgnoreMouse(false);
        void getOrbitClient().floating.startDrag(point);
      },
      dragMove: (point) => {
        void getOrbitClient().floating.dragMove(point);
      },
      endDrag: (commit, point) => {
        isDraggingRef.current = false;
        const offset = dragVisualOffsetRef.current;
        const result = getOrbitClient().floating.endDrag(commit, point, offset);
        if (!commit) {
          // 异常中断的拖拽会紧接着调用 snapToEdge，延后到 snapToEdge 落位后再释放视觉偏移
          if (!awaitingSnapRef.current) setDragOffset(null);
          return;
        }
        awaitingSnapRef.current = false;
        // 等待主进程落位，旧请求返回时不能清除新一轮拖拽的偏移。
        void Promise.resolve(result).finally(() => {
          if (mountedRef.current && offset === dragVisualOffsetRef.current) setDragOffset(null);
        });
      },
      snapToEdge: () => {
        awaitingSnapRef.current = false;
        const offset = dragVisualOffsetRef.current;
        const result = getOrbitClient().floating.snapToEdge(offset);
        void Promise.resolve(result).finally(() => {
          if (mountedRef.current && offset === dragVisualOffsetRef.current) setDragOffset(null);
        });
      },
      onDragEnd: () => {
        // 窗口即将换锚点，旧画布坐标不能用于落位后的悬停判定。
        awaitingSnapRef.current = true;
        lastPointerRef.current = null;
        hoveredRef.current = false;
        setHovered(false);
        syncIgnoreMouse(true);
        lastDragEndAtRef.current = Date.now();
      },
      onToggleExpand: () => {
        expandActionRef.current();
      },
    });
  }
  useEffect(() => {
    mountedRef.current = true;
    document.documentElement.classList.add('orbit-floating-transparent');
    document.body.classList.add('orbit-floating-transparent');

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onThemeMedia = (ev: MediaQueryListEvent) => setSystemDark(ev.matches);
    media.addEventListener('change', onThemeMedia);

    const orbit = getOrbitClient();
    void orbit.floating.getState().then((initial) => {
      prevExpandedRef.current = initial.expanded;
      setState(initial);
      setTickDelta(0);
      setVisualExpanded(initial.expanded);
    });
    const offState = orbit.floating.onStateChanged((next) => {
      if (!isDraggingRef.current && (next.dockEdge ?? null) !== visualRef.current.dockEdge) {
        setDragOffset(null);
      }
      const wasExpanded = prevExpandedRef.current;
      prevExpandedRef.current = next.expanded;
      const prevLive = liveStateRef.current;
      const nextTickDelta =
        next.checkedIn && prevLive.checkedIn && prevLive.liveElapsed - next.elapsedSeconds === 1
          ? 1
          : 0;
      setState(next);
      setTickDelta(nextTickDelta);
      setVisualExpanded(next.expanded);
      // 仅在真正从展开态收起时重置视图与悬停；常规状态推送（如每分钟健康计时同步）保留当前悬停与可点击态
      if (wasExpanded && !next.expanded) {
        setExpView('main');
        setHovered(false);
        hoveredRef.current = false;
        if (!isDraggingRef.current && !lastPointerRef.current) syncIgnoreMouse(true);
      }
    });
    return () => {
      mountedRef.current = false;
      media.removeEventListener('change', onThemeMedia);
      offState();
      dragControllerRef.current?.dispose();
      if (alertAckTimerRef.current !== null) window.clearTimeout(alertAckTimerRef.current);
      if (subToastTimerRef.current !== null) window.clearTimeout(subToastTimerRef.current);
      if (coolTimerRef.current !== null) window.clearTimeout(coolTimerRef.current);
      document.documentElement.classList.remove('orbit-floating-transparent');
      document.body.classList.remove('orbit-floating-transparent');
    };
  }, []);
  useEffect(() => {
    if (!state.checkedIn) return;
    const timer = window.setInterval(() => setTickDelta((d) => d + 1), 1000);
    return () => window.clearInterval(timer);
  }, [state.checkedIn]);
  useEffect(() => {
    const evaluatePointer = (clientX: number, clientY: number) => {
      lastPointerRef.current = { x: clientX, y: clientY };
      if (isDraggingRef.current) {
        syncIgnoreMouse(false);
        return;
      }
      const currentMode = visualRef.current.mode;
      const inside = isPointerInsideFloatingHitArea({
        ...visualRef.current,
        hovered: hoveredRef.current,
        clientX, clientY,
        canvasWidth: window.innerWidth,
        canvasHeight: window.innerHeight,
      });
      syncIgnoreMouse(!inside);
      if (currentMode === 'idle') {
        if (hoveredRef.current !== inside) {
          hoveredRef.current = inside;
          setHovered(inside);
        }
      } else if (hoveredRef.current) {
        hoveredRef.current = false;
        setHovered(false);
      }
    };
    evaluatePointerRef.current = evaluatePointer;

    const onPointerMoveWindow = (ev: PointerEvent) => {
      evaluatePointer(ev.clientX, ev.clientY);
    };
    const onMouseMoveWindow = (ev: MouseEvent) => {
      evaluatePointer(ev.clientX, ev.clientY);
    };
    const onDocLeave = () => {
      lastPointerRef.current = null;
      if (isDraggingRef.current) return;
      if (hoveredRef.current) {
        hoveredRef.current = false;
        setHovered(false);
      }
      syncIgnoreMouse(true);
    };

    window.addEventListener('pointermove', onPointerMoveWindow);
    window.addEventListener('mousemove', onMouseMoveWindow);
    document.documentElement.addEventListener('mouseleave', onDocLeave);
    return () => {
      window.removeEventListener('pointermove', onPointerMoveWindow);
      window.removeEventListener('mousemove', onMouseMoveWindow);
      document.documentElement.removeEventListener('mouseleave', onDocLeave);
    };
  }, []);
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !visualExpanded) return;
      if (expView === 'detail') {
        setExpView('main');
      } else {
        collapseActionRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visualExpanded, expView]);
  const liveElapsed = state.checkedIn ? state.elapsedSeconds + tickDelta : state.elapsedSeconds;
  liveStateRef.current = { checkedIn: state.checkedIn, liveElapsed };
  const liveWeek = state.weekSeconds == null
    ? undefined : state.weekSeconds + (state.checkedIn ? tickDelta : 0);
  const weekTarget = state.weekTargetSeconds || DEFAULT_WEEK_TARGET_SECONDS;
  const sessionRatio = floatingProgress(liveElapsed, MAX_SESSION_SECONDS);
  const weekRatio = liveWeek === undefined ? 0 : floatingProgress(liveWeek, weekTarget);
  const sessionTone = resolveSessionTone(liveElapsed);
  const weekDone = weekRatio >= 1;
  const health = state.health;
  const showWater = health.waterEnabled;
  const showSit = health.sitEnabled;
  const showDetail = showWater || showSit;
  const showBothDetails = showWater && showSit;
  let effectiveDetailTab: DetailTab = detailTab;
  if (showWater && !showSit) {
    effectiveDetailTab = 'water';
  } else if (!showWater && showSit) {
    effectiveDetailTab = 'sit';
  }
  const waterGoalReached = health.waterGoalMl > 0 && health.waterMl >= health.waterGoalMl;
  const waterDue =
    showWater && !waterGoalReached && health.waterElapsedSec >= health.waterIntervalSec;
  const sitDue = showSit && health.sitElapsedSec >= health.sitIntervalSec;
  const checkoutDue =
    state.checkedIn &&
    !health.checkoutAlertDismissed &&
    (health.checkoutAlertActive || liveElapsed >= CHECKOUT_URGENT_SECONDS);
  const activeAlert = resolveActiveAlertKind(state.checkedIn, liveElapsed, health);
  const hasAlertSurface = Boolean(alertAck || activeAlert);
  let mode: BallVisualMode = 'idle';
  if (visualExpanded) {
    mode = 'expanded';
  } else if (hasAlertSurface) {
    mode = 'alert';
  }
  const canTuck = Boolean(dockEdge) && mode === 'idle' && !hovered && !isDragging;
  const tucked = canTuck && tuckReady;
  visualRef.current = { dockEdge, mode, hovered, tucked };
  const visualOffset = dragOffset ?? getFloatingVisualOffset(visualRef.current);
  useEffect(() => {
    if (!canTuck) {
      setTuckReady(false);
      return;
    }
    const timer = window.setTimeout(() => setTuckReady(true), DOCK_TUCK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [canTuck, dockEdge]);
  useEffect(() => {
    void getOrbitClient().floating.setTucked?.(tucked);
  }, [tucked]);
  useEffect(() => {
    if (isDraggingRef.current) return;
    const lastPtr = lastPointerRef.current;
    if (lastPtr) {
      evaluatePointerRef.current(lastPtr.x, lastPtr.y);
    }
  }, [mode, dockEdge, tucked, isDragging]);
  useEffect(() => {
    if (!showDetail) {
      setExpView('main');
    } else if (!showWater && detailTab === 'water') {
      setDetailTab('sit');
    } else if (!showSit && detailTab === 'sit') {
      setDetailTab('water');
    }
  }, [showDetail, showWater, showSit, detailTab]);
  const currentAlertKind: FloatingAlertKind = alertAck?.kind ?? activeAlert ?? 'water';
  const surfaceScheme = resolveSurfaceScheme(state.theme, systemDark);
  const effectiveBallTheme = resolveEffectiveBallTheme(state.ballTheme, surfaceScheme);
  const companionActive = mode === 'idle' && !hovered && !tucked && state.visual === 'companion';
  const isWithinPostDragGuard = () => Date.now() - lastDragEndAtRef.current < POST_DRAG_GUARD_MS;
  const requestExpand = () => {
    const now = Date.now();
    if (isWithinPostDragGuard()) return;
    if (now - lastExpandToggleAtRef.current < EXPAND_THROTTLE_MS) return;
    if (visualExpanded) return;
    lastExpandToggleAtRef.current = now;
    prevExpandedRef.current = true;
    setExpView('main');
    setVisualExpanded(true);
    void getOrbitClient().floating.setExpanded(true);
  };
  const requestCollapse = () => {
    if (!visualExpanded) return;
    prevExpandedRef.current = false;
    setExpView('main');
    setVisualExpanded(false);
    setHovered(false);
    hoveredRef.current = false;
    syncIgnoreMouse(true);
    void getOrbitClient().floating.setExpanded(false);
  };
  expandActionRef.current = requestExpand;
  collapseActionRef.current = requestCollapse;
  const flashSubToast = (kind: SubToastState['kind'], text: string) => {
    if (subToastTimerRef.current !== null) {
      window.clearTimeout(subToastTimerRef.current);
    }
    setSubToast({ kind, text });
    subToastTimerRef.current = window.setTimeout(() => {
      subToastTimerRef.current = null;
      setSubToast(null);
    }, kind === 'error' ? 5000 : kind === 'success' ? 3000 : SUB_TOAST_DURATION_MS);
  };
  const showAlertAck = (kind: FloatingAlertKind, text: string) => {
    setAlertAck({ kind, text });
    if (alertAckTimerRef.current !== null) {
      window.clearTimeout(alertAckTimerRef.current);
    }
    alertAckTimerRef.current = window.setTimeout(() => {
      alertAckTimerRef.current = null;
      setAlertAck(null);
    }, ALERT_ACK_DURATION_MS);
  };
  const triggerPunch = async () => {
    const now = Date.now();
    if (isWithinPostDragGuard() || !state.authenticated || punchPendingRef.current ||
        now - lastPunchAtRef.current < PUNCH_COOLDOWN_MS) return;

    const action = state.checkedIn ? 'checkOut' : 'checkIn';
    lastPunchAtRef.current = now;
    punchPendingRef.current = true;
    setPunchCooling(true);
    coolTimerRef.current = window.setTimeout(() => {
      coolTimerRef.current = null;
      if (!punchPendingRef.current) setPunchCooling(false);
    }, PUNCH_COOLDOWN_MS);

    const result = await getOrbitClient().floating.submitPunch(action).catch(() => ({
      ok: false,
      message: '暂未确认考勤结果，再操作时会先核对状态。',
    }));
    punchPendingRef.current = false;
    if (!mountedRef.current) return;
    if (!result.ok && coolTimerRef.current !== null) {
      window.clearTimeout(coolTimerRef.current);
      coolTimerRef.current = null;
      lastPunchAtRef.current = 0;
    }
    if (coolTimerRef.current === null) setPunchCooling(false);
    flashSubToast(result.ok ? 'success' : 'error', result.message ?? (result.ok ? '考勤操作完成' : '考勤操作失败'));
  };
  const handleConfirmAlert = () => {
    if (alertAck || !activeAlert) return;
    if (activeAlert === 'checkout') {
      requestExpand();
      return;
    }
    void getOrbitClient().floating.completeHealthAction(activeAlert);
    showAlertAck(activeAlert, activeAlert === 'water' ? '已喝水' : '已起身');
  };
  const handleDismissAlert = () => {
    if (alertAck || !activeAlert) return;
    void getOrbitClient().floating.dismissAlert(activeAlert);
  };
  const handleDrinkSector = () => {
    const nextMl = health.waterMl + health.waterCupMl;
    void getOrbitClient().floating.completeHealthAction('water');
    flashSubToast('water', `已喝水 · ${formatLiters(nextMl)}/${formatLiters(health.waterGoalMl)}L`);
  };
  const handleStandSector = () => {
    const nextCount = health.standCount + 1;
    void getOrbitClient().floating.completeHealthAction('sit');
    flashSubToast('sit', `已起身 · 今日第 ${nextCount} 次`);
  };
  const stopPointerPropagation = (ev: ReactPointerEvent) => {
    ev.stopPropagation();
  };
  const outerProgressRatio = mode === 'alert' ? 1 : sessionRatio;
  const outerOffset = (100 * (1 - outerProgressRatio)).toFixed(3);
  const innerOffset = (100 * (1 - weekRatio)).toFixed(3);
  const hmsText = formatClockDuration(liveElapsed);
  const hmText = formatShortHM(liveElapsed);
  return { state, setState, tickDelta, setTickDelta, systemDark, setSystemDark, hovered, setHovered, tuckReady, setTuckReady, dragOffset, setDragOffset, dockEdge, isDragging, previousEdge, visualExpanded, setVisualExpanded, expView, setExpView, detailTab, setDetailTab, alertAck, setAlertAck, subToast, setSubToast, punchCooling, setPunchCooling, dragControllerRef, ballRef, dragVisualOffsetRef, awaitingSnapRef, isDraggingRef, ignoreMouseRef, expandActionRef, collapseActionRef, visualRef, hoveredRef, prevExpandedRef, lastPointerRef, evaluatePointerRef, liveStateRef, punchPendingRef, mountedRef, lastDragEndAtRef, lastExpandToggleAtRef, lastPunchAtRef, alertAckTimerRef, subToastTimerRef, coolTimerRef, syncIgnoreMouse, liveElapsed, liveWeek, weekTarget, sessionRatio, weekRatio, sessionTone, weekDone, health, showWater, showSit, showDetail, showBothDetails, effectiveDetailTab, waterGoalReached, waterDue, sitDue, checkoutDue, activeAlert, hasAlertSurface, mode, canTuck, tucked, visualOffset, currentAlertKind, surfaceScheme, effectiveBallTheme, companionActive, isWithinPostDragGuard, requestExpand, requestCollapse, flashSubToast, showAlertAck, triggerPunch, handleConfirmAlert, handleDismissAlert, handleDrinkSector, handleStandSector, stopPointerPropagation, outerProgressRatio, outerOffset, innerOffset, hmsText, hmText };
}
