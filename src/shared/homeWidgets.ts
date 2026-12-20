export type {
  HomeWidgetId,
  HomeWidgetSizePreset,
  HomeWidgetDefinition,
  HomeWidgetPlacement,
  HomeLayoutDocument,
  HomeGridMetrics,
  ResolvedViewportLayout,
  HomeLayoutPreset,
} from './homeWidgets/types';
export {
  HOME_GRID_STORAGE_VERSION,
  HOME_GRID_GAP,
  HOME_GRID_MIN_COLS,
  HOME_GRID_MAX_COLS,
  HOME_GRID_MIN_ROWS,
  HOME_GRID_MAX_ROWS,
  DEFAULT_BASE_COLS,
  DEFAULT_BASE_ROWS,
} from './homeWidgets/constants';
export { HOME_WIDGET_CATALOG, HOME_WIDGET_LIST } from './homeWidgets/catalog';
export {
  HOME_LAYOUT_PRESETS,
  DEFAULT_HOME_LAYOUT,
  createDefaultHomeLayoutDocument,
} from './homeWidgets/presets';
export {
  isHomeWidgetId,
  computeGridMetrics,
  rectsOverlap,
  findNearestAvailableSlot,
} from './homeWidgets/geometry';
export {
  resolveViewportLayout,
  sanitizeHomeLayout,
  sanitizeHomeLayoutDocument,
} from './homeWidgets/layout';
export {
  moveHomeWidget,
  resizeHomeWidget,
  addHomeWidget,
  removeHomeWidget,
  buildHomeLayoutStorageKey,
} from './homeWidgets/edit';
