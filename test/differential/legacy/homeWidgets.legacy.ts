// AUTO-GENERATED from 24707b1:src/shared/homeWidgets.ts by scripts/materialize-legacy.mjs
// 仅用于差分测试（legacy oracle）；拆分验收通过后请删除本文件。
/**
 * Orbit「今日专注」自由小组件看板领域引擎（纯函数，零 React/DOM 耦合）：
 * - 定义 9 类首页小组件的元数据、必选锁定策略与合法尺寸范围
 * - 根据软件窗口宽度动态计算列数与恒定舒适单元高宽（不随窗口拉伸而拉变形小组件）
 * - 窗口缩放时严格保持用户设定的组件大小 (w × h)，仅对位置做紧致流式自适应重排，允许超过一页纵向滚动
 * - 编辑态拖拽换位、跨格缩放与添加小组件均支持自动避让并向下延展，不再被单页高度卡死
 */

export type HomeWidgetId =
  | 'punch-timer'
  | 'duty-roster'
  | 'studio-presence'
  | 'weekly-progress'
  | 'entertainment-time'
  | 'team-points'
  | 'focus-reminder'
  | 'today-courses'
  | 'today-agenda'
  | 'weekly-ranking';

export interface HomeWidgetSizePreset {
  label: string;
  w: number;
  h: number;
}

export interface HomeWidgetDefinition {
  id: HomeWidgetId;
  title: string;
  description: string;
  category: 'core' | 'studio' | 'schedule';
  /** 是否为核心必选组件：为 true 时允许移动与缩放，但不可删除。 */
  required: boolean;
  defaultW: number;
  defaultH: number;
  minW: number;
  maxW: number;
  minH: number;
  maxH: number;
  sizePresets: HomeWidgetSizePreset[];
}

export interface HomeWidgetPlacement {
  id: HomeWidgetId;
  /** 逻辑列坐标（0-based） */
  x: number;
  /** 逻辑行坐标（0-based） */
  y: number;
  /** 占据列数 */
  w: number;
  /** 占据行数 */
  h: number;
}

/** 持久化布局文档：记录用户编排时的基准列数，供窗口变化时判断是否需要流式重排。 */
export interface HomeLayoutDocument {
  version: number;
  baseCols: number;
  baseRows: number;
  items: HomeWidgetPlacement[];
}

export interface HomeGridMetrics {
  cols: number;
  /** 当前一屏可视区大约可完整容纳的行数（仅供参考与编辑态最少空槽数，不限制总行数） */
  rows: number;
  gap: number;
  cellWidth: number;
  /** 恒定舒适行高（与单元宽度保持协调比例，不因窗口拉高而把小组件拉变形） */
  cellHeight: number;
}

export interface ResolvedViewportLayout {
  items: HomeWidgetPlacement[];
  cols: number;
  /** 所有小组件实际占用的总行数 */
  usedRows: number;
  /** 有效展示行数（至少不小于当前一屏可视行数） */
  effectiveRows: number;
  /** 是否超出单屏高度（超出时画布平滑纵向滚动） */
  overflowed: boolean;
}

export interface HomeLayoutPreset {
  id: 'balanced' | 'campus' | 'studio';
  name: string;
  description: string;
  baseCols: number;
  baseRows: number;
  items: HomeWidgetPlacement[];
}

export const HOME_GRID_STORAGE_VERSION = 2;
export const HOME_GRID_GAP = 12;
export const HOME_GRID_MIN_COLS = 4;
export const HOME_GRID_MAX_COLS = 10;
export const HOME_GRID_MIN_ROWS = 3;
export const HOME_GRID_MAX_ROWS = 40;
export const DEFAULT_BASE_COLS = 6;
export const DEFAULT_BASE_ROWS = 4;

/** 目标单元基准宽（px）与行高夹紧区间：保证在窄窗/标准窗/超宽屏下每格比例都精致稳定。 */
const TARGET_CELL_WIDTH = 152;
const MIN_CELL_HEIGHT = 122;
const MAX_CELL_HEIGHT = 148;
const CELL_ASPECT_RATIO = 0.86;

export const HOME_WIDGET_CATALOG: Record<HomeWidgetId, HomeWidgetDefinition> = {
  'punch-timer': {
    id: 'punch-timer',
    title: '专注打卡',
    description: '实时考勤计时器、今日累计时长、一键签到/签退与狂热火焰舞台',
    category: 'core',
    required: true,
    defaultW: 3,
    defaultH: 2,
    minW: 2,
    maxW: 6,
    minH: 2,
    maxH: 4,
    sizePresets: [
      { label: '标准 3×2', w: 3, h: 2 },
      { label: '宽幅 4×2', w: 4, h: 2 },
      { label: '大舞台 3×3', w: 3, h: 3 },
    ],
  },
  'duty-roster': {
    id: 'duty-roster',
    title: '本周值日生',
    description: '展示本周工作室值日排班分组、成员名单与日期周期',
    category: 'core',
    required: true,
    defaultW: 3,
    defaultH: 1,
    minW: 2,
    maxW: 6,
    minH: 1,
    maxH: 2,
    sizePresets: [
      { label: '紧凑 2×1', w: 2, h: 1 },
      { label: '标准 3×1', w: 3, h: 1 },
      { label: '看板 4×2', w: 4, h: 2 },
      { label: '通栏 6×1', w: 6, h: 1 },
    ],
  },
  'studio-presence': {
    id: 'studio-presence',
    title: '工作室实时在岗',
    description: '查看当前正在工作室专注打卡的伙伴，点击头像查看详情与名片',
    category: 'studio',
    required: false,
    defaultW: 3,
    defaultH: 2,
    minW: 2,
    maxW: 8,
    minH: 1,
    maxH: 4,
    sizePresets: [
      { label: '中卡 3×2', w: 3, h: 2 },
      { label: '竖栏 2×3', w: 2, h: 3 },
      { label: '全景 6×2', w: 6, h: 2 },
    ],
  },
  'weekly-progress': {
    id: 'weekly-progress',
    title: '本周考核进度',
    description: '真实打卡与管理员调时的合计及目标进度，不含娱乐时长',
    category: 'core',
    required: false,
    defaultW: 2,
    defaultH: 1,
    minW: 2,
    maxW: 4,
    minH: 1,
    maxH: 2,
    sizePresets: [
      { label: '紧凑 2×1', w: 2, h: 1 },
      { label: '宽条 3×1', w: 3, h: 1 },
      { label: '详卡 2×2', w: 2, h: 2 },
    ],
  },
  'entertainment-time': {
    id: 'entertainment-time', title: '娱乐时长',
    description: '本周卡牌娱乐时长净增减与剩余额外抽卡次数',
    category: 'studio', required: false, defaultW: 3, defaultH: 1,
    minW: 3, maxW: 4, minH: 1, maxH: 2,
    sizePresets: [{ label: '标准 3×1', w: 3, h: 1 }, { label: '详卡 3×2', w: 3, h: 2 }],
  },
  'team-points': {
    id: 'team-points',
    title: '乐币',
    description: '查看个人乐币余额与本周收入',
    category: 'studio',
    required: false,
    defaultW: 1,
    defaultH: 1,
    minW: 1,
    maxW: 3,
    minH: 1,
    maxH: 2,
    sizePresets: [
      { label: '微格 1×1', w: 1, h: 1 },
      { label: '横卡 2×1', w: 2, h: 1 },
    ],
  },
  'focus-reminder': {
    id: 'focus-reminder',
    title: '专注提醒',
    description: '一键开关按日程触发的轻柔桌面通知提醒',
    category: 'core',
    required: false,
    defaultW: 2,
    defaultH: 1,
    minW: 1,
    maxW: 3,
    minH: 1,
    maxH: 2,
    sizePresets: [
      { label: '微格 1×1', w: 1, h: 1 },
      { label: '标准 2×1', w: 2, h: 1 },
    ],
  },
  'today-courses': {
    id: 'today-courses',
    title: '今日课表',
    description: '联动课程表，速览今日上课节次、地点与下一节倒计时',
    category: 'schedule',
    required: false,
    defaultW: 3,
    defaultH: 2,
    minW: 2,
    maxW: 4,
    minH: 1,
    maxH: 4,
    sizePresets: [
      { label: '紧凑 2×2', w: 2, h: 2 },
      { label: '标准 3×2', w: 3, h: 2 },
      { label: '长列 2×3', w: 2, h: 3 },
    ],
  },
  'today-agenda': {
    id: 'today-agenda',
    title: '今日日程与任务',
    description: '汇总今日个人/工作室日程与待办任务，支持首页直接勾选完成',
    category: 'schedule',
    required: false,
    defaultW: 3,
    defaultH: 2,
    minW: 2,
    maxW: 4,
    minH: 1,
    maxH: 4,
    sizePresets: [
      { label: '紧凑 2×2', w: 2, h: 2 },
      { label: '标准 3×2', w: 3, h: 2 },
      { label: '长列 2×3', w: 2, h: 3 },
    ],
  },
  'weekly-ranking': {
    id: 'weekly-ranking',
    title: '本周专注排行',
    description: '实时展示本周工作室专注时长榜单与个人名次',
    category: 'studio',
    required: false,
    defaultW: 3,
    defaultH: 2,
    minW: 2,
    maxW: 4,
    minH: 2,
    maxH: 4,
    sizePresets: [
      { label: '紧凑 2×2', w: 2, h: 2 },
      { label: '标准 3×2', w: 3, h: 2 },
      { label: '长榜 2×3', w: 2, h: 3 },
    ],
  },
};

export const HOME_WIDGET_LIST: HomeWidgetDefinition[] = Object.values(HOME_WIDGET_CATALOG);

export const HOME_LAYOUT_PRESETS: HomeLayoutPreset[] = [
  {
    id: 'balanced',
    name: '均衡默认',
    description: '打卡、考核、乐币、值日、在岗伙伴与日程任务一屏尽览',
    baseCols: 6,
    baseRows: 4,
    items: [
      { id: 'punch-timer', x: 0, y: 0, w: 3, h: 2 },
      { id: 'weekly-progress', x: 3, y: 0, w: 2, h: 1 },
      { id: 'team-points', x: 5, y: 0, w: 1, h: 1 },
      { id: 'duty-roster', x: 3, y: 1, w: 3, h: 1 },
      { id: 'studio-presence', x: 0, y: 2, w: 3, h: 2 },
      { id: 'today-agenda', x: 3, y: 2, w: 3, h: 2 },
    ],
  },
  {
    id: 'campus',
    name: '课表学习流',
    description: '突出今日课表与待办任务，兼顾考勤计时与值日提醒',
    baseCols: 6,
    baseRows: 4,
    items: [
      { id: 'punch-timer', x: 0, y: 0, w: 3, h: 2 },
      { id: 'today-courses', x: 3, y: 0, w: 3, h: 2 },
      { id: 'duty-roster', x: 0, y: 2, w: 3, h: 1 },
      { id: 'weekly-progress', x: 0, y: 3, w: 3, h: 1 },
      { id: 'today-agenda', x: 3, y: 2, w: 3, h: 2 },
    ],
  },
  {
    id: 'studio',
    name: '工作室冲榜流',
    description: '聚焦打卡计时、本周专注排行与实时在岗氛围',
    baseCols: 6,
    baseRows: 4,
    items: [
      { id: 'punch-timer', x: 0, y: 0, w: 3, h: 2 },
      { id: 'weekly-ranking', x: 3, y: 0, w: 3, h: 2 },
      { id: 'studio-presence', x: 0, y: 2, w: 3, h: 2 },
      { id: 'weekly-progress', x: 3, y: 2, w: 2, h: 1 },
      { id: 'team-points', x: 5, y: 2, w: 1, h: 1 },
      { id: 'duty-roster', x: 3, y: 3, w: 3, h: 1 },
    ],
  },
];

export const DEFAULT_HOME_LAYOUT: HomeWidgetPlacement[] = HOME_LAYOUT_PRESETS[0]!.items.map(
  (item) => ({ ...item }),
);

export function createDefaultHomeLayoutDocument(): HomeLayoutDocument {
  return {
    version: HOME_GRID_STORAGE_VERSION,
    baseCols: DEFAULT_BASE_COLS,
    baseRows: DEFAULT_BASE_ROWS,
    items: DEFAULT_HOME_LAYOUT.map((item) => ({ ...item })),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function isHomeWidgetId(value: unknown): value is HomeWidgetId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(HOME_WIDGET_CATALOG, value);
}

/**
 * 根据当前画布容器的真实宽高计算列数与每格尺寸：
 * - 列数随窗口宽度动态伸缩（4 ~ 10 列）；
 * - 行高依据单元宽度按恒定比例计算（122 ~ 148px），不再随视口高度强行拉长变形，
 *   确保用户在任意窗口尺寸下看到的每个小组件比例一致、舒适耐看。
 */
export function computeGridMetrics(
  width: number,
  height: number,
  gap: number = HOME_GRID_GAP,
): HomeGridMetrics {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 980;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 600;

  const cols = clamp(
    Math.floor((safeWidth + gap) / (TARGET_CELL_WIDTH + gap)),
    HOME_GRID_MIN_COLS,
    HOME_GRID_MAX_COLS,
  );
  const cellWidth = Math.max(104, (safeWidth - gap * (cols - 1)) / cols);
  const cellHeight = clamp(Math.round(cellWidth * CELL_ASPECT_RATIO), MIN_CELL_HEIGHT, MAX_CELL_HEIGHT);
  const rows = Math.max(
    HOME_GRID_MIN_ROWS,
    Math.floor((safeHeight + gap) / (cellHeight + gap)),
  );

  return { cols, rows, gap, cellWidth, cellHeight };
}

/** 矩形相交判定（网格坐标系） */
export function rectsOverlap(
  a: Pick<HomeWidgetPlacement, 'x' | 'y' | 'w' | 'h'>,
  b: Pick<HomeWidgetPlacement, 'x' | 'y' | 'w' | 'h'>,
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function isWithinHorizontalBounds(
  rect: Pick<HomeWidgetPlacement, 'x' | 'y' | 'w' | 'h'>,
  cols: number,
  maxRows: number = HOME_GRID_MAX_ROWS,
): boolean {
  return rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= cols && rect.y + rect.h <= maxRows;
}

function hasAnyOverlap(
  candidate: Pick<HomeWidgetPlacement, 'x' | 'y' | 'w' | 'h'>,
  placed: readonly HomeWidgetPlacement[],
): boolean {
  return placed.some((other) => rectsOverlap(candidate, other));
}

/**
 * 扫描网格寻找第一个空闲位置（按行优先、从左到右 Top-Left 流式紧致排布），
 * 保持组件设定尺寸不拉伸，自动顺延到下方新行。
 */
function findFirstTopLeftSlot(
  w: number,
  h: number,
  placed: readonly HomeWidgetPlacement[],
  cols: number,
  maxSearchRows = HOME_GRID_MAX_ROWS,
): { x: number; y: number } {
  const safeW = clamp(w, 1, cols);
  const maxStartX = Math.max(0, cols - safeW);
  for (let y = 0; y <= Math.max(0, maxSearchRows - h); y += 1) {
    for (let x = 0; x <= maxStartX; x += 1) {
      if (!hasAnyOverlap({ x, y, w: safeW, h }, placed)) {
        return { x, y };
      }
    }
  }
  const bottom = placed.reduce((acc, item) => Math.max(acc, item.y + item.h), 0);
  return { x: 0, y: bottom };
}

/**
 * 寻找距离期望坐标 `(preferX, preferY)` 最近的合法空位（允许向下延展超过一页）。
 */
export function findNearestAvailableSlot(
  w: number,
  h: number,
  placed: readonly HomeWidgetPlacement[],
  cols: number,
  preferX = 0,
  preferY = 0,
  maxRows: number = HOME_GRID_MAX_ROWS,
): { x: number; y: number } {
  const safeW = clamp(w, 1, cols);
  const maxStartX = Math.max(0, cols - safeW);
  const currentMaxY = placed.reduce((acc, item) => Math.max(acc, item.y + item.h), 0);
  const searchLimitY = Math.min(Math.max(0, maxRows - h), Math.max(preferY + 4, currentMaxY + 2));

  let best: { x: number; y: number; dist: number } | null = null;
  for (let y = 0; y <= searchLimitY; y += 1) {
    for (let x = 0; x <= maxStartX; x += 1) {
      if (!hasAnyOverlap({ x, y, w: safeW, h }, placed)) {
        const dist = Math.abs(x - preferX) + Math.abs(y - preferY) * 1.15;
        if (
          !best ||
          dist < best.dist ||
          (dist === best.dist && (y < best.y || (y === best.y && x < best.x)))
        ) {
          best = { x, y, dist };
        }
      }
    }
  }

  if (best) return { x: best.x, y: best.y };
  return findFirstTopLeftSlot(safeW, h, placed, cols, maxRows);
}

/**
 * 将用户持久化的布局文档无损投影到当前窗口的 `cols` 列网格中：
 * - 严格保持每个小组件用户设定的 `(w, h)`，绝不擅自拉伸或缩放组件尺寸（仅在 `w > cols` 时做兜底夹紧）；
 * - 若当前列数等于用户编排时的基准列数且无冲突，100% 保持原坐标（支持多页）；
 * - 若窗口宽度变化导致列数改变，则按阅读顺序（y 优先、再 x）执行 Top-Left 流式自适应重排，
 *   自然折行或补位，绝不篡改组件大小；拉回原列数时无损恢复原排布。
 */
export function resolveViewportLayout(
  input: HomeLayoutDocument | readonly HomeWidgetPlacement[],
  cols: number,
  visibleRows: number,
): ResolvedViewportLayout {
  const doc: HomeLayoutDocument = Array.isArray(input)
    ? {
        version: HOME_GRID_STORAGE_VERSION,
        baseCols: Math.max(DEFAULT_BASE_COLS, ...input.map((i) => i.x + i.w)),
        baseRows: Math.max(DEFAULT_BASE_ROWS, ...input.map((i) => i.y + i.h)),
        items: [...input],
      }
    : (input as HomeLayoutDocument);

  const ordered = [...doc.items].sort((a, b) => a.y - b.y || a.x - b.x);

  // 情况 A：列数与用户编排时的基准列数一致 → 100% 原样保持用户坐标与组件尺寸（允许超过一页）
  if (cols === doc.baseCols) {
    const exactPlaced: HomeWidgetPlacement[] = [];
    let allValid = true;
    for (const item of ordered) {
      const def = HOME_WIDGET_CATALOG[item.id];
      if (!def) continue;
      const w = clamp(item.w, Math.min(def.minW, cols), Math.min(def.maxW, cols));
      const h = clamp(item.h, def.minH, def.maxH);
      const direct: HomeWidgetPlacement = { id: item.id, x: item.x, y: item.y, w, h };
      if (isWithinHorizontalBounds(direct, cols) && !hasAnyOverlap(direct, exactPlaced)) {
        exactPlaced.push(direct);
      } else {
        allValid = false;
        break;
      }
    }
    if (allValid) {
      const usedRows = Math.max(1, exactPlaced.reduce((acc, item) => Math.max(acc, item.y + item.h), 0));
      return {
        items: exactPlaced,
        cols,
        usedRows,
        effectiveRows: Math.max(visibleRows, usedRows),
        overflowed: usedRows > visibleRows,
      };
    }
  }

  // 情况 B：窗口列数发生变化 → 保持每个小组件用户设定的 (w, h) 不拉伸，仅按新列数做流式紧凑重排
  const reflowed: HomeWidgetPlacement[] = [];
  for (const item of ordered) {
    const def = HOME_WIDGET_CATALOG[item.id];
    if (!def) continue;

    // 严格保持用户设定尺寸，仅在极窄窗口单组件宽于总列数时最小限度夹紧到 cols
    const w = clamp(item.w, Math.min(def.minW, cols), Math.min(def.maxW, cols));
    const h = clamp(item.h, def.minH, def.maxH);
    const slot = findFirstTopLeftSlot(w, h, reflowed, cols);
    reflowed.push({ id: item.id, x: slot.x, y: slot.y, w, h });
  }

  const usedRows = Math.max(1, reflowed.reduce((acc, item) => Math.max(acc, item.y + item.h), 0));
  return {
    items: reflowed,
    cols,
    usedRows,
    effectiveRows: Math.max(visibleRows, usedRows),
    overflowed: usedRows > visibleRows,
  };
}

/**
 * 清洗并兜底持久化布局：
 * - 去重、过滤未知 ID、按定义范围修正 w/h；
 * - 强制补回任何缺失的核心必选组件（专注打卡、本周值日生）。
 */
export function sanitizeHomeLayout(rawItems: unknown): HomeWidgetPlacement[] {
  const seen = new Set<HomeWidgetId>();
  const cleaned: HomeWidgetPlacement[] = [];

  if (Array.isArray(rawItems)) {
    // 限制单次最多扫描 64 项，避免恶意超大 localStorage 数组阻塞渲染线程
    const bounded = rawItems.length > 64 ? rawItems.slice(0, 64) : rawItems;
    for (const entry of bounded) {
      if (!entry || typeof entry !== 'object') continue;
      const candidate = entry as Record<string, unknown>;
      if (!isHomeWidgetId(candidate.id) || seen.has(candidate.id)) continue;
      const def = HOME_WIDGET_CATALOG[candidate.id];
      const w = clamp(
        typeof candidate.w === 'number' && Number.isFinite(candidate.w)
          ? Math.round(candidate.w)
          : def.defaultW,
        def.minW,
        def.maxW,
      );
      const h = clamp(
        typeof candidate.h === 'number' && Number.isFinite(candidate.h)
          ? Math.round(candidate.h)
          : def.defaultH,
        def.minH,
        def.maxH,
      );
      // 严格钳位逻辑坐标上限，防止损坏或恶意的 localStorage 极大坐标触发海量网格扫描导致渲染进程卡死
      const x =
        typeof candidate.x === 'number' && Number.isFinite(candidate.x)
          ? clamp(Math.round(candidate.x), 0, Math.max(0, HOME_GRID_MAX_COLS - w))
          : 0;
      const y =
        typeof candidate.y === 'number' && Number.isFinite(candidate.y)
          ? clamp(Math.round(candidate.y), 0, Math.max(0, HOME_GRID_MAX_ROWS - h))
          : 0;

      seen.add(candidate.id);
      cleaned.push({ id: candidate.id, x, y, w, h });
    }
  }

  if (cleaned.length === 0) {
    return DEFAULT_HOME_LAYOUT.map((item) => ({ ...item }));
  }

  for (const def of HOME_WIDGET_LIST) {
    if (!def.required || seen.has(def.id)) continue;
    const cols = clamp(
      Math.max(DEFAULT_BASE_COLS, ...cleaned.map((item) => item.x + item.w)),
      HOME_GRID_MIN_COLS,
      HOME_GRID_MAX_COLS,
    );
    const slot = findFirstTopLeftSlot(def.defaultW, def.defaultH, cleaned, cols);
    cleaned.push({ id: def.id, x: slot.x, y: slot.y, w: def.defaultW, h: def.defaultH });
    seen.add(def.id);
  }

  return cleaned;
}

/** 清洗完整的持久化布局文档（兼容旧版本纯数组格式自动迁移），并用投影引擎保证零重叠与合法边界。 */
export function sanitizeHomeLayoutDocument(raw: unknown): HomeLayoutDocument {
  const buildNormalized = (
    items: HomeWidgetPlacement[],
    baseCols: number,
    baseRows: number,
  ): HomeLayoutDocument => {
    const resolved = resolveViewportLayout(
      { version: HOME_GRID_STORAGE_VERSION, baseCols, baseRows, items },
      baseCols,
      baseRows,
    );
    return {
      version: HOME_GRID_STORAGE_VERSION,
      baseCols,
      baseRows: clamp(Math.max(baseRows, resolved.usedRows), HOME_GRID_MIN_ROWS, HOME_GRID_MAX_ROWS),
      items: resolved.items,
    };
  };

  if (Array.isArray(raw)) {
    const items = sanitizeHomeLayout(raw);
    const baseCols = clamp(
      Math.max(DEFAULT_BASE_COLS, ...items.map((i) => i.x + i.w)),
      HOME_GRID_MIN_COLS,
      HOME_GRID_MAX_COLS,
    );
    const baseRows = clamp(
      Math.max(DEFAULT_BASE_ROWS, ...items.map((i) => i.y + i.h)),
      HOME_GRID_MIN_ROWS,
      HOME_GRID_MAX_ROWS,
    );
    return buildNormalized(items, baseCols, baseRows);
  }

  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const items = sanitizeHomeLayout(obj.items);
    const maxItemCol = Math.max(HOME_GRID_MIN_COLS, ...items.map((i) => i.x + i.w));
    const maxItemRow = Math.max(HOME_GRID_MIN_ROWS, ...items.map((i) => i.y + i.h));
    const baseCols =
      typeof obj.baseCols === 'number' && Number.isFinite(obj.baseCols)
        ? clamp(Math.round(obj.baseCols), HOME_GRID_MIN_COLS, HOME_GRID_MAX_COLS)
        : clamp(Math.max(DEFAULT_BASE_COLS, maxItemCol), HOME_GRID_MIN_COLS, HOME_GRID_MAX_COLS);
    const baseRows =
      typeof obj.baseRows === 'number' && Number.isFinite(obj.baseRows)
        ? clamp(Math.round(obj.baseRows), HOME_GRID_MIN_ROWS, HOME_GRID_MAX_ROWS)
        : clamp(Math.max(DEFAULT_BASE_ROWS, maxItemRow), HOME_GRID_MIN_ROWS, HOME_GRID_MAX_ROWS);

    return buildNormalized(items, baseCols, baseRows);
  }

  return createDefaultHomeLayoutDocument();
}

/**
 * 编辑态智能放置与跨页自动避让：
 * - 允许目标矩形或被撞避让的组件自然延展超过一页（上限 HOME_GRID_MAX_ROWS）；
 * - 若仅撞到 1 个组件且能塞进原位置，优先丝滑对调；否则为被撞组件寻找最近空位（支持向下顺延）。
 */
function placeWithSmartRelocate(
  items: readonly HomeWidgetPlacement[],
  targetId: HomeWidgetId,
  nextRect: HomeWidgetPlacement,
  cols: number,
  maxRows: number = HOME_GRID_MAX_ROWS,
): HomeWidgetPlacement[] | null {
  if (!isWithinHorizontalBounds(nextRect, cols, maxRows)) return null;

  const original = items.find((item) => item.id === targetId);
  if (!original) return null;

  const untouched: HomeWidgetPlacement[] = [nextRect];
  const displaced: HomeWidgetPlacement[] = [];

  for (const item of items) {
    if (item.id === targetId) continue;
    if (rectsOverlap(item, nextRect)) {
      displaced.push({ ...item });
    } else {
      untouched.push({ ...item });
    }
  }

  if (displaced.length === 0) {
    return untouched;
  }

  // 单组件碰撞：优先尝试丝滑互换
  if (displaced.length === 1) {
    const other = displaced[0]!;
    const swapped: HomeWidgetPlacement = {
      ...other,
      x: clamp(original.x, 0, Math.max(0, cols - other.w)),
      y: Math.max(0, original.y),
    };
    if (isWithinHorizontalBounds(swapped, cols, maxRows) && !hasAnyOverlap(swapped, untouched)) {
      return [...untouched, swapped];
    }
  }

  // 通用避让：允许顺延到下方新行，保证拖拽与缩放永远丝滑不卡死
  const placed = [...untouched];
  displaced.sort((a, b) => a.y - b.y || a.x - b.x);
  for (const other of displaced) {
    const slot = findNearestAvailableSlot(other.w, other.h, placed, cols, other.x, other.y, maxRows);
    placed.push({ ...other, x: slot.x, y: slot.y });
  }

  return placed;
}

export function moveHomeWidget(
  items: readonly HomeWidgetPlacement[],
  id: HomeWidgetId,
  targetX: number,
  targetY: number,
  cols: number,
  maxRows: number = HOME_GRID_MAX_ROWS,
): { ok: boolean; items: HomeWidgetPlacement[] } {
  const current = items.find((item) => item.id === id);
  if (!current) return { ok: false, items: [...items] };

  const clampedX = clamp(Math.round(targetX), 0, Math.max(0, cols - current.w));
  const clampedY = clamp(Math.round(targetY), 0, Math.max(0, maxRows - current.h));
  if (clampedX === current.x && clampedY === current.y) {
    return { ok: true, items: [...items] };
  }

  const next = placeWithSmartRelocate(
    items,
    id,
    { ...current, x: clampedX, y: clampedY },
    cols,
    maxRows,
  );

  if (!next) {
    return { ok: false, items: [...items] };
  }
  return { ok: true, items: next };
}

export function resizeHomeWidget(
  items: readonly HomeWidgetPlacement[],
  id: HomeWidgetId,
  rawW: number,
  rawH: number,
  cols: number,
  maxRows: number = HOME_GRID_MAX_ROWS,
): { ok: boolean; items: HomeWidgetPlacement[]; reason?: string } {
  const current = items.find((item) => item.id === id);
  const def = HOME_WIDGET_CATALOG[id];
  if (!current || !def) {
    return { ok: false, items: [...items], reason: '未找到该小组件' };
  }

  const nextW = clamp(Math.round(rawW), Math.min(def.minW, cols), Math.min(def.maxW, cols));
  const nextH = clamp(Math.round(rawH), def.minH, def.maxH);
  const nextX = clamp(current.x, 0, Math.max(0, cols - nextW));
  const nextY = clamp(current.y, 0, Math.max(0, maxRows - nextH));

  if (nextW === current.w && nextH === current.h && nextX === current.x && nextY === current.y) {
    return { ok: true, items: [...items] };
  }

  const next = placeWithSmartRelocate(
    items,
    id,
    { ...current, x: nextX, y: nextY, w: nextW, h: nextH },
    cols,
    maxRows,
  );

  if (!next) {
    return {
      ok: false,
      items: [...items],
      reason: '已超出画布最大支持尺寸范围',
    };
  }

  return { ok: true, items: next };
}

export function addHomeWidget(
  items: readonly HomeWidgetPlacement[],
  id: HomeWidgetId,
  cols: number,
  _visibleRows?: number,
): { ok: boolean; items: HomeWidgetPlacement[]; reason?: string } {
  const def = HOME_WIDGET_CATALOG[id];
  if (!def) {
    return { ok: false, items: [...items], reason: '未知小组件类型' };
  }
  if (items.some((item) => item.id === id)) {
    return { ok: false, items: [...items], reason: '该小组件已在看板中' };
  }

  // 严格按组件默认大小加入（仅当默认宽超过当前列数时夹紧到 cols），允许自然追加到下方新行
  const w = clamp(def.defaultW, Math.min(def.minW, cols), Math.min(def.maxW, cols));
  const h = clamp(def.defaultH, def.minH, def.maxH);
  const slot = findFirstTopLeftSlot(w, h, items, cols);

  return {
    ok: true,
    items: [...items, { id, x: slot.x, y: slot.y, w, h }],
  };
}

export function removeHomeWidget(
  items: readonly HomeWidgetPlacement[],
  id: HomeWidgetId,
): { ok: boolean; items: HomeWidgetPlacement[]; reason?: string } {
  const def = HOME_WIDGET_CATALOG[id];
  if (def?.required) {
    return {
      ok: false,
      items: [...items],
      reason: `「${def.title}」为核心必选组件，不可删除`,
    };
  }
  return {
    ok: true,
    items: items.filter((item) => item.id !== id),
  };
}

/** 构造按账号隔离的本地布局存储键 */
export function buildHomeLayoutStorageKey(subject: string | null | undefined): string {
  const safeSubject = subject && subject.trim() ? subject.trim() : 'guest';
  return `orbit:home-widgets:v${HOME_GRID_STORAGE_VERSION}:${safeSubject}`;
}
