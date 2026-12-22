import { describe, it } from 'bun:test';
import {
  assertSameValue,
  captureStep,
  makeSeededRng,
  normalizeValue,
  type StepOutcome,
} from '../../server/specs/differential/harness';

/**
 * 差分测试（Differential Testing）：首页自由小组件看板引擎 homeWidgets 旧实现 vs 当前实现。
 * 纯函数无外部依赖，覆盖全部导出 API、边界/恶意输入与固定种子随机编辑序列。
 */

type Step = (mod: any) => unknown;

function createSteps(): Step[] {
  return [
    (m) => ({
      constants: [
        m.HOME_GRID_STORAGE_VERSION,
        m.HOME_GRID_GAP,
        m.HOME_GRID_MIN_COLS,
        m.HOME_GRID_MAX_COLS,
        m.HOME_GRID_MIN_ROWS,
        m.HOME_GRID_MAX_ROWS,
        m.DEFAULT_BASE_COLS,
        m.DEFAULT_BASE_ROWS,
      ],
      catalogKeys: Object.keys(m.HOME_WIDGET_CATALOG),
      catalog: m.HOME_WIDGET_CATALOG,
      list: m.HOME_WIDGET_LIST,
      presets: m.HOME_LAYOUT_PRESETS,
      defaultLayout: m.DEFAULT_HOME_LAYOUT,
      defaultDoc: m.createDefaultHomeLayoutDocument(),
    }),

    (m) => {
      const values = [
        'punch-timer', 'duty-roster', 'weekly-ranking', 'unknown', '', null, undefined, 1,
        {}, [], 'toString', '__proto__', 'constructor',
      ];
      return values.map((value) => [value, m.isHomeWidgetId(value)]);
    },

    (m) => {
      const inputs: Array<[number, number, number?]> = [
        [680, 440], [980, 600], [980, 1400], [1680, 920], [0, 0], [-100, -200],
        [Number.NaN, 600], [320, 200], [4000, 2000], [980, 600, 0], [980, 600, 24],
        [Infinity, 600], [980, Infinity], [100, 100],
      ];
      return inputs.map((args) => m.computeGridMetrics(...args));
    },

    (m) => {
      const rects = [
        { x: 0, y: 0, w: 3, h: 2 }, { x: 2, y: 1, w: 3, h: 2 }, { x: 3, y: 0, w: 2, h: 1 },
        { x: 5, y: 0, w: 1, h: 1 }, { x: 0, y: 2, w: 3, h: 2 }, { x: -1, y: -1, w: 2, h: 2 },
      ];
      const out = [];
      for (let i = 0; i < rects.length; i += 1) {
        for (let j = 0; j < rects.length; j += 1) {
          out.push([i, j, m.rectsOverlap(rects[i], rects[j])]);
        }
      }
      return out;
    },

    (m) => {
      const placed = [
        { id: 'punch-timer', x: 0, y: 0, w: 3, h: 2 },
        { id: 'weekly-progress', x: 3, y: 0, w: 2, h: 1 },
        { id: 'team-points', x: 5, y: 0, w: 1, h: 1 },
        { id: 'duty-roster', x: 3, y: 1, w: 3, h: 1 },
        { id: 'studio-presence', x: 0, y: 2, w: 3, h: 2 },
      ];
      const cases = [
        [2, 1, placed, 6, 0, 0, m.HOME_GRID_MAX_ROWS],
        [3, 2, placed, 6, 3, 2, m.HOME_GRID_MAX_ROWS],
        [4, 2, placed, 4, 0, 0, m.HOME_GRID_MAX_ROWS],
        [1, 1, [], 4, 0, 0, 10],
        [10, 4, placed, 4, 2, 3, 8],
        [0, 0, placed, 6, 99, 99, m.HOME_GRID_MAX_ROWS],
        [3, 2, placed, 6, 0, 0, 3],
      ];
      return cases.map((args) => m.findNearestAvailableSlot(...args));
    },

    (m) => {
      const results: unknown[] = [];
      for (const preset of m.HOME_LAYOUT_PRESETS) {
        const doc = {
          version: 2, baseCols: preset.baseCols, baseRows: preset.baseRows, items: preset.items,
        };
        for (const cols of [4, 5, 6, 7, 8, 10]) {
          for (const visibleRows of [3, 4]) {
            results.push(m.resolveViewportLayout(doc, cols, visibleRows));
          }
        }
      }
      results.push(m.resolveViewportLayout(m.DEFAULT_HOME_LAYOUT, 6, 4));
      results.push(m.resolveViewportLayout([], 6, 4));
      results.push(m.resolveViewportLayout([
        { id: 'punch-timer', x: 0, y: 0, w: 99, h: 99 },
        { id: 'unknown', x: 0, y: 0, w: 2, h: 1 },
        { id: 'today-courses', x: 6, y: 5, w: 4, h: 4 },
      ], 4, 3));
      results.push(m.resolveViewportLayout({
        version: 2,
        baseCols: 6,
        baseRows: 4,
        items: [
          { id: 'punch-timer', x: 0, y: 0, w: 3, h: 2 },
          { id: 'weekly-progress', x: 1, y: 1, w: 2, h: 1 },
          { id: 'team-points', x: 5, y: 0, w: 1, h: 1 },
        ],
      }, 6, 4));
      results.push(m.resolveViewportLayout({
        version: 2,
        baseCols: 6,
        baseRows: 4,
        items: [
          { id: 'punch-timer', x: 4, y: 0, w: 3, h: 2 },
          { id: 'team-points', x: 5, y: 0, w: 1, h: 1 },
        ],
      }, 6, 4));
      return results;
    },

    (m) => {
      const rawCases = [
        null,
        undefined,
        'invalid',
        42,
        [],
        [{ id: 'punch-timer', x: 0, y: 0, w: 3, h: 2 }],
        [
          { id: 'punch-timer', x: 0, y: 0, w: 3, h: 2 },
          { id: 'punch-timer', x: 1, y: 0, w: 2, h: 1 },
          { id: 'unknown', x: 0, y: 0, w: 2, h: 1 },
          { id: 'team-points', x: -5, y: -8, w: 999, h: 999 },
          { id: 'today-courses', x: 1e9, y: 1e9, w: 3, h: 2 },
          { id: 'weekly-progress', x: Number.NaN, y: Infinity, w: Number.NaN, h: Infinity },
          { id: 'focus-reminder', x: 2.6, y: 3.4, w: 2.4, h: 1.6 },
          null,
          'str',
          [],
        ],
        Array.from({ length: 80 }, (_, index) => ({
          id: index % 2 === 0 ? 'team-points' : 'focus-reminder',
          x: index, y: index, w: 1, h: 1,
        })),
        [{ id: 'duty-roster', x: 0, y: 0, w: 2, h: 1 }],
      ];
      const sanitized = rawCases.map((raw) => m.sanitizeHomeLayout(raw));
      const documents = [
        ...rawCases,
        { version: 99, baseCols: 2, baseRows: 1, items: [] },
        { baseCols: 99, baseRows: 0, items: rawCases[6] },
        { baseCols: Number.NaN, baseRows: Infinity, items: rawCases[6] },
        { baseCols: 6.4, baseRows: 4.6, items: rawCases[6] },
        { items: rawCases[6] },
      ].map((raw) => m.sanitizeHomeLayoutDocument(raw));
      return { sanitized, documents };
    },

    (m) => {
      const base = m.DEFAULT_HOME_LAYOUT;
      const results: unknown[] = [];
      const moves: Array<[any, any, number, number, number, number?]> = [
        [base, 'punch-timer', 0, 0, 6],
        [base, 'punch-timer', 1, 0, 6],
        [base, 'punch-timer', 5, 0, 6],
        [base, 'team-points', 0, 5, 6],
        [base, 'missing', 0, 0, 6],
        [base, 'team-points', 99, -5, 6],
        [base, 'team-points', 0, 39, 6],
        [base, 'team-points', 0, 40, 6],
        [base, 'studio-presence', 3, 2, 4],
        [base, 'today-agenda', 0, 0, 6, 4],
        [base, 'team-points', 4, 3, 6, 4],
      ];
      for (const args of moves) results.push(['move', args.slice(1), m.moveHomeWidget(...args)]);
      const resizes: Array<[any, any, number, number, number, number?]> = [
        [base, 'punch-timer', 4, 2, 6],
        [base, 'punch-timer', 3, 2, 6],
        [base, 'punch-timer', 99, 99, 6],
        [base, 'punch-timer', 0, 0, 4],
        [base, 'today-agenda', 4, 4, 6],
        [base, 'missing', 2, 2, 6],
        [base, 'weekly-progress', 2, 1, 6, 2],
        [base, 'punch-timer', 6, 4, 6, 4],
        [base, 'team-points', 3, 2, 6],
      ];
      for (const args of resizes) results.push(['resize', args.slice(1), m.resizeHomeWidget(...args)]);
      const adds: Array<[any, any, number, number?]> = [
        [base, 'today-courses', 6],
        [base, 'today-courses', 6],
        [base, 'unknown', 6],
        [base, 'today-courses', 4],
        [base, 'today-agenda', 2],
        [base, 'weekly-ranking', 4, 1],
      ];
      for (const args of adds) results.push(['add', args.slice(1), m.addHomeWidget(...args)]);
      const removes: Array<[any, any]> = [
        [base, 'punch-timer'],
        [base, 'duty-roster'],
        [base, 'team-points'],
        [base, 'unknown'],
        [base, 'today-courses'],
      ];
      for (const args of removes) results.push(['remove', args.slice(1), m.removeHomeWidget(...args)]);
      const keys = [null, undefined, '', '   ', 'alice', '  bob  ', 'A:B'];
      results.push(['keys', keys.map((key) => m.buildHomeLayoutStorageKey(key))]);
      return results;
    },

    (m) => {
      const rng = makeSeededRng(20261220);
      const ids = m.HOME_WIDGET_LIST.map((item: any) => item.id);
      let items = m.createDefaultHomeLayoutDocument().items;
      const log: unknown[] = [];
      for (let i = 0; i < 120; i += 1) {
        const op = rng.randomInt(5);
        const id = ids[rng.randomInt(ids.length)];
        const cols = 4 + rng.randomInt(7);
        if (op === 0) {
          const result = m.moveHomeWidget(items, id, rng.randomInt(cols + 2), rng.randomInt(14), cols);
          log.push(['move', id, cols, result]);
          if (result.ok) items = result.items;
        } else if (op === 1) {
          const result = m.resizeHomeWidget(items, id, 1 + rng.randomInt(6), 1 + rng.randomInt(4), cols);
          log.push(['resize', id, cols, result]);
          if (result.ok) items = result.items;
        } else if (op === 2) {
          const result = m.addHomeWidget(items, id, cols);
          log.push(['add', id, cols, result]);
          if (result.ok) items = result.items;
        } else if (op === 3) {
          const result = m.removeHomeWidget(items, id);
          log.push(['remove', id, result]);
          if (result.ok) items = result.items;
        } else {
          const doc = m.sanitizeHomeLayoutDocument({ version: 2, baseCols: cols, baseRows: 4, items });
          const resolved = m.resolveViewportLayout(doc, 4 + rng.randomInt(7), 3 + rng.randomInt(3));
          log.push(['resolve', cols, doc, resolved]);
        }
      }
      return { items, log };
    },
  ];
}

function runScenario(mod: any): StepOutcome[] {
  const outcomes: StepOutcome[] = [];
  for (const step of createSteps()) {
    outcomes.push(captureStep(() => normalizeValue(step(mod))));
  }
  return outcomes;
}

describe('差分：homeWidgets 固定特征场景', () => {
  it('全部导出 API、边界输入与固定种子编辑序列与旧实现一致', async () => {
    const legacy = await import('./legacy/homeWidgets.legacy');
    const current = await import('../../src/shared/homeWidgets');
    const legacyRun = runScenario(legacy);
    const currentRun = runScenario(current);
    assertSameValue(legacyRun, currentRun, 'homeWidgets 固定场景输出');
  });
});
