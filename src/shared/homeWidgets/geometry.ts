import {
  DEFAULT_BASE_COLS,
  DEFAULT_BASE_ROWS,
  HOME_GRID_GAP,
  HOME_GRID_MAX_COLS,
  HOME_GRID_MAX_ROWS,
  HOME_GRID_MIN_COLS,
  HOME_GRID_MIN_ROWS,
} from './constants';
import { HOME_WIDGET_CATALOG } from './catalog';
import type {
  HomeGridMetrics,
  HomeWidgetId,
  HomeWidgetPlacement,
} from './types';

/** 目标单元基准宽（px）与行高夹紧区间：保证在窄窗/标准窗/超宽屏下每格比例都精致稳定。 */
const TARGET_CELL_WIDTH = 152;
const MIN_CELL_HEIGHT = 122;
const MAX_CELL_HEIGHT = 148;
const CELL_ASPECT_RATIO = 0.86;

export function clamp(value: number, min: number, max: number): number {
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

export function isWithinHorizontalBounds(
  rect: Pick<HomeWidgetPlacement, 'x' | 'y' | 'w' | 'h'>,
  cols: number,
  maxRows: number = HOME_GRID_MAX_ROWS,
): boolean {
  return rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= cols && rect.y + rect.h <= maxRows;
}

export function hasAnyOverlap(
  candidate: Pick<HomeWidgetPlacement, 'x' | 'y' | 'w' | 'h'>,
  placed: readonly HomeWidgetPlacement[],
): boolean {
  return placed.some((other) => rectsOverlap(candidate, other));
}

/**
 * 扫描网格寻找第一个空闲位置（按行优先、从左到右 Top-Left 流式紧致排布），
 * 保持组件设定尺寸不拉伸，自动顺延到下方新行。
 */
export function findFirstTopLeftSlot(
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
