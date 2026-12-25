import {
  DEFAULT_BASE_COLS,
  DEFAULT_BASE_ROWS,
  HOME_GRID_MIN_COLS,
  HOME_GRID_MAX_COLS,
  HOME_GRID_MIN_ROWS,
  HOME_GRID_MAX_ROWS,
  HOME_GRID_STORAGE_VERSION,
} from './constants';
import { HOME_WIDGET_CATALOG, HOME_WIDGET_LIST } from './catalog';
import { DEFAULT_HOME_LAYOUT, createDefaultHomeLayoutDocument } from './presets';
import {
  clamp,
  findFirstTopLeftSlot,
  hasAnyOverlap,
  isHomeWidgetId,
  isWithinHorizontalBounds,
} from './geometry';
import type {
  HomeLayoutDocument,
  HomeWidgetId,
  HomeWidgetPlacement,
  ResolvedViewportLayout,
} from './types';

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
