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
export function FloatingBallPage(): JSX.Element {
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

  /** 向主进程同步透明区点击穿透状态（渲染侧去重）。 */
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

  // 动态圆形点击穿透与 Hover 判定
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

  // Esc 快捷键：详情态先返回主视图，主视图再平滑收起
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

  // 视觉模式切换（如提醒弹出/消失或展开收起）时按当前指针坐标复评命中圆半径，避免静止鼠标点击穿透
  useEffect(() => {
    if (isDraggingRef.current) return;
    const lastPtr = lastPointerRef.current;
    if (lastPtr) {
      evaluatePointerRef.current(lastPtr.x, lastPtr.y);
    }
  }, [mode, dockEdge, tucked, isDragging]);

  // 饮水/久坐开关变动时自动收敛详情视图与当前激活页签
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

  /** 直接在固定 264×264 画布内平滑展开至 236px 大圆（零窗口 resize 频闪）。 */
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

  /** 直接在固定 264×264 画布内平滑收起大圆（零窗口 resize 频闪）。 */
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

  /** 在 236px 大圆顶部副指标行短暂显示健康或打卡操作回执。 */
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

  /** 展示 106px 提醒接管层短暂绿色对钩回执。 */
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

  /** 提交按钮显示的签到或签退动作，并在展开态副标题显示回执。 */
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
    flashSubToast(result.ok ? 'success' : 'error', result.message ?? (result.ok ? '打卡成功' : '打卡失败'));
  };

  /** 超时提醒打开大圆，饮水与久坐提醒确认后记录并显示回执。 */
  const handleConfirmAlert = () => {
    if (alertAck || !activeAlert) return;
    if (activeAlert === 'checkout') {
      requestExpand();
      return;
    }
    void getOrbitClient().floating.completeHealthAction(activeAlert);
    showAlertAck(activeAlert, activeAlert === 'water' ? '已喝水' : '已起身');
  };

  /** 关闭当前 106px 提醒接管层（喝水/久坐不重置计时，即将超时本会话静默）。 */
  const handleDismissAlert = () => {
    if (alertAck || !activeAlert) return;
    void getOrbitClient().floating.dismissAlert(activeAlert);
  };

  /** 展开主视图左上扇形：手动记录喝一口并闪现回执。 */
  const handleDrinkSector = () => {
    const nextMl = health.waterMl + health.waterCupMl;
    void getOrbitClient().floating.completeHealthAction('water');
    flashSubToast('water', `已喝水 · ${formatLiters(nextMl)}/${formatLiters(health.waterGoalMl)}L`);
  };

  /** 展开主视图左下扇形：手动记录起身了并闪现回执。 */
  const handleStandSector = () => {
    const nextCount = health.standCount + 1;
    void getOrbitClient().floating.completeHealthAction('sit');
    flashSubToast('sit', `已起身 · 今日第 ${nextCount} 次`);
  };

  /** 阻止内部按钮 pointerdown 触发容器拖拽。 */
  const stopPointerPropagation = (ev: ReactPointerEvent) => {
    ev.stopPropagation();
  };

  const outerProgressRatio = mode === 'alert' ? 1 : sessionRatio;
  const outerOffset = (100 * (1 - outerProgressRatio)).toFixed(3);
  const innerOffset = (100 * (1 - weekRatio)).toFixed(3);
  const hmsText = formatClockDuration(liveElapsed);
  const hmText = formatShortHM(liveElapsed);

  /** 渲染 236px 主视图顶部副指标行（回执 > 即将超时 > 待办 > 默认双环指标）。 */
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
            <span>即将超时 · 请尽快签退</span>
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

  /** 渲染 236px 详情视图中部左右滑动双面板（喝水 / 久坐）。 */
  const renderDetailBody = (): JSX.Element => {
    const currentL = formatLiters(health.waterMl);
    const goalL = formatLiters(health.waterGoalMl);
    const ratio = health.waterGoalMl > 0 ? Math.max(0, health.waterMl / health.waterGoalMl) : 0;
    const pct = Math.round(ratio * 100);
    const filledPips = Math.min(8, Math.round(ratio * 8));
    const remainWaterMin = Math.ceil(Math.max(0, health.waterIntervalSec - health.waterElapsedSec) / 60);

    let remindWaterText = `${remainWaterMin} 分钟后提醒`;
    if (waterGoalReached) {
      remindWaterText = '今日饮水量已达标';
    } else if (!health.waterEnabled) {
      remindWaterText = '喝水提醒已关闭';
    } else if (waterDue) {
      remindWaterText = '已到喝水时间';
    } else if (!state.checkedIn) {
      remindWaterText = `已暂停 · 剩 ${remainWaterMin} 分钟`;
    }

    const remainSitMin = Math.ceil(Math.max(0, health.sitIntervalSec - health.sitElapsedSec) / 60);
    let remindSitText = `${remainSitMin} 分钟后提醒`;
    if (!health.sitEnabled) {
      remindSitText = '久坐提醒已关闭';
    } else if (sitDue) {
      remindSitText = '该起身了';
    } else if (!state.checkedIn) {
      remindSitText = `已暂停 · 剩 ${remainSitMin} 分钟`;
    }

    const sitElapsedMin = Math.floor(Math.max(0, health.sitElapsedSec) / 60);
    const sitElapsedLabel = `已坐了 ${sitElapsedMin} 分钟`;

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

  /** 渲染正中心签到 / 签退按钮图标。 */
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
  const dragController = dragControllerRef.current;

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
