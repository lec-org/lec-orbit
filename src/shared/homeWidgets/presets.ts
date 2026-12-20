import {
  DEFAULT_BASE_COLS,
  DEFAULT_BASE_ROWS,
  HOME_GRID_STORAGE_VERSION,
} from './constants';
import type { HomeLayoutDocument, HomeLayoutPreset, HomeWidgetPlacement } from './types';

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
