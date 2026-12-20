import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { FloatingBallDockEdge } from '../src/shared/ipc';
import { punchClockSummary } from '../src/shared/punch';
import {
  FLOATING_BALL_CANVAS_SIZE,
  FLOATING_BALL_COLLAPSED_SIZE,
  FLOATING_BALL_COMPACT_EDGE_BLEED,
  FLOATING_BALL_EXPAND_ANIMATION_MS,
  FLOATING_BALL_EXPANDED_EDGE_BLEED,
  FLOATING_BALL_EXPANDED_SIZE,
  clampFloatingBoundsToWorkArea,
  computeFloatingDockedBounds,
  computeFloatingDragBounds,
  computeFloatingDragOffset,
  computeFloatingExpandedBounds,
  detectFloatingDockEdge,
  evaluateFloatingExpandEase,
  getFloatingBallTargetSize,
  hasFloatingBoundsDrift,
  interpolateFloatingBounds,
  resolveFloatingDisplayWorkArea,
  resolveSavedFloatingBallPosition,
  type FloatingDisplayInfo,
} from '../electron/windows/floatingBallGeometry';
import {
  createFloatingDragController,
  type FloatingPointerEventLike,
  type FloatingPointerTarget,
} from '../src/pages/floating-ball/floatingDragController';

interface MockBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface MockDisplay extends FloatingDisplayInfo {
  scaleFactor: number;
}

const DEFAULT_PRIMARY_DISPLAY: MockDisplay = {
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  scaleFactor: 1.25,
};

let mockDisplays: MockDisplay[] = [DEFAULT_PRIMARY_DISPLAY];
let getDisplayMatchingCalls = 0;
let mockSystemCursor = { x: 0, y: 0 };
let simulateWinDpiInflation = false;
let simulateInitialCreationDrift: ((rect: MockBounds) => MockBounds) | null = null;
let simulateNextSetBoundsDrift: ((rect: MockBounds) => MockBounds) | null = null;
let latestFloatingWin: FakeBrowserWindow | null = null;

class FakeWebContents extends EventEmitter {
  destroyed = false;
  sent: Array<{ channel: string; args: unknown[] }> = [];
  isDestroyed() { return this.destroyed; }
  send(channel: string, ...args: unknown[]) {
    this.sent.push({ channel, args });
  }
}

class FakeBrowserWindow extends EventEmitter {
  bounds: MockBounds;
  setBoundsHistory: MockBounds[] = [];
  destroyed = false;
  focusable = false;
  focused = false;
  skipTaskbar = true;
  windowType: string | undefined;
  webContents = new FakeWebContents();

  constructor(options: { x?: number; y?: number; width?: number; height?: number; skipTaskbar?: boolean; type?: string }) {
    super();
    this.skipTaskbar = options.skipTaskbar ?? false;
    this.windowType = options.type;
    const requested: MockBounds = {
      x: options.x ?? 0,
      y: options.y ?? 0,
      width: options.width ?? 172,
      height: options.height ?? 70,
    };
    const drift = simulateInitialCreationDrift;
    simulateInitialCreationDrift = null;
    this.bounds = drift ? drift(requested) : requested;
    latestFloatingWin = this;
  }

  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; }
  visible = false;
  hide() { this.visible = false; }
  showInactive() { this.visible = true; }
  setAlwaysOnTop() {}
  setVisibleOnAllWorkspaces() {}
  setFocusable(flag: boolean) {
    this.focusable = flag;
    // 模拟 Electron Windows 端 SetFocusable 内部调用 SetSkipTaskbar(!flag) 的副作用
    this.skipTaskbar = !flag;
  }
  setSkipTaskbar(flag: boolean) { this.skipTaskbar = flag; }
  focus() { this.focused = true; this.emit('focus'); }
  blur() { this.focused = false; }
  async loadURL() {}
  async loadFile() {}

  getBounds(): MockBounds {
    if (simulateWinDpiInflation) {
      // 模拟 Windows 125% DPI 下 getBounds 向上取整导致的 +1px 偏差
      return {
        x: this.bounds.x,
        y: this.bounds.y,
        width: this.bounds.width + 1,
        height: this.bounds.height + 1,
      };
    }
    return { ...this.bounds };
  }

  setBounds(next: MockBounds) {
    this.setBoundsHistory.push({ ...next });
    const drift = simulateNextSetBoundsDrift;
    simulateNextSetBoundsDrift = null;
    this.bounds = drift ? drift({ ...next }) : { ...next };
  }
}

mock.module('electron', () => ({
  app: { getPath: () => '.', isPackaged: false },
  BrowserWindow: FakeBrowserWindow,
  nativeTheme: { shouldUseDarkColors: false, themeSource: 'system' },
  powerMonitor: { on: () => undefined, removeListener: () => undefined },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString('utf8'),
  },
  net: { fetch: async () => new Response() },
  screen: {
    getPrimaryDisplay: () => mockDisplays[0] ?? DEFAULT_PRIMARY_DISPLAY,
    getAllDisplays: () => mockDisplays,
    getDisplayMatching: () => {
      // 故意记录调用并始终返回主屏，模拟 Windows 混 DPI 下 getDisplayMatching 误匹配主屏的缺陷
      getDisplayMatchingCalls += 1;
      return mockDisplays[0] ?? DEFAULT_PRIMARY_DISPLAY;
    },
    getCursorScreenPoint: () => ({ ...mockSystemCursor }),
  },
  shell: { openExternal: async () => undefined },
  session: {
    fromPartition: () => ({
      setPermissionCheckHandler: () => undefined,
      setPermissionRequestHandler: () => undefined,
      on: () => undefined,
    }),
  },
  WebContentsView: class {},
}));

const { FloatingBallController } = await import('../electron/windows/floatingBallController');

function createFloatingWindowManager(
  initialPos: { x: number; y: number } | undefined = { x: 100, y: 200 },
  options: {
    preserveInitialHistory?: boolean;
    floatingBallAutoHide?: boolean;
    floatingBallDockEdge?: FloatingBallDockEdge;
  } = {},
) {
  const savedConfigs: Array<Record<string, unknown>> = [];
  const config: Record<string, unknown> = {
    floatingBallEnabled: true,
    floatingBallPosition: initialPos,
    floatingBallAutoHide: options.floatingBallAutoHide,
    floatingBallDockEdge: options.floatingBallDockEdge,
    theme: 'light' as const,
  };
  const configStore = {
    get: () => config,
    update: (patch: Record<string, unknown>) => {
      savedConfigs.push(patch);
      Object.assign(config, patch);
      return config;
    },
  };
  const wm = new FloatingBallController(
    configStore as never, '', { htmlPath: 'index.html' }, () => null, () => false, () => 'system',
  );
  wm.ensureFloatingBallWindow();
  const win = latestFloatingWin!;
  if (!options.preserveInitialHistory) {
    win.setBoundsHistory.length = 0;
  }
  savedConfigs.length = 0;
  return { wm, win, savedConfigs, config };
}

function withWin32Platform<T>(fn: () => T): T {
  if (process.platform === 'win32') return fn();
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', {
    value: 'win32',
    configurable: true,
  });
  try {
    return fn();
  } finally {
    if (original) {
      Object.defineProperty(process, 'platform', original);
    }
  }
}

function makePointerEvent(
  overrides: Partial<FloatingPointerEventLike> = {},
): FloatingPointerEventLike {
  return {
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    button: 0,
    buttons: 1,
    screenX: 120,
    screenY: 220,
    currentTarget: null,
    ...overrides,
  };
}

function createFakeTarget(): FloatingPointerTarget & { captured: Set<number> } {
  const captured = new Set<number>();
  return {
    captured,
    setPointerCapture: (id) => { captured.add(id); },
    hasPointerCapture: (id) => captured.has(id),
    releasePointerCapture: (id) => { captured.delete(id); },
  };
}

describe('打卡悬浮窗 DPI 固定尺寸与几何计算', () => {
  it('以 58px 球外沿判定 24px 阈值，角落取最近边且不吸附底边', () => {
    const area = DEFAULT_PRIMARY_DISPLAY.workArea;
    expect(detectFloatingDockEdge({ x: -79, y: 100 }, area)).toBe('left');
    expect(detectFloatingDockEdge({ x: 1735, y: 100 }, area)).toBe('right');
    expect(detectFloatingDockEdge({ x: 100, y: -79 }, area)).toBe('top');
    expect(detectFloatingDockEdge({ x: -78, y: -78 }, area)).toBeNull();
    expect(detectFloatingDockEdge({ x: 1734, y: 100 }, area)).toBeNull();
    expect(detectFloatingDockEdge({ x: -110, y: -120 }, area)).toBe('top');
    expect(detectFloatingDockEdge({ x: 1800, y: -120 }, area)).toBe('right');
    expect(detectFloatingDockEdge({ x: 500, y: 970 }, area)).toBeNull();
  });

  for (const [edge, along, atLimit, beyond] of [
    ['left', { x: -68, y: 300 }, { x: -55, y: 300 }, { x: -54, y: 300 }],
    ['right', { x: 1724, y: 300 }, { x: 1711, y: 300 }, { x: 1710, y: 300 }],
    ['top', { x: 300, y: -68 }, { x: 300, y: -55 }, { x: 300, y: -54 }],
  ] as const) {
    it(`${edge} 仅在当前贴边时按探出球判定：沿边或向内 13px 保留，14px 解绑`, () => {
      const area = DEFAULT_PRIMARY_DISPLAY.workArea;
      expect(detectFloatingDockEdge(along, area)).toBeNull();
      expect(detectFloatingDockEdge(along, area, undefined, edge === 'top' ? 'left' : 'top')).toBeNull();
      expect(detectFloatingDockEdge(along, area, undefined, edge)).toBe(edge);
      expect(detectFloatingDockEdge(atLimit, area, undefined, edge)).toBe(edge);
      expect(detectFloatingDockEdge(beyond, area, undefined, edge)).toBeNull();
    });
  }

  it('负坐标工作区：贴边轴无溢出，沿边轴仅允许透明区越界', () => {
    const area = { x: -1920, y: -360, width: 1920, height: 1040 };
    for (const [edge, x, y] of [
      ['left', -1920, -446], ['right', -264, -446], ['top', -2006, -360],
    ] as const) {
      expect(computeFloatingDockedBounds({ x: -2200, y: -700 }, edge, area))
        .toEqual({ x, y, ...FLOATING_BALL_CANVAS_SIZE });
    }
  });

  it('连续拖拽 100 帧始终保持常量目标尺寸，零尺寸膨胀且光标偏移精确锁定', () => {
    const startWin = { x: 400, y: 300 };
    const startCursor = { x: 458, y: 334 };
    const offset = computeFloatingDragOffset(startCursor, startWin);
    expect(offset).toEqual({ offsetX: 58, offsetY: 34 });

    for (let i = 1; i <= 100; i++) {
      const next = computeFloatingDragBounds(
        { x: startCursor.x + i * 3.5, y: startCursor.y + i * 2.2 },
        offset,
        false,
      );
      expect(next.width).toBe(FLOATING_BALL_COLLAPSED_SIZE.width);
      expect(next.height).toBe(FLOATING_BALL_COLLAPSED_SIZE.height);
      expect(next.x).toBe(Math.round(startWin.x + i * 3.5));
      expect(next.y).toBe(Math.round(startWin.y + i * 2.2));
    }

    const expanded = computeFloatingDragBounds({ x: 800, y: 500 }, offset, true);
    expect(expanded.width).toBe(FLOATING_BALL_EXPANDED_SIZE.width);
    expect(expanded.height).toBe(FLOATING_BALL_EXPANDED_SIZE.height);
  });

  it('边界裁剪支持负坐标副屏并按常量尺寸防止甩出可视区', () => {
    const primary = { x: 0, y: 0, width: 2048, height: 1104 };
    const { width, height } = FLOATING_BALL_CANVAS_SIZE;
    const bleed = FLOATING_BALL_COMPACT_EDGE_BLEED;
    expect(clampFloatingBoundsToWorkArea({ x: -300, y: -200 }, false, primary)).toEqual({
      x: -bleed,
      y: -bleed,
      width,
      height,
    });
    expect(clampFloatingBoundsToWorkArea({ x: 2500, y: 1500 }, false, primary)).toEqual({
      x: 2048 - width + bleed,
      y: 1104 - height + bleed,
      width,
      height,
    });

    const leftMonitor = { x: -1920, y: 0, width: 1920, height: 1040 };
    expect(clampFloatingBoundsToWorkArea({ x: -2400, y: 300 }, false, leftMonitor)).toEqual({
      x: -1920 - bleed,
      y: 300,
      width,
      height,
    });
  });

  it('展开与收起保持固定 264×264 画布尺寸零 resize，仅在靠边越界时向工作区内侧平移', () => {
    const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
    const canvas = FLOATING_BALL_CANVAS_SIZE;

    // 居中区域展开坐标完全不变，零 setBounds 抖动
    const expandedMid = computeFloatingExpandedBounds({ x: 900, y: 400 }, true, workArea);
    expect(expandedMid).toEqual({
      x: 900,
      y: 400,
      width: canvas.width,
      height: canvas.height,
    });

    // 常态贴左边缘越界（x=-60）展开时仅向内平移至 -4，尺寸保持 264×264
    const expandedLeft = computeFloatingExpandedBounds({ x: -60, y: 200 }, true, workArea);
    expect(expandedLeft).toEqual({
      x: -FLOATING_BALL_EXPANDED_EDGE_BLEED,
      y: 200,
      width: canvas.width,
      height: canvas.height,
    });
    expect(getFloatingBallTargetSize(false)).toEqual(FLOATING_BALL_CANVAS_SIZE);
    expect(getFloatingBallTargetSize(true)).toEqual(FLOATING_BALL_CANVAS_SIZE);
  });

  it('纯 DIP 多显示器解析：底对齐/顶对齐更高扩展屏、任务栏重叠、越过顶部边缘及负坐标副屏均准确归属', () => {
    const primary: FloatingDisplayInfo = {
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      workArea: { x: 0, y: 0, width: 1280, height: 680 },
    };
    const rightTallerBottomAligned: FloatingDisplayInfo = {
      bounds: { x: 1280, y: -360, width: 1920, height: 1080 },
      workArea: { x: 1280, y: -360, width: 1920, height: 1040 },
    };
    const displays = [primary, rightTallerBottomAligned];

    // 位于扩展屏高于主屏顶部 y=0 的区域 -> 归属扩展屏 workArea
    expect(
      resolveFloatingDisplayWorkArea(
        { x: 1800, y: -250, width: 172, height: 70 },
        displays,
        primary.workArea,
      ),
    ).toEqual(rightTallerBottomAligned.workArea);

    // 拖出扩展屏顶部边界之外（与任何显示器均无交集）-> 按中心就近归属扩展屏，不回退主屏
    expect(
      resolveFloatingDisplayWorkArea(
        { x: 1800, y: -450, width: 172, height: 70 },
        displays,
        primary.workArea,
      ),
    ).toEqual(rightTallerBottomAligned.workArea);

    // 位于扩展屏任务栏区（仅与 bounds 相交、不与 workArea 相交）-> 仍归属扩展屏 workArea
    expect(
      resolveFloatingDisplayWorkArea(
        { x: 1800, y: 695, width: 172, height: 70 },
        displays,
        primary.workArea,
      ),
    ).toEqual(rightTallerBottomAligned.workArea);

    // 顶对齐更高扩展屏（底部超出主屏 720 高度）-> 归属扩展屏 workArea
    const rightTallerTopAligned: FloatingDisplayInfo = {
      bounds: { x: 1280, y: 0, width: 1920, height: 1080 },
      workArea: { x: 1280, y: 0, width: 1920, height: 1040 },
    };
    expect(
      resolveFloatingDisplayWorkArea(
        { x: 1800, y: 950, width: 172, height: 70 },
        [primary, rightTallerTopAligned],
        primary.workArea,
      ),
    ).toEqual(rightTallerTopAligned.workArea);

    // 左侧副屏与上方副屏均按纯 DIP 坐标命中对应副屏
    const leftDisplay: FloatingDisplayInfo = {
      bounds: { x: -1920, y: -200, width: 1920, height: 1080 },
      workArea: { x: -1920, y: -200, width: 1920, height: 1040 },
    };
    const topDisplay: FloatingDisplayInfo = {
      bounds: { x: 0, y: -1080, width: 1920, height: 1080 },
      workArea: { x: 0, y: -1080, width: 1920, height: 1040 },
    };
    expect(
      resolveFloatingDisplayWorkArea(
        { x: -900, y: -150, width: 172, height: 70 },
        [primary, leftDisplay, topDisplay],
        primary.workArea,
      ),
    ).toEqual(leftDisplay.workArea);
    expect(
      resolveFloatingDisplayWorkArea(
        { x: 600, y: -800, width: 172, height: 70 },
        [primary, leftDisplay, topDisplay],
        primary.workArea,
      ),
    ).toEqual(topDisplay.workArea);

    // 显示器列表为空时安全兜底主屏
    expect(
      resolveFloatingDisplayWorkArea({ x: 500, y: 500, width: 172, height: 70 }, [], primary.workArea),
    ).toEqual(primary.workArea);
  });

  it('启动恢复：正确恢复扩展屏负 Y / 拼接缝边缘位置，外接屏断开（含拼接缝溢出 10 DIP）时回退主屏右上', () => {
    const primary: FloatingDisplayInfo = {
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      workArea: { x: 0, y: 0, width: 1280, height: 680 },
    };
    const extended: FloatingDisplayInfo = {
      bounds: { x: 1280, y: -360, width: 1920, height: 1080 },
      workArea: { x: 1280, y: -360, width: 1920, height: 1040 },
    };
    const canvas = FLOATING_BALL_CANVAS_SIZE;
    const bleed = FLOATING_BALL_COMPACT_EDGE_BLEED;
    const primaryDefault = {
      x: 1280 - canvas.width + 64,
      y: Math.round(680 * 0.14) - 64,
    };

    // 恢复扩展屏负 Y 位置
    expect(
      resolveSavedFloatingBallPosition({ x: 1800, y: -250 }, [primary, extended], primary.workArea),
    ).toEqual({ x: 1800, y: -250 });

    // 保存在扩展屏左边缘拼接缝（可视核心 106×106 主要落在扩展屏 x>=1280）-> 归属扩展屏而非被主屏抢走
    expect(
      resolveSavedFloatingBallPosition({ x: 1210, y: 400 }, [primary, extended], primary.workArea),
    ).toEqual({ x: 1210, y: 400 });

    // 拔掉右侧副屏后：原贴副屏左缘保存的 (1210, 400) 可视核心与主屏无交集 (<25%) -> 安全回退主屏右上默认位
    expect(
      resolveSavedFloatingBallPosition({ x: 1210, y: 400 }, [primary], primary.workArea),
    ).toEqual(primaryDefault);

    // 拔掉上方副屏后：原贴上方副屏底缘保存的 (400, -180) 可视核心与主屏无交集 (<25%) -> 安全回退主屏右上默认位
    expect(
      resolveSavedFloatingBallPosition({ x: 400, y: -180 }, [primary], primary.workArea),
    ).toEqual(primaryDefault);

    // 外接屏完全断开（无交集）-> 安全回退主屏右上默认位置
    expect(
      resolveSavedFloatingBallPosition({ x: 1800, y: -250 }, [primary], primary.workArea),
    ).toEqual(primaryDefault);

    // 对照：确实停在主屏自身右下角并允许透明边距溢出 -> 仍保留在主屏右下
    expect(
      resolveSavedFloatingBallPosition({ x: 1280 - canvas.width + bleed, y: 680 - canvas.height + bleed }, [primary], primary.workArea),
    ).toEqual({
      x: 1280 - canvas.width + bleed,
      y: 680 - canvas.height + bleed,
    });
  });

  it('hasFloatingBoundsDrift 容忍单屏 DPI 正常取整误差，准确捕获跨 DPI 漂移', () => {
    const target = { x: 1800, y: -250, width: 172, height: 70 };
    expect(hasFloatingBoundsDrift({ x: 1801, y: -249, width: 173, height: 71 }, target)).toBe(false);
    expect(hasFloatingBoundsDrift({ x: 1802, y: -252, width: 175, height: 73 }, target)).toBe(false);
    expect(hasFloatingBoundsDrift({ x: 1805, y: -250, width: 172, height: 70 }, target)).toBe(true);
    expect(hasFloatingBoundsDrift({ x: 1800, y: -180, width: 172, height: 70 }, target)).toBe(true);
    expect(hasFloatingBoundsDrift({ x: 1800, y: -250, width: 258, height: 105 }, target)).toBe(true);
  });
});

describe('FloatingBallController 悬浮窗真实行为测试（延迟 IPC、多屏异 DPI 与防膨胀）', () => {
  beforeEach(() => {
    mockDisplays = [DEFAULT_PRIMARY_DISPLAY];
    getDisplayMatchingCalls = 0;
    mockSystemCursor = { x: 0, y: 0 };
    simulateWinDpiInflation = false;
    simulateInitialCreationDrift = null;
    simulateNextSetBoundsDrift = null;
    latestFloatingWin = null;
  });

  for (const [edge, release, position] of [
    ['left', { x: 32, y: 332 }, { x: 0, y: 200 }],
    ['right', { x: 1900, y: 332 }, { x: 1656, y: 200 }],
    ['top', { x: 332, y: 5 }, { x: 200, y: 0 }],
  ] as const) {
    it(`主屏 ${edge} 松手锚定、同步并持久化`, () => {
      const { wm, win, savedConfigs } = createFloatingWindowManager(
        { x: 200, y: 200 }, { floatingBallAutoHide: true },
      );
      wm.startFloatingBallDrag({ x: 332, y: 332 });
      wm.endFloatingBallDrag(true, release);
      expect(win.bounds).toEqual({ ...position, ...FLOATING_BALL_CANVAS_SIZE });
      expect(savedConfigs.at(-1)).toEqual({ floatingBallPosition: position, floatingBallDockEdge: edge });
      expect(wm.getFloatingState()).toMatchObject({ autoHide: true, dockEdge: edge });
      expect(win.webContents.sent.at(-1)?.args[0]).toMatchObject({ dockEdge: edge });
    });
  }

  for (const [edge, position, visualOffset, along, inward] of [
    ['left', { x: 0, y: 200 }, { x: -68, y: 0 }, { x: 0, y: 100 }, { x: 14, y: 0 }],
    ['right', { x: 1656, y: 200 }, { x: 68, y: 0 }, { x: 0, y: 100 }, { x: -14, y: 0 }],
    ['top', { x: 200, y: 0 }, { x: 0, y: -68 }, { x: 100, y: 0 }, { x: 0, y: 14 }],
  ] as const) {
    it(`${edge} 悬停探出后沿边拖动保留锚点，再向屏内拖动 14px 解绑`, () => {
      const { wm, win, savedConfigs } = createFloatingWindowManager(position, { floatingBallDockEdge: edge });
      const start = { x: position.x + 132 + visualOffset.x, y: position.y + 132 + visualOffset.y };
      const release = { x: start.x + along.x, y: start.y + along.y };
      wm.startFloatingBallDrag(start);
      wm.dragFloatingBall(release);
      wm.endFloatingBallDrag(true, release, visualOffset);

      const docked = { x: position.x + along.x, y: position.y + along.y };
      expect(wm.getFloatingState().dockEdge).toBe(edge);
      expect(win.bounds).toEqual({ ...docked, ...FLOATING_BALL_CANVAS_SIZE });
      expect(savedConfigs.at(-1)).toEqual({ floatingBallPosition: docked, floatingBallDockEdge: edge });

      wm.startFloatingBallDrag(release);
      const detached = { x: release.x + inward.x, y: release.y + inward.y };
      wm.endFloatingBallDrag(true, detached, visualOffset);
      const free = { x: detached.x - 132, y: detached.y - 132 };
      expect(wm.getFloatingState().dockEdge).toBeNull();
      expect(win.bounds).toEqual({ ...free, ...FLOATING_BALL_CANVAS_SIZE });
      expect(savedConfigs.at(-1)).toEqual({ floatingBallPosition: free, floatingBallDockEdge: null });
    });
  }

  it('混合 DPI 扩展屏：左拼接缝与顶边锚定、重启恢复、断屏回退', () => {
    mockDisplays.push({
      bounds: { x: 1920, y: -360, width: 1920, height: 1440 },
      workArea: { x: 1920, y: -360, width: 1920, height: 1400 },
      scaleFactor: 1,
    });
    const { wm, win } = createFloatingWindowManager({ x: 100, y: 200 }, { floatingBallAutoHide: true });
    wm.startFloatingBallDrag({ x: 232, y: 332 });
    wm.endFloatingBallDrag(true, { x: 1921, y: 332 });
    expect(win.bounds).toEqual({ x: 1920, y: 200, ...FLOATING_BALL_CANVAS_SIZE });
    expect(wm.getFloatingState().dockEdge).toBe('left');
    wm.startFloatingBallDrag({ x: 1984, y: 332 });
    wm.endFloatingBallDrag(true, { x: 2300, y: -356 }, { x: -68, y: 0 });
    expect(win.bounds).toEqual({ x: 2168, y: -360, ...FLOATING_BALL_CANVAS_SIZE });
    expect(wm.getFloatingState().dockEdge).toBe('top');
    const restart = () => createFloatingWindowManager({ x: 2168, y: -340 }, { floatingBallDockEdge: 'top' });
    const restored = restart();
    expect(restored.win.bounds).toEqual(win.bounds);
    expect(restored.wm.getFloatingState().dockEdge).toBe('top');
    mockDisplays.pop();
    const fallback = restart();
    expect(fallback.wm.getFloatingState().dockEdge).toBeNull();
    expect(fallback.win.bounds).toEqual({ x: 1720, y: 82, ...FLOATING_BALL_CANVAS_SIZE });
    expect(getDisplayMatchingCalls).toBe(0);
  });

  it('从悬停球拖出补偿视觉偏移，解绑后自由移动仅写位置', () => {
    const { wm, win, savedConfigs } = createFloatingWindowManager({ x: 0, y: 200 }, { floatingBallDockEdge: 'left' });
    wm.startFloatingBallDrag({ x: 64, y: 332 });
    wm.endFloatingBallDrag(true, { x: 500, y: 432 }, { x: -68, y: 0 });
    expect(win.bounds).toEqual({ x: 368, y: 300, ...FLOATING_BALL_CANVAS_SIZE });
    expect(savedConfigs.at(-1)).toEqual({ floatingBallPosition: { x: 368, y: 300 }, floatingBallDockEdge: null });
    expect(wm.getFloatingState().dockEdge).toBeNull();
    wm.snapFloatingBallToEdge();
    expect(savedConfigs.at(-1)).toEqual({ floatingBallPosition: { x: 368, y: 300 } });
  });

  it('点击展开收起保留锚点，拖动大圆后解除贴边', () => {
    const { wm, config } = createFloatingWindowManager({ x: 0, y: 200 }, { floatingBallDockEdge: 'left' });
    wm.setFloatingBallExpanded(true);
    wm.setFloatingBallExpanded(false);
    expect(wm.getFloatingState().dockEdge).toBe('left');
    wm.setFloatingBallExpanded(true);
    wm.startFloatingBallDrag({ x: 132, y: 332 });
    wm.endFloatingBallDrag(true, { x: 40, y: 332 });
    expect(config.floatingBallDockEdge).toBeNull();
    expect(wm.getFloatingState().dockEdge).toBeNull();
  });

  it('旧坐标不主动吸附，启用开关时锚定，关闭时原位解绑', () => {
    const { wm, win, config } = createFloatingWindowManager({ x: -83, y: 200 });
    expect(wm.getFloatingState()).toMatchObject({ autoHide: true, dockEdge: null });
    expect(win.bounds.x).toBe(-83);
    config.floatingBallAutoHide = true;
    wm.syncFloatingConfig();
    expect(config.floatingBallDockEdge).toBe('left');
    expect(win.bounds.x).toBe(0);
    wm.setFloatingTucked(true);
    config.floatingBallAutoHide = false;
    wm.syncFloatingConfig();
    expect(wm.getFloatingState()).toMatchObject({ autoHide: false, dockEdge: null });
    expect(config.floatingBallDockEdge).toBeNull();
    expect(win.bounds.x).toBe(0);
    expect(win.focusable).toBe(false);
  });

  it('耳标暂停精灵眼神轮询，唤醒后恢复', () => {
    const { wm, win } = createFloatingWindowManager({ x: 0, y: 200 }, { floatingBallDockEdge: 'left' });
    Object.assign(win, { isVisible: () => true });
    const timer = () => Reflect.get(wm, 'cursorGazeTimer');
    try {
      win.emit('ready-to-show');
      expect(timer()).not.toBeNull();
      wm.setFloatingTucked(true);
      expect(timer()).toBeNull();
      expect(win.focusable).toBe(false);
      expect(win.skipTaskbar).toBe(true);
      wm.setFloatingTucked(false);
      expect(timer()).not.toBeNull();
    } finally {
      wm.destroyFloatingBallWindow();
    }
  });

  it('延迟 IPC 场景：按下/松手后系统光标继续移走时，仍严格落在实际按下与松手事件位置', () => {
    const { wm, win, savedConfigs } = createFloatingWindowManager({ x: 100, y: 200 });

    // 按下在 x=120，但异步 startDrag 到达时系统光标已提前移到 x=180
    mockSystemCursor = { x: 180, y: 260 };
    wm.startFloatingBallDrag({ x: 120, y: 220 });

    // 拖至 x=320 -> 窗口应精准位于 x=300（不丢起始位移）
    mockSystemCursor = { x: 360, y: 260 };
    wm.dragFloatingBall({ x: 320, y: 220 });
    expect(win.bounds).toEqual({ x: 300, y: 200, ...FLOATING_BALL_COLLAPSED_SIZE });

    // 在 x=320 松手后，用户立刻把鼠标甩到 x=420，随后异步 endDrag(true, {x:320,y:220}) 才到达
    mockSystemCursor = { x: 420, y: 310 };
    wm.endFloatingBallDrag(true, { x: 320, y: 220 });

    // 窗口必须停留在松手位置 x=300，绝不漂移到 x=400
    expect(win.bounds).toEqual({ x: 300, y: 200, ...FLOATING_BALL_COLLAPSED_SIZE });
    expect(savedConfigs.at(-1)).toEqual({ floatingBallPosition: { x: 300, y: 200 } });
  });

  it('模拟 Windows 125% DPI getBounds 向上取整：连续拖拽 40 帧窗口尺寸零膨胀', () => {
    simulateWinDpiInflation = true;
    const { wm, win } = createFloatingWindowManager({ x: 200, y: 200 });

    wm.startFloatingBallDrag({ x: 240, y: 230 });
    for (let i = 1; i <= 40; i++) {
      wm.dragFloatingBall({ x: 240 + i * 4, y: 230 + i * 2 });
    }

    expect(win.setBoundsHistory).toHaveLength(40);
    for (const rect of win.setBoundsHistory) {
      expect(rect.width).toBe(FLOATING_BALL_COLLAPSED_SIZE.width);
      expect(rect.height).toBe(FLOATING_BALL_COLLAPSED_SIZE.height);
    }
    expect(win.bounds).toEqual({ x: 360, y: 280, ...FLOATING_BALL_COLLAPSED_SIZE });
  });

  it('endFloatingBallDrag(false) 仅清偏移不移动窗口；异常中断后的 snapToEdge 保留当前位置不跟光标', () => {
    const { wm, win, savedConfigs } = createFloatingWindowManager({ x: 100, y: 200 });

    wm.startFloatingBallDrag({ x: 120, y: 220 });
    wm.endFloatingBallDrag(false);
    expect(win.setBoundsHistory).toHaveLength(0);
    expect(savedConfigs).toHaveLength(0);

    // 拖到 x=260 后异常中断（先 endDrag(false) 再 snapToEdge），即使此时光标已移到 x=900 也保留 x=260
    wm.startFloatingBallDrag({ x: 120, y: 220 });
    wm.dragFloatingBall({ x: 280, y: 220 });
    mockSystemCursor = { x: 900, y: 700 };
    wm.endFloatingBallDrag(false);
    wm.snapFloatingBallToEdge();

    expect(win.bounds).toEqual({ x: 260, y: 200, ...FLOATING_BALL_COLLAPSED_SIZE });
    expect(savedConfigs.at(-1)).toEqual({ floatingBallPosition: { x: 260, y: 200 } });
  });

  it('扩展屏高于主屏（底对齐混合 DPI）：拖过主屏顶部 y=0、拖出扩展屏顶边及展开/收起均按扩展屏裁剪且零调用 getDisplayMatching', () => {
    const compact = FLOATING_BALL_COLLAPSED_SIZE;
    const expandedSize = FLOATING_BALL_EXPANDED_SIZE;
    const primary: MockDisplay = {
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      workArea: { x: 0, y: 0, width: 1280, height: 680 },
      scaleFactor: 1.5,
    };
    const extended: MockDisplay = {
      bounds: { x: 1280, y: -360, width: 1920, height: 1080 },
      workArea: { x: 1280, y: -360, width: 1920, height: 1040 },
      scaleFactor: 1,
    };
    mockDisplays = [primary, extended];

    const { wm, win, savedConfigs } = createFloatingWindowManager(
      { x: 1800, y: 100 }, { floatingBallAutoHide: false },
    );
    expect(win.bounds).toEqual({ x: 1800, y: 100, ...compact });

    // 向上拖入扩展屏高出主屏顶部的区域（y=-250）并松手：必须停在 y=-250，不被拉回主屏 y=0
    wm.startFloatingBallDrag({ x: 1850, y: 130 });
    wm.dragFloatingBall({ x: 1850, y: -220 });
    wm.endFloatingBallDrag(true, { x: 1850, y: -220 });
    expect(win.bounds).toEqual({ x: 1800, y: -250, ...compact });
    expect(savedConfigs.at(-1)).toEqual({ floatingBallPosition: { x: 1800, y: -250 } });

    // 在扩展屏负 Y 位置展开与收起：画布固定 264×264，位于工作区内展开/收起零坐标跳动、零 resize 频闪
    wm.setFloatingBallExpanded(true);
    expect(win.bounds).toEqual({ x: 1800, y: -250, ...expandedSize });
    wm.setFloatingBallExpanded(false);
    expect(win.bounds).toEqual({ x: 1800, y: -250, ...compact });

    // 继续拖出扩展屏顶部边界之外（y=-550）并松手：裁剪到扩展屏顶部 -360 - 86 = -446，而非主屏顶部
    wm.startFloatingBallDrag({ x: 1850, y: -220 });
    wm.dragFloatingBall({ x: 1850, y: -520 });
    wm.endFloatingBallDrag(true, { x: 1850, y: -520 });
    expect(win.bounds).toEqual({
      x: 1800,
      y: -360 - FLOATING_BALL_COMPACT_EDGE_BLEED,
      ...compact,
    });
    expect(savedConfigs.at(-1)).toEqual({
      floatingBallPosition: { x: 1800, y: -360 - FLOATING_BALL_COMPACT_EDGE_BLEED },
    });

    // 确认全程绕过 screen.getDisplayMatching
    expect(getDisplayMatchingCalls).toBe(0);
  });

  it('扩展屏高于主屏（顶对齐混合 DPI）：拖到低于主屏高度 y=760 并展开时留在扩展屏，不被拉回主屏高度', () => {
    const compact = FLOATING_BALL_COLLAPSED_SIZE;
    const expandedSize = FLOATING_BALL_EXPANDED_SIZE;
    const primary: MockDisplay = {
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      workArea: { x: 0, y: 0, width: 1280, height: 680 },
      scaleFactor: 1.5,
    };
    const extended: MockDisplay = {
      bounds: { x: 1280, y: 0, width: 1920, height: 1080 },
      workArea: { x: 1280, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1,
    };
    mockDisplays = [primary, extended];

    const { wm, win, savedConfigs } = createFloatingWindowManager({ x: 1800, y: 400 });
    wm.startFloatingBallDrag({ x: 1850, y: 430 });
    wm.dragFloatingBall({ x: 1850, y: 790 });
    wm.endFloatingBallDrag(true, { x: 1850, y: 790 });
    expect(win.bounds).toEqual({ x: 1800, y: 760, ...compact });
    expect(savedConfigs.at(-1)).toEqual({ floatingBallPosition: { x: 1800, y: 760 } });

    // 在扩展屏底部区域展开：760 + 264 = 1024 仍在扩展屏 1040 workArea 内，不被拉回主屏 680
    wm.setFloatingBallExpanded(true);
    expect(win.bounds).toEqual({ x: 1800, y: 760, ...expandedSize });
    wm.setFloatingBallExpanded(false);

    // 紧贴扩展屏底边（y=840）展开时平移收敛到扩展屏底边 1040 - 264 + 4 = 780
    wm.moveFloatingBall(1800, 840);
    wm.setFloatingBallExpanded(true, { immediate: true });
    expect(win.bounds).toEqual({
      x: 1800,
      y: 1040 - expandedSize.height + FLOATING_BALL_EXPANDED_EDGE_BLEED,
      ...expandedSize,
    });
    expect(getDisplayMatchingCalls).toBe(0);
  });

  it('启动恢复：扩展屏左边缘拼接缝归属扩展屏；外接屏断开（含拼接缝溢出）后安全回退主屏右上', () => {
    const compact = FLOATING_BALL_COLLAPSED_SIZE;
    const primary: MockDisplay = {
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      workArea: { x: 0, y: 0, width: 1280, height: 680 },
      scaleFactor: 1.5,
    };
    const extended: MockDisplay = {
      bounds: { x: 1280, y: -360, width: 1920, height: 1080 },
      workArea: { x: 1280, y: -360, width: 1920, height: 1040 },
      scaleFactor: 1,
    };
    const primaryDefaultBounds = {
      x: 1280 - compact.width + 64,
      y: Math.round(680 * 0.14) - 64,
      ...compact,
    };

    mockDisplays = [primary, extended];
    const restored = createFloatingWindowManager({ x: 1210, y: 400 });
    expect(restored.win.bounds).toEqual({ x: 1210, y: 400, ...compact });

    // 拔掉外接屏后重启恢复：贴副屏左缘的 (1210, 400) 与远端 (-250) 均回退主屏右上默认位
    mockDisplays = [primary];
    const seamFallback = createFloatingWindowManager({ x: 1210, y: 400 });
    expect(seamFallback.win.bounds).toEqual(primaryDefaultBounds);

    const farFallback = createFloatingWindowManager({ x: 1800, y: -250 });
    expect(farFallback.win.bounds).toEqual(primaryDefaultBounds);
    expect(getDisplayMatchingCalls).toBe(0);
  });

  it('Windows 跨 DPI 切换触发 WM_DPICHANGED 漂移时，创建与拖拽均自动补设一次精确落位', () => {
    withWin32Platform(() => {
      const compact = FLOATING_BALL_COLLAPSED_SIZE;
      const primary: MockDisplay = {
        bounds: { x: 0, y: 0, width: 1280, height: 720 },
        workArea: { x: 0, y: 0, width: 1280, height: 680 },
        scaleFactor: 1.5,
      };
      const extended: MockDisplay = {
        bounds: { x: 1280, y: -360, width: 1920, height: 1080 },
        workArea: { x: 1280, y: -360, width: 1920, height: 1040 },
        scaleFactor: 1,
      };
      mockDisplays = [primary, extended];

      // 1. 首次创建在异 DPI 扩展屏发生初始落点/尺寸偏移 -> 立即补设一次回到目标矩形
      simulateInitialCreationDrift = (rect) => ({
        x: rect.x + 80,
        y: rect.y + 45,
        width: 186,
        height: 186,
      });
      const { wm, win } = createFloatingWindowManager(
        { x: 1800, y: -250 },
        { preserveInitialHistory: true },
      );
      expect(win.setBoundsHistory).toEqual([{ x: 1800, y: -250, ...compact }]);
      expect(win.bounds).toEqual({ x: 1800, y: -250, ...compact });

      // 2. 跨屏拖拽首次 setBounds 发生 WM_DPICHANGED 漂移 -> 自动以目标矩形补设一次
      win.setBoundsHistory.length = 0;
      wm.startFloatingBallDrag({ x: 1850, y: -220 });
      simulateNextSetBoundsDrift = (rect) => ({
        x: rect.x - 120,
        y: rect.y + 90,
        width: 186,
        height: 186,
      });
      wm.dragFloatingBall({ x: 450, y: 230 });
      expect(win.setBoundsHistory).toEqual([
        { x: 400, y: 200, ...compact },
        { x: 400, y: 200, ...compact },
      ]);
      expect(win.bounds).toEqual({ x: 400, y: 200, ...compact });
    });
  });

  it('展开态临时启用聚焦，点击外部触发 blur 自动收起并恢复不可聚焦，拖拽中失焦不误收起', async () => {
    const { wm, win } = createFloatingWindowManager({ x: 300, y: 200 });
    expect(win.focusable).toBe(false);

    wm.setFloatingBallExpanded(true);
    expect(wm.getFloatingState().expanded).toBe(true);
    expect(win.focusable).toBe(true);
    expect(win.focused).toBe(true);

    // 120ms 保护期内忽略瞬时抖动 blur
    win.emit('blur');
    expect(wm.getFloatingState().expanded).toBe(true);

    // 超过保护期但在拖拽中失焦不误收起
    await new Promise((r) => setTimeout(r, 140));
    wm.startFloatingBallDrag({ x: 400, y: 300 });
    win.emit('blur');
    expect(wm.getFloatingState().expanded).toBe(true);
    wm.endFloatingBallDrag(false);

    // 正常点击大圆外触发 blur -> 自动收起并恢复 focusable = false
    win.emit('blur');
    expect(wm.getFloatingState().expanded).toBe(false);
    expect(win.focusable).toBe(false);
  });
});

describe('createFloatingDragController 渲染层行为回归', () => {
  function createHarness() {
    const events: string[] = [];
    const scheduled = new Map<number, () => void>();
    let nextRafId = 1;
    let windowHandlers: { onRelease: (id: number) => void; onBlur: () => void } | null = null;
    let windowListenersActive = 0;

    const controller = createFloatingDragController({
      thresholdPx: 6,
      startDrag: (pt) => events.push(`start:${pt.x},${pt.y}`),
      dragMove: (pt) => events.push(`move:${pt.x},${pt.y}`),
      endDrag: (commit, pt) =>
        events.push(pt ? `end:${commit}:${pt.x},${pt.y}` : `end:${commit}`),
      snapToEdge: () => events.push('snap'),
      onDragEnd: () => events.push('dragEnd'),
      onToggleExpand: () => events.push('toggle'),
      requestFrame: (cb) => {
        const id = nextRafId++;
        scheduled.set(id, cb);
        return id;
      },
      cancelFrame: (id) => {
        scheduled.delete(id);
      },
      subscribeWindowInterrupts: (handlers) => {
        windowHandlers = handlers;
        windowListenersActive += 1;
        return () => {
          windowHandlers = null;
          windowListenersActive -= 1;
        };
      },
    });

    const flushFrames = () => {
      for (const [id, cb] of [...scheduled.entries()]) {
        scheduled.delete(id);
        cb();
      }
    };

    return {
      controller,
      events,
      scheduled,
      flushFrames,
      getWindowHandlers: () => windowHandlers,
      getWindowListenersActive: () => windowListenersActive,
    };
  }

  it('正常拖拽松手提交精确末帧事件坐标，并取消已排队的过期 rAF 移动', () => {
    const h = createHarness();
    const target = createFakeTarget();

    h.controller.onPointerDown(makePointerEvent({ screenX: 120, screenY: 220, currentTarget: target }));
    h.controller.onPointerMove(makePointerEvent({ screenX: 200, screenY: 240, currentTarget: target }));
    h.flushFrames();
    // 再次移动排队 rAF，但在 rAF 执行前直接松手
    h.controller.onPointerMove(makePointerEvent({ screenX: 310, screenY: 260, currentTarget: target }));
    expect(h.scheduled.size).toBe(1);

    h.controller.onPointerUp(
      makePointerEvent({ screenX: 320, screenY: 265, buttons: 0, currentTarget: target }),
      true,
    );
    // 已排队 rAF 已被取消，flushFrames 不会补发过期 move
    expect(h.scheduled.size).toBe(0);
    h.flushFrames();

    expect(h.events).toEqual([
      'start:120,220',
      'move:200,240',
      'dragEnd',
      'end:true:320,265',
    ]);
    expect(target.captured.size).toBe(0);
    expect(h.getWindowListenersActive()).toBe(0);
  });

  it('未达拖拽阈值的单击结束偏移并触发 toggleExpand', () => {
    const h = createHarness();
    const target = createFakeTarget();

    h.controller.onPointerDown(makePointerEvent({ screenX: 120, screenY: 220, currentTarget: target }));
    h.controller.onPointerMove(makePointerEvent({ screenX: 122, screenY: 221, currentTarget: target }));
    h.controller.onPointerUp(makePointerEvent({ screenX: 122, screenY: 221, buttons: 0, currentTarget: target }), true);

    expect(h.events).toEqual(['start:120,220', 'end:false', 'toggle']);
    expect(h.getWindowListenersActive()).toBe(0);
  });

  it('快拖误判回归：无中间 move 直接 up 越过阈值，或末次 move 未越过阈值而 up 越过阈值，均按拖拽提交且不触发 toggle', () => {
    // 1. down(x=100) -> up(x=140)，无任何中间 pointermove
    const h1 = createHarness();
    const t1 = createFakeTarget();
    h1.controller.onPointerDown(makePointerEvent({ screenX: 100, screenY: 200, currentTarget: t1 }));
    h1.controller.onPointerUp(makePointerEvent({ screenX: 140, screenY: 200, buttons: 0, currentTarget: t1 }), true);
    expect(h1.events).toEqual(['start:100,200', 'dragEnd', 'end:true:140,200']);
    expect(t1.captured.size).toBe(0);
    expect(h1.getWindowListenersActive()).toBe(0);

    // 2. down(x=100) -> move(x=103 未达 6px) -> up(x=112 越过 6px)
    const h2 = createHarness();
    const t2 = createFakeTarget();
    h2.controller.onPointerDown(makePointerEvent({ screenX: 100, screenY: 200, currentTarget: t2 }));
    h2.controller.onPointerMove(makePointerEvent({ screenX: 103, screenY: 200, currentTarget: t2 }));
    h2.controller.onPointerUp(makePointerEvent({ screenX: 112, screenY: 200, buttons: 0, currentTarget: t2 }), true);
    expect(h2.events).toEqual(['start:100,200', 'dragEnd', 'end:true:112,200']);
    expect(t2.captured.size).toBe(0);
    expect(h2.getWindowListenersActive()).toBe(0);

    // 3. 对照：取消事件（pointercancel）即便坐标跨过阈值也不升格为拖拽提交
    const h3 = createHarness();
    const t3 = createFakeTarget();
    h3.controller.onPointerDown(makePointerEvent({ screenX: 100, screenY: 200, currentTarget: t3 }));
    h3.controller.onPointerInterrupted(makePointerEvent({ screenX: 140, screenY: 200, currentTarget: t3 }));
    expect(h3.events).toEqual(['start:100,200', 'end:false']);
  });

  it('拖拽被 pointercancel / 鼠标松键回移 / 窗口 blur 中断时取消待执行移动并就地收口，不误展开也不跳坐标', () => {
    // 1. pointercancel 中断
    const h1 = createHarness();
    const t1 = createFakeTarget();
    h1.controller.onPointerDown(makePointerEvent({ screenX: 120, screenY: 220, currentTarget: t1 }));
    h1.controller.onPointerMove(makePointerEvent({ screenX: 200, screenY: 240, currentTarget: t1 }));
    expect(h1.scheduled.size).toBe(1);
    h1.controller.onPointerInterrupted(makePointerEvent({ screenX: 500, screenY: 500, currentTarget: t1 }));
    expect(h1.scheduled.size).toBe(0);
    h1.flushFrames();
    expect(h1.events).toEqual(['start:120,220', 'dragEnd', 'end:false', 'snap']);

    // 2. 鼠标窗口外松手后以 buttons=0 移回
    const h2 = createHarness();
    const t2 = createFakeTarget();
    h2.controller.onPointerDown(makePointerEvent({ screenX: 120, screenY: 220, currentTarget: t2 }));
    h2.controller.onPointerMove(makePointerEvent({ screenX: 180, screenY: 240, buttons: 1, currentTarget: t2 }));
    h2.flushFrames();
    h2.controller.onPointerMove(makePointerEvent({ screenX: 600, screenY: 600, buttons: 0, currentTarget: t2 }));
    h2.flushFrames();
    expect(h2.events).toEqual(['start:120,220', 'move:180,240', 'dragEnd', 'end:false', 'snap']);

    // 3. 窗口 blur 中断（未达拖拽阈值时不调用 snap，不触发 toggle）
    const h3 = createHarness();
    const t3 = createFakeTarget();
    h3.controller.onPointerDown(makePointerEvent({ screenX: 120, screenY: 220, currentTarget: t3 }));
    h3.getWindowHandlers()?.onBlur();
    expect(h3.events).toEqual(['start:120,220', 'end:false']);
    expect(h3.getWindowListenersActive()).toBe(0);
  });

  it('触屏/触控笔走事件自身坐标路径，且次级非主指针绝不中断主指针拖拽', () => {
    const h = createHarness();
    const target = createFakeTarget();

    // 主手指（touch, isPrimary=true, pointerId=10）按下并开始拖拽
    h.controller.onPointerDown(
      makePointerEvent({
        pointerId: 10,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: 1,
        screenX: 150,
        screenY: 260,
        currentTarget: target,
      }),
    );
    h.controller.onPointerMove(
      makePointerEvent({
        pointerId: 10,
        pointerType: 'touch',
        isPrimary: true,
        buttons: 1,
        screenX: 210,
        screenY: 290,
        currentTarget: target,
      }),
    );
    h.flushFrames();

    // 第二根手指（isPrimary=false, pointerId=11）按下、移动、抬起、取消均应完全忽略
    h.controller.onPointerDown(
      makePointerEvent({
        pointerId: 11,
        pointerType: 'touch',
        isPrimary: false,
        buttons: 1,
        screenX: 700,
        screenY: 700,
        currentTarget: target,
      }),
    );
    h.controller.onPointerMove(
      makePointerEvent({
        pointerId: 11,
        pointerType: 'touch',
        isPrimary: false,
        buttons: 1,
        screenX: 760,
        screenY: 760,
        currentTarget: target,
      }),
    );
    h.controller.onPointerUp(
      makePointerEvent({
        pointerId: 11,
        pointerType: 'touch',
        isPrimary: false,
        buttons: 0,
        screenX: 760,
        screenY: 760,
        currentTarget: target,
      }),
      true,
    );
    h.controller.onPointerInterrupted(
      makePointerEvent({
        pointerId: 11,
        pointerType: 'touch',
        isPrimary: false,
        screenX: 760,
        screenY: 760,
        currentTarget: target,
      }),
    );

    // 主手指继续拖拽并抬起 -> 完整提交主手指松手坐标
    h.controller.onPointerMove(
      makePointerEvent({
        pointerId: 10,
        pointerType: 'touch',
        isPrimary: true,
        buttons: 1,
        screenX: 320,
        screenY: 340,
        currentTarget: target,
      }),
    );
    h.flushFrames();
    h.controller.onPointerUp(
      makePointerEvent({
        pointerId: 10,
        pointerType: 'touch',
        isPrimary: true,
        buttons: 0,
        screenX: 330,
        screenY: 350,
        currentTarget: target,
      }),
      true,
    );

    expect(h.events).toEqual([
      'start:150,260',
      'move:210,290',
      'move:320,340',
      'dragEnd',
      'end:true:330,350',
    ]);
  });

  it('贴边缓动曲线与矩形插值保持单调平滑且锁定常量画布尺寸', () => {
    expect(evaluateFloatingExpandEase(-0.5)).toBe(0);
    expect(evaluateFloatingExpandEase(0)).toBe(0);
    expect(evaluateFloatingExpandEase(1)).toBe(1);
    expect(evaluateFloatingExpandEase(1.5)).toBe(1);

    let prev = 0;
    for (let i = 1; i <= 20; i++) {
      const next = evaluateFloatingExpandEase(i / 20);
      expect(next).toBeGreaterThanOrEqual(prev);
      prev = next;
    }
    // ease-out 曲线在半程已走过大部分距离
    expect(evaluateFloatingExpandEase(0.5)).toBeGreaterThan(0.8);

    const target = { x: -4, y: 240, ...FLOATING_BALL_CANVAS_SIZE };
    const mid = interpolateFloatingBounds({ x: -86, y: 240 }, target, 0.5);
    expect(mid).toEqual({ x: -45, y: 240, ...FLOATING_BALL_CANVAS_SIZE });
  });

  it('贴边悬浮球展开与收起时缓动平移而非瞬移，且全程保持固定画布尺寸与 skipTaskbar', async () => {
    const dockedPos = { x: -FLOATING_BALL_COMPACT_EDGE_BLEED, y: 240 };
    const { wm, win } = createFloatingWindowManager(dockedPos);

    expect(win.getBounds().x).toBe(-FLOATING_BALL_COMPACT_EDGE_BLEED);
    expect(win.getBounds().y).toBe(240);

    // 展开：调用瞬间不瞬移，经多帧单调缓动平移至 -4
    win.setBoundsHistory.length = 0;
    wm.setFloatingBallExpanded(true);
    expect(win.getBounds().x).toBe(-FLOATING_BALL_COMPACT_EDGE_BLEED);
    expect(win.skipTaskbar).toBe(true);

    await new Promise((r) => setTimeout(r, FLOATING_BALL_EXPAND_ANIMATION_MS + 60));
    expect(win.getBounds().x).toBe(-FLOATING_BALL_EXPANDED_EDGE_BLEED);
    expect(win.getBounds().y).toBe(240);
    expect(win.setBoundsHistory.length).toBeGreaterThan(3);
    for (let i = 1; i < win.setBoundsHistory.length; i++) {
      expect(win.setBoundsHistory[i]!.x).toBeGreaterThanOrEqual(win.setBoundsHistory[i - 1]!.x);
      expect(win.setBoundsHistory[i]!.width).toBe(FLOATING_BALL_CANVAS_SIZE.width);
      expect(win.setBoundsHistory[i]!.height).toBe(FLOATING_BALL_CANVAS_SIZE.height);
    }

    // 收起：调用瞬间不瞬移，经多帧单调缓动回到原贴边位置 -86
    win.setBoundsHistory.length = 0;
    wm.setFloatingBallExpanded(false);
    expect(win.getBounds().x).toBe(-FLOATING_BALL_EXPANDED_EDGE_BLEED);
    expect(win.skipTaskbar).toBe(true);

    await new Promise((r) => setTimeout(r, FLOATING_BALL_EXPAND_ANIMATION_MS + 60));
    expect(win.getBounds().x).toBe(-FLOATING_BALL_COMPACT_EDGE_BLEED);
    expect(win.getBounds().y).toBe(240);
    expect(win.setBoundsHistory.length).toBeGreaterThan(3);
    for (let i = 1; i < win.setBoundsHistory.length; i++) {
      expect(win.setBoundsHistory[i]!.x).toBeLessThanOrEqual(win.setBoundsHistory[i - 1]!.x);
    }
  });

  it('贴边缓动过程中快速反向切态不会丢失原贴边锚点', async () => {
    const dockedPos = { x: -FLOATING_BALL_COMPACT_EDGE_BLEED, y: 240 };
    const { wm, win } = createFloatingWindowManager(dockedPos);

    // 先完整展开到 -4，再开始收起并在中途反向再次展开
    wm.setFloatingBallExpanded(true, { immediate: true });
    wm.setFloatingBallExpanded(false);
    await new Promise((r) => setTimeout(r, 60));
    const midCollapseX = win.getBounds().x;
    expect(midCollapseX).toBeLessThan(-FLOATING_BALL_EXPANDED_EDGE_BLEED);
    expect(midCollapseX).toBeGreaterThan(-FLOATING_BALL_COMPACT_EDGE_BLEED);

    wm.setFloatingBallExpanded(true);
    await new Promise((r) => setTimeout(r, FLOATING_BALL_EXPAND_ANIMATION_MS + 60));
    expect(win.getBounds().x).toBe(-FLOATING_BALL_EXPANDED_EDGE_BLEED);

    // 再次收起仍应准确回到最初贴边位 -86，而非中途打断点
    wm.setFloatingBallExpanded(false, { immediate: true });
    expect(win.getBounds()).toMatchObject(dockedPos);
  });

  it('贴边悬浮球展开后只点击圆内空白，收起时还原到原贴边位置', () => {
    const dockedPos = { x: -FLOATING_BALL_COMPACT_EDGE_BLEED, y: 240 };
    const { wm, win } = createFloatingWindowManager(dockedPos);

    wm.setFloatingBallExpanded(true, { immediate: true });
    expect(win.getBounds().x).toBe(-FLOATING_BALL_EXPANDED_EDGE_BLEED);

    wm.startFloatingBallDrag({ x: 100, y: 340 });
    wm.endFloatingBallDrag(false);
    wm.setFloatingBallExpanded(false, { immediate: true });

    expect(win.getBounds()).toMatchObject(dockedPos);
  });

  it('拖拽在首帧移动前被打断，收起时仍还原原贴边位置', () => {
    const dockedPos = { x: -FLOATING_BALL_COMPACT_EDGE_BLEED, y: 240 };
    const { wm, win, savedConfigs } = createFloatingWindowManager(dockedPos);
    wm.setFloatingBallExpanded(true, { immediate: true });

    wm.startFloatingBallDrag({ x: 100, y: 340 });
    wm.endFloatingBallDrag(false);
    wm.snapFloatingBallToEdge();
    wm.setFloatingBallExpanded(false, { immediate: true });

    expect(win.getBounds()).toMatchObject(dockedPos);
    expect(savedConfigs).toHaveLength(0);
  });

  it('松手时才跨过拖拽阈值，收起时也保留拖拽后的新位置', () => {
    const { wm, win } = createFloatingWindowManager({ x: -FLOATING_BALL_COMPACT_EDGE_BLEED, y: 240 });
    wm.setFloatingBallExpanded(true, { immediate: true });

    wm.startFloatingBallDrag({ x: 100, y: 340 });
    wm.endFloatingBallDrag(true, { x: 600, y: 400 });
    const draggedBounds = win.getBounds();
    expect(draggedBounds.x).toBeGreaterThan(400);

    wm.setFloatingBallExpanded(false, { immediate: true });
    expect(win.getBounds()).toMatchObject(draggedBounds);
  });

  it('贴边悬浮球展开后若发生手动拖拽，收起时保留拖拽后的新位置', () => {
    const dockedPos = { x: -FLOATING_BALL_COMPACT_EDGE_BLEED, y: 240 };
    const { wm, win } = createFloatingWindowManager(dockedPos);

    wm.setFloatingBallExpanded(true, { immediate: true });
    expect(win.getBounds().x).toBe(-FLOATING_BALL_EXPANDED_EDGE_BLEED);

    wm.startFloatingBallDrag({ x: 100, y: 340 });
    wm.dragFloatingBall({ x: 600, y: 400 });
    wm.endFloatingBallDrag(true, { x: 600, y: 400 });
    const draggedBounds = win.getBounds();
    expect(draggedBounds.x).toBeGreaterThan(400);

    wm.setFloatingBallExpanded(false, { immediate: true });
    expect(win.getBounds().x).toBe(draggedBounds.x);
    expect(win.getBounds().y).toBe(draggedBounds.y);
  });

  const official = { appId: 'orbit-floating-ball', mode: 'overlay', loading: false } as const;

  it('首次加载保留内置球，接管后重载不重建，加载失败才恢复', () => {
    const { wm, win } = createFloatingWindowManager();
    const loading = { ...official, loading: true };
    wm.syncOfficialBall([loading]);
    expect(win.destroyed).toBe(false);
    wm.syncOfficialBall([official]);
    expect(win.destroyed).toBe(true);
    wm.syncOfficialBall([loading]);
    expect(latestFloatingWin).toBe(win);
    wm.syncOfficialBall([{ ...official, error: '加载失败' }]);
    const restored = latestFloatingWin!;
    expect(restored).not.toBe(win);
    wm.syncOfficialBall([loading]);
    expect(restored.destroyed).toBe(false);
    wm.syncOfficialBall([official]);
    expect(restored.destroyed).toBe(true);
    wm.markQuitting();
    wm.syncOfficialBall([]);
    expect(latestFloatingWin).toBe(restored);
  });

  it('官方悬浮球退出后仅按原设置恢复内置球', () => {
    const { wm, win, config } = createFloatingWindowManager();
    wm.syncFloatingBallVisibility();
    expect(win.visible).toBe(true);
    wm.syncOfficialBall([official]);
    expect(win.destroyed).toBe(true);
    wm.syncFloatingBallVisibility();
    expect(latestFloatingWin).toBe(win);
    wm.syncOfficialBall([]);
    const restored = latestFloatingWin!;
    expect(restored).not.toBe(win);
    win.visible = false;
    win.emit('ready-to-show');
    expect(win.visible).toBe(false);
    restored.emit('ready-to-show');
    expect(restored.visible).toBe(true);
    win.emit('closed');
    wm.syncOfficialBall([official]);
    expect(restored.destroyed).toBe(true);
    config.floatingBallEnabled = false;
    wm.syncOfficialBall([]);
    expect(latestFloatingWin).toBe(restored);
  });

  it('换号清除旧考勤和健康计时，保留当日统计并等待新快照', () => {
    const { wm } = createFloatingWindowManager({ x: 300, y: 200 });
    wm.updateFloatingPunchSummary({
      checkedIn: true, authenticated: true, elapsedSeconds: 17_200, weekSeconds: 20_000,
      statusLabel: '专注中',
    });
    wm.completeFloatingHealthAction('water');
    expect(wm.getFloatingState().health.checkoutAlertActive).toBe(true);
    wm.resetFloatingPunchSummary(false, true);
    expect(wm.getFloatingState()).toMatchObject({
      authenticated: false, checkedIn: false, elapsedSeconds: 0,
      health: { checkoutAlertActive: false, waterElapsedSec: 0, sitElapsedSec: 0, waterMl: 250 },
    });
    expect(wm.getFloatingState().weekSeconds).toBeUndefined();
    wm.resetFloatingPunchSummary(true, false);
    expect(wm.getFloatingState()).toMatchObject({ authenticated: true, checkedIn: false });
    expect(wm.getFloatingState().weekSeconds).toBeUndefined();
  });

  it('页面重新同步时周专注时长不回退、不重复累加，缺少明细时清除旧进度', () => {
    const { wm } = createFloatingWindowManager();
    const realNow = Date.now;
    let now = 1_700_000_000_000;
    Date.now = () => now;
    try {
      const attendance = { isCheckedIn: true, checkedInAt: new Date(now - 5400_000).toISOString(), todayDurationSeconds: 0 };
      const weekly = { recordedDurationSeconds: 36_600, manualAdjustmentSeconds: -600, totalDurationSeconds: 45_000 };
      wm.updateFloatingPunchSummary(punchClockSummary(attendance, weekly, now));
      now += 65_000;
      expect(wm.getFloatingState().weekSeconds).toBe(41_465);
      wm.updateFloatingPunchSummary(punchClockSummary(attendance, weekly, now));
      expect(wm.getFloatingState()).toMatchObject({ weekSeconds: 41_465, elapsedSeconds: 5465, statusLabel: '专注中' });
      wm.updateFloatingPunchSummary(punchClockSummary(attendance, { totalDurationSeconds: 45_000 }, now));
      expect(wm.getFloatingState().weekSeconds).toBeUndefined();
    } finally {
      Date.now = realNow;
    }
  });

  it('打卡中 getFloatingState 按经过时间动态推进本次/今日/本周时长，避免健康同步回退旧值', () => {
    const { wm } = createFloatingWindowManager({ x: 300, y: 200 });
    const realNow = Date.now;
    let fakeNow = 1_700_000_000_000;
    Date.now = () => fakeNow;
    try {
      wm.updateFloatingPunchSummary({
        checkedIn: true,
        elapsedSeconds: 100,
        todaySeconds: 200,
        weekSeconds: 1000,
        statusLabel: '专注中',
      });

      fakeNow += 65_000;
      const mid = wm.getFloatingState();
      expect(mid.elapsedSeconds).toBe(165);
      expect(mid.todaySeconds).toBe(265);
      expect(mid.weekSeconds).toBe(1065);

      wm.updateFloatingPunchSummary({
        checkedIn: false,
        elapsedSeconds: 0,
        todaySeconds: 265,
        weekSeconds: 1065,
        statusLabel: '未打卡',
      });
      fakeNow += 60_000;
      const stopped = wm.getFloatingState();
      expect(stopped.elapsedSeconds).toBe(0);
      expect(stopped.todaySeconds).toBe(265);
      expect(stopped.weekSeconds).toBe(1065);
    } finally {
      Date.now = realNow;
    }
  });
});
