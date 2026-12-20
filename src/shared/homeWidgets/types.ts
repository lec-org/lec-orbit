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
