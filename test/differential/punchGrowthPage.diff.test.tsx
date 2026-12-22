import { describe, it, mock, spyOn, jest } from 'bun:test';
import { act } from 'react';
import {
  assertSameValue,
  normalizeValue,
  type StepOutcome,
} from '../../server/specs/differential/harness';

const FIXED_NOW = new Date('2026-12-20T04:00:00.000Z');

const memberA: any = {
  authenticated: true,
  profile: {
    subject: 'A',
    username: 'alice',
    name: 'Alice',
    avatar: 'https://a.test/avatar.png',
    organizations: ['lec-studio'],
    organizationRoles: ['lec-studio:Admin'],
    roles: ['member'],
  },
  isStudioMember: true,
  isAdmin: false,
  permissions: ['punch:member:manage'],
};

type World = {
  trace: unknown[];
  toasts: Array<{ title?: string; description?: string; tone?: string }>;
  drafts: Record<string, { week: string; content: string; updatedAt: number }>;
  weeklyReport: any;
  savedReports: Array<{ week: string; content: string }>;
  titles: any;
  historyError: boolean;
  dom: any;
  root: any;
  el: any;
};

let world: World;
let bridgeTarget: any;
let modules: any;

function serialize(value: unknown, depth = 0): unknown {
  if (depth > 10) return '[depth]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'function') return '[fn]';
  if (typeof value !== 'object') return value;
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (Array.isArray(value)) return value.map((item) => serialize(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    out[key] = serialize((value as Record<string, unknown>)[key], depth + 1);
  }
  return out;
}

function traceCall(name: string, args: unknown[]) {
  world.trace.push([name, serialize(args)]);
}

function flush() {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

async function flushUi(rounds = 5) {
  for (let index = 0; index < rounds; index += 1) {
    await act(async () => {
      await flush();
    });
  }
}

function normalizeHtml(html: string): string {
  const ids = new Map<string, string>();
  let next = 0;
  const idFor = (raw: string) => {
    if (!ids.has(raw)) ids.set(raw, `__id${next++}__`);
    return ids.get(raw)!;
  };
  return html.replace(
    /\b(id|for|aria-controls|aria-labelledby|aria-describedby)="([^"]*)"/g,
    (_match, attr, value) => {
      const mapped = attr.startsWith('aria-')
        ? value.split(/\s+/).map((token: string) => (token ? idFor(token) : token)).join(' ')
        : idFor(value);
      return `${attr}="${mapped}"`;
    },
  );
}

function domHtml() {
  return normalizeHtml(world.dom.document.body.innerHTML);
}

function snapshotState(store: any) {
  return serialize(store.getState());
}

function visibleElements<T extends Element = HTMLElement>(selector: string): T[] {
  return [...world.dom.document.querySelectorAll<T>(selector)].filter(
    (element) => !element.closest('[hidden]'),
  );
}

function buttonByText(text: string): HTMLButtonElement {
  const buttons = visibleElements<HTMLButtonElement>('button');
  const exact = buttons.find((button) => button.textContent?.replace(/\s+/g, ' ').trim() === text);
  if (exact) return exact;
  const partial = buttons.find((button) => button.textContent?.includes(text));
  if (partial) return partial;
  throw new Error(`找不到按钮：${text}`);
}

async function click(fn: () => HTMLElement) {
  await act(async () => {
    fn().click();
    await flush();
  });
  await flushUi(2);
}

function setTextControlValue(element: HTMLElement, value: string, tag: 'input' | 'textarea') {
  const proto = tag === 'textarea'
    ? world.dom.HTMLTextAreaElement.prototype
    : world.dom.HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  descriptor!.set!.call(element, value);
  element.dispatchEvent(new world.dom.Event('input', { bubbles: true }));
}

function makeSection(name: string, overrides: Record<string, (...args: any[]) => any> = {}) {
  const wrapped: Record<string, any> = {};
  for (const [key, fn] of Object.entries(overrides)) {
    wrapped[key] = (...args: unknown[]) => {
      traceCall(`bridge.${name}.${key}`, args);
      return fn(...args);
    };
  }
  return new Proxy(wrapped, {
    get(target, prop) {
      if (typeof prop !== 'string') return (target as any)[prop];
      if (prop in target) return target[prop];
      if (prop === 'then') return undefined;
      return (...args: unknown[]) => {
        traceCall(`bridge.${name}.${prop}`, args);
        return Promise.resolve(undefined);
      };
    },
  });
}

function makeBridge() {
  return {
    platform: 'win32',
    isPackaged: false,
    storage: makeSection('storage', {
      getWeeklyDraft: (week: string) => Promise.resolve(world.drafts[week] ?? null),
      saveWeeklyDraft: (week: string, content: string) => {
        const saved = { week, content, updatedAt: Date.now() };
        world.drafts[week] = saved;
        return Promise.resolve(saved);
      },
    }),
    system: makeSection('system'),
    doc: makeSection('doc'),
    auth: makeSection('auth', {
      onStateChanged: () => () => undefined,
    }),
  };
}

function createTitles() {
  const badge = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id,
    name,
    description: `${name}说明`,
    proposer: 'Alice',
    category: 'honor',
    forced: false,
    hideable: false,
    stackable: true,
    unlockCount: 1,
    icon: 'crown',
    theme: 'amber',
    unlocked: true,
    equipped: false,
    hidden: false,
    stackRuleText: '每 5 次升阶',
    progressText: '已解锁',
    ...extra,
  });
  return {
    weekKey: '2026-W51',
    eligible: true,
    equippedTitleId: 't1',
    hiddenTitleIds: [],
    displayTitles: [
      { id: 't1', name: '晨星', description: '晨星说明', proposer: 'Alice', category: 'honor', forced: false, icon: 'crown', theme: 'amber' },
    ],
    catalog: [
      badge('t1', '晨星', { equipped: true }),
      badge('t2', '夜航', { hideable: true, unlockCount: 7, progressText: '累计 7 次' }),
      badge('t3', '隐藏', {
        forced: true,
        unlocked: false,
        equipped: false,
        stackable: false,
        unlockCount: 0,
        progressText: '未解锁',
      }),
    ],
  } as any;
}

function createWorld(): Omit<World, 'dom' | 'root' | 'el'> {
  return {
    trace: [],
    toasts: [],
    drafts: {},
    weeklyReport: null,
    savedReports: [],
    titles: createTitles(),
    historyError: false,
  };
}

mock.module('@/services/orbitToast', () => ({
  notifyToast: (options: any) => {
    world.toasts.push({ title: options?.title, description: options?.description, tone: options?.tone });
    world.trace.push([
      'notifyToast',
      serialize({
        tone: options?.tone ?? 'info',
        title: options?.title,
        description: options?.description,
        duration: options?.duration,
        actionLabel: options?.action?.label,
      }),
    ]);
  },
  toast: () => undefined,
  notifyLoading: () => undefined,
}));

async function setupDom() {
  const { Window } = await import('happy-dom');
  const dom = new Window({ url: 'http://localhost/' });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: dom });
  for (const key of Object.getOwnPropertyNames(dom)) {
    if (
      /^HTML|^SVG/.test(key) ||
      ['Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'Node', 'Element', 'MutationObserver', 'DOMRect', 'CSS', 'ShadowRoot'].includes(key)
    ) {
      Object.defineProperty(globalThis, key, { configurable: true, value: (dom as any)[key] });
    }
  }
  class FakeResizeObserver {
    constructor(private readonly callback: (entries: any[]) => void) {}
    observe() {
      this.callback([{ contentRect: { width: 1200, height: 800 } }]);
    }
    unobserve() {}
    disconnect() {}
  }
  Object.assign(globalThis, {
    document: dom.document,
    ResizeObserver: FakeResizeObserver,
    getComputedStyle: (dom as any).getComputedStyle.bind(dom),
    requestAnimationFrame: (dom as any).requestAnimationFrame.bind(dom),
    cancelAnimationFrame: (dom as any).cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  return dom;
}

async function ensureModules() {
  if (modules) return modules;
  const { createRoot } = await import('react-dom/client');
  const [legacyPage, currentPage, storeModule, punchApiModule] = await Promise.all([
    import('./legacy/punchGrowthPage.legacy'),
    import('../../src/pages/punch-growth'),
    import('@/stores/useOrbitStore'),
    import('@/services/punchApi'),
  ]);
  const { punchApi } = punchApiModule;
  spyOn(punchApi, 'fetchMyWeeklyHistory').mockImplementation(((...args: any[]) => {
    traceCall('punchApi.fetchMyWeeklyHistory', args);
    if (world.historyError) return Promise.reject(new Error('history failed'));
    return Promise.resolve([
      { weekKey: '2026-12-07', totalDurationSeconds: 7200, weeklyGoalSeconds: 14400, assessmentComplete: false, sessionsCount: 2 },
      { weekKey: '2026-12-14', totalDurationSeconds: 10000, weeklyGoalSeconds: 14400, assessmentComplete: true, sessionsCount: 3 },
    ]);
  }) as any);
  spyOn(punchApi, 'fetchMyRecords').mockImplementation(((...args: any[]) => {
    traceCall('punchApi.fetchMyRecords', args);
    if (args[1] > 1) return Promise.resolve([]);
    return Promise.resolve([
      { id: 'r1', checkInTime: '2026-12-19T01:00:00.000Z', checkOutTime: '2026-12-19T02:00:00.000Z', durationSeconds: 3600, status: 'completed' },
      { id: 'r2', checkInTime: '2026-12-20T01:30:00.000Z', checkOutTime: null, durationSeconds: 1800, status: 'active' },
    ]);
  }) as any);
  spyOn(punchApi, 'fetchWeeklyReport').mockImplementation(((...args: any[]) => {
    traceCall('punchApi.fetchWeeklyReport', args);
    return Promise.resolve(world.weeklyReport);
  }) as any);
  spyOn(punchApi, 'saveWeeklyReport').mockImplementation(((...args: any[]) => {
    traceCall('punchApi.saveWeeklyReport', args);
    world.savedReports.push({ week: args[0], content: args[1] });
    return Promise.resolve({
      week: args[0],
      weekKey: args[0],
      content: args[1],
      status: 'generated',
      submittedAt: '2026-12-20T04:30:00.000Z',
      updatedAt: '2026-12-20T04:30:00.000Z',
    });
  }) as any);
  spyOn(punchApi, 'equipTitle').mockImplementation(((...args: any[]) => {
    traceCall('punchApi.equipTitle', args);
    const titleId = args[0];
    world.titles = {
      ...world.titles,
      equippedTitleId: titleId,
      catalog: world.titles.catalog.map((item: any) => ({ ...item, equipped: item.id === titleId })),
      displayTitles: titleId
        ? [{
            id: world.titles.catalog.find((item: any) => item.id === titleId).id,
            name: world.titles.catalog.find((item: any) => item.id === titleId).name,
            description: '说明',
            proposer: 'Alice',
            category: 'honor',
            forced: false,
            icon: 'crown',
            theme: 'amber',
          }]
        : [],
    };
    return Promise.resolve(world.titles);
  }) as any);
  spyOn(punchApi, 'setTitleVisibility').mockImplementation(((...args: any[]) => {
    traceCall('punchApi.setTitleVisibility', args);
    const [titleId, hidden] = args;
    world.titles = {
      ...world.titles,
      catalog: world.titles.catalog.map((item: any) =>
        item.id === titleId ? { ...item, hidden } : item),
    };
    return Promise.resolve(world.titles);
  }) as any);
  spyOn(punchApi, 'fetchDashboardToday').mockImplementation(((...args: any[]) => {
    traceCall('punchApi.fetchDashboardToday', args);
    return Promise.reject(new Error('dashboard skipped'));
  }) as any);
  spyOn(punchApi, 'fetchNetworkStatus').mockImplementation(((...args: any[]) => {
    traceCall('punchApi.fetchNetworkStatus', args);
    return Promise.resolve({ allowed: true, reason: '', wifiFingerprintEnabled: false });
  }) as any);
  modules = {
    legacyPage,
    currentPage,
    store: storeModule.useOrbitStore,
    createRoot,
  };
  return modules;
}

async function mountPage(Page: any) {
  const el = world.dom.document.createElement('div');
  world.dom.document.body.append(el);
  const root = modules.createRoot(el);
  world.root = root;
  world.el = el;
  await act(async () => {
    root.render(<Page />);
    await flush();
  });
  await flushUi(4);
}

async function unmountPage() {
  if (!world.root) return;
  await act(async () => {
    world.root.unmount();
    world.el.remove();
    await flush();
  });
  world.root = null;
}

function buildSteps(): Array<(ctx: { store: any }) => unknown> {
  return [
    // 1. 初始渲染与历史图表
    ({ store }) => ({ html: domHtml(), state: snapshotState(store) }),

    // 2. 打卡明细侧栏：打开 / 关闭
    async () => {
      await click(() => buttonByText('打卡明细'));
      await flushUi(3);
      const open = domHtml();
      const close = visibleElements<HTMLButtonElement>('button').find(
        (button) => button.getAttribute('aria-label') === '收起侧栏',
      );
      if (!close) throw new Error('找不到收起侧栏按钮');
      await click(() => close);
      return { open, closed: domHtml() };
    },

    // 3. 称号图鉴：规则展开/收起、佩戴、关闭展示、恢复自动
    async ({ store }) => {
      await click(() => buttonByText('称号图鉴'));
      await flushUi(3);
      const open = domHtml();
      const rules = visibleElements<HTMLButtonElement>('button').find(
        (button) => button.textContent?.includes('成就升阶规则详情'),
      );
      if (rules) await click(() => rules);
      const rulesCollapsed = domHtml();
      await click(() => buttonByText('佩戴'));
      await flushUi(3);
      const equipped = { html: domHtml(), titles: serialize(store.getState().myTitles) };
      await click(() => buttonByText('关闭展示'));
      await flushUi(3);
      const hidden = { html: domHtml(), titles: serialize(store.getState().myTitles) };
      await click(() => buttonByText('恢复自动'));
      await flushUi(3);
      const auto = { html: domHtml(), titles: serialize(store.getState().myTitles) };
      const close = visibleElements<HTMLButtonElement>('button').find(
        (button) => button.getAttribute('aria-label') === '收起侧栏',
      );
      if (close) await click(() => close);
      return { open, rulesCollapsed, equipped, hidden, auto };
    },

    // 4. 历史考核侧栏：周下钻与查看全部
    async () => {
      await click(() => buttonByText('历史考核'));
      await flushUi(3);
      const open = domHtml();
      await click(() => buttonByText('2026-12-14'));
      await flushUi(3);
      const drill = domHtml();
      const showAll = visibleElements<HTMLButtonElement>('button').find(
        (button) => button.textContent?.trim() === '看全部',
      );
      if (showAll) await click(() => showAll);
      const restored = domHtml();
      const close = visibleElements<HTMLButtonElement>('button').find(
        (button) => button.getAttribute('aria-label') === '收起侧栏',
      );
      if (close) await click(() => close);
      return { open, drill, restored };
    },

    // 5. 周报编辑、防抖保存与提交
    async ({ store }) => {
      const textarea = world.dom.document.querySelector<HTMLTextAreaElement>('textarea');
      if (!textarea) throw new Error('找不到周报输入框');
      await act(async () => {
        setTextControlValue(textarea, '本周完成成长与记录模块拆分。', 'textarea');
        await flush();
      });
      await act(async () => {
        jest.advanceTimersByTime(650);
        await flush();
      });
      await flushUi(3);
      const afterSave = {
        html: domHtml(),
        drafts: serialize(world.drafts),
        state: snapshotState(store),
      };
      if (!Object.values(world.drafts).some((draft) => draft.content.includes('本周完成成长与记录模块拆分'))) {
        throw new Error('周报防抖保存未在 650ms 后写入草稿');
      }
      await click(() => buttonByText('提交周报'));
      await flushUi(3);
      const afterSubmit = {
        html: domHtml(),
        savedReports: serialize(world.savedReports),
        toasts: serialize(world.toasts),
        state: snapshotState(store),
      };
      if (world.savedReports.length === 0) {
        throw new Error('提交周报未调用 saveWeeklyReport');
      }
      return { afterSave, afterSubmit };
    },

    // 6. 外部跳转标记（growthSegment=titles）自动打开称号侧栏并复位
    async ({ store }) => {
      await act(async () => {
        store.setState({ growthSegment: 'titles' });
        await flush();
      });
      await flushUi(4);
      const state = {
        growthSegment: store.getState().growthSegment,
      };
      const html = domHtml();
      const close = visibleElements<HTMLButtonElement>('button').find(
        (button) => button.getAttribute('aria-label') === '收起侧栏',
      );
      if (close) await click(() => close);
      return { html, state };
    },
  ];
}

async function captureStepAsync(fn: () => unknown): Promise<StepOutcome> {
  try {
    return { status: 'ok', value: await fn() };
  } catch (error) {
    const err = error as { name?: string; message?: string } | undefined;
    return {
      status: 'error',
      error: { name: err?.name ?? 'Error', message: err?.message ?? String(error) },
    };
  }
}

async function runScenario(kind: 'legacy' | 'current') {
  const base = createWorld();
  world = { ...base, dom: null, root: null, el: null };
  const mods = await ensureModules();
  world.dom = await setupDom();
  bridgeTarget = makeBridge();
  world.dom.orbit = bridgeTarget;
  jest.useFakeTimers({ now: FIXED_NOW, doNotFake: ['setImmediate'] });
  // happy-dom 的 window.setTimeout 独立于 globalThis，需显式桥接到同一套 fake timers，
  // 否则页面防抖保存不会在 advanceTimersByTime 中执行。
  const fakeGlobal = globalThis as any;
  const domWindow = world.dom as any;
  domWindow.setTimeout = (fn: any, ms?: number, ...args: any[]) => fakeGlobal.setTimeout(fn, ms, ...args);
  domWindow.clearTimeout = (id: any) => fakeGlobal.clearTimeout(id);
  domWindow.setInterval = (fn: any, ms?: number, ...args: any[]) => fakeGlobal.setInterval(fn, ms, ...args);
  domWindow.clearInterval = (id: any) => fakeGlobal.clearInterval(id);
  const store = mods.store;
  store.setState(store.getInitialState(), true);
  store.setState({
    ready: true,
    auth: { ...memberA },
    authEpoch: 1,
    growthSegment: 'calendar',
    weeklyStats: {
      week: '2026-W51',
      totalDurationSeconds: 5400,
      targetDurationSeconds: 10800,
      qualified: false,
      recordedDurationSeconds: 5000,
      manualAdjustmentSeconds: 400,
    },
    points: { totalPoints: 42, balance: 42, earned: 42, bonus: 0, spent: 0 },
    cardGame: {
      collection: [{ id: 'c1', unlocked: true, quantity: 2 }],
    },
    myTitles: createTitles(),
  });
  const Page = kind === 'legacy' ? mods.legacyPage.PunchGrowthPage : mods.currentPage.PunchGrowthPage;
  const originalConsoleError = console.error;
  const originalConsoleWarn = console.warn;
  console.error = (...args: unknown[]) => {
    world.trace.push(['console.error', serialize(args)]);
  };
  console.warn = (...args: unknown[]) => {
    world.trace.push(['console.warn', serialize(args)]);
  };
  try {
    await mountPage(Page);
    const outcomes: StepOutcome[] = [];
    for (const step of buildSteps()) {
      outcomes.push(await captureStepAsync(async () => serialize(await step({ store }))));
      await flushUi(2);
    }
    return {
      outcomes,
      finalState: snapshotState(store),
      finalHtml: domHtml(),
      trace: serialize(world.trace),
      toasts: serialize(world.toasts),
      drafts: serialize(world.drafts),
    };
  } finally {
    console.error = originalConsoleError;
    console.warn = originalConsoleWarn;
    await unmountPage();
    jest.clearAllTimers();
    jest.useRealTimers();
    world.dom?.close?.();
  }
}

describe('差分：PunchGrowthPage 固定特征场景', () => {
  it('渲染结果、抽屉交互、周报保存与外部调用轨迹在新旧实现间完全一致', async () => {
    const legacyRun = await runScenario('legacy');
    const currentRun = await runScenario('current');
    const failedIndex = legacyRun.outcomes.findIndex((outcome) => outcome.status === 'error');
    if (failedIndex >= 0) {
      throw new Error(`成长页差分场景第 ${failedIndex + 1} 步执行失败：${JSON.stringify(legacyRun.outcomes[failedIndex])}`);
    }
    assertSameValue(legacyRun.finalHtml, currentRun.finalHtml, '成长页最终 DOM');
    assertSameValue(legacyRun.finalState, currentRun.finalState, '成长页最终 Store 状态');
    assertSameValue(legacyRun.outcomes, currentRun.outcomes, '成长页每步结果');
    assertSameValue(legacyRun.trace, currentRun.trace, '成长页外部调用轨迹');
    assertSameValue(legacyRun.toasts, currentRun.toasts, '成长页 Toast 通知');
    assertSameValue(legacyRun.drafts, currentRun.drafts, '成长页草稿写入');
  }, 30_000);
});
