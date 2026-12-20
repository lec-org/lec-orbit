import {
  HOME_GRID_MAX_ROWS,
  HOME_GRID_STORAGE_VERSION,
} from './constants';
import { HOME_WIDGET_CATALOG } from './catalog';
import {
  clamp,
  findFirstTopLeftSlot,
  findNearestAvailableSlot,
  hasAnyOverlap,
  isWithinHorizontalBounds,
  rectsOverlap,
} from './geometry';
import type { HomeWidgetId, HomeWidgetPlacement } from './types';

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
