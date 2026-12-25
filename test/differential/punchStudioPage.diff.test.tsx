import { describe, it, mock, spyOn } from 'bun:test';
import { act } from 'react';
import {
  assertSameValue,
  normalizeValue,
  type StepOutcome,
} from '../../server/specs/differential/harness';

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
  permissions: ['punch:member:manage', 'punch:attendance:manage'],
};

type World = {
  trace: unknown[];
  toasts: any[];
  members: any[];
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
  await act(async () => {
    for (let index = 0; index < rounds; index += 1) {
      await flush();
    }
  });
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
  });
  await flushUi(3);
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
    auth: makeSection('auth', {
      listStudioMembers: () => Promise.resolve({ ok: true, items: world.members }),
      onStateChanged: () => () => undefined,
    }),
    doc: makeSection('doc'),
    storage: makeSection('storage', {
      setCache: () => Promise.resolve(undefined),
    }),
    system: makeSection('system'),
  };
}

function createWorldData(): Omit<World, 'dom' | 'root' | 'el'> {
  const title = {
    id: 't1',
    name: '晨星',
    description: '晨星说明',
    proposer: 'Alice',
    category: 'honor',
    forced: false,
    icon: 'crown',
    theme: 'amber',
  };
  return {
    trace: [],
    toasts: [],
    members: [
      {
        id: 'u1',
        username: 'alice',
        name: 'Alice',
        avatar: 'https://a.test/avatar.png',
        enrollYear: 2025,
        roles: ['captain'],
        social: {
          github: { username: 'alicegh', name: 'Alice GH', avatar: '' },
          feishu: { name: 'Alice Feishu', enName: 'Alice F' },
        },
      },
      {
        id: 'u2',
        username: 'bob',
        name: 'Bob',
        avatar: null,
        enrollYear: 2024,
        roles: ['member'],
        social: {},
      },
    ],
  };
}

mock.module('@/services/orbitToast', () => ({
  notifyToast: (options: any) => {
    world.toasts.push({ title: options?.title, tone: options?.tone });
    world.trace.push(['notifyToast', serialize({ tone: options?.tone ?? 'info', title: options?.title, description: options?.description })]);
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
  Object.assign(globalThis, {
    document: dom.document,
    ResizeObserver: (dom as any).ResizeObserver,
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
  const [legacyPage, currentPage, storeModule, punchApiModule, storeRuntime] = await Promise.all([
    import('./legacy/punchStudioPage.legacy'),
    import('../../src/pages/punch-studio'),
    import('@/stores/useOrbitStore'),
    import('@/services/punchApi'),
    import('../../src/stores/useOrbitStore/runtime'),
  ]);
  const { punchApi } = punchApiModule;
  spyOn(punchApi, 'fetchDashboardToday').mockImplementation(((...args: any[]) => {
    traceCall('punchApi.fetchDashboardToday', args);
    return Promise.reject(new Error('dashboard skipped'));
  }) as any);
  spyOn(punchApi, 'fetchNetworkStatus').mockImplementation(((...args: any[]) => {
    traceCall('punchApi.fetchNetworkStatus', args);
    return Promise.resolve({ allowed: true, reason: '', wifiFingerprintEnabled: false });
  }) as any);
  modules = { legacyPage, currentPage, store: storeModule.useOrbitStore, storeRuntime: storeRuntime.runtime, createRoot };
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
    // 1. 初始渲染：概况、排行榜、活动、成员卡片
    ({ store }) => ({ html: domHtml(), state: snapshotState(store) }),

    // 2. 排行筛选
    async () => {
      await click(() => buttonByText('已达标 (2)'));
      const filtered = domHtml();
      await click(() => buttonByText('全部'));
      const restored = domHtml();
      return { filtered, restored };
    },

    // 3. 成员搜索
    async () => {
      const input = world.dom.document.querySelector<HTMLInputElement>('input[aria-label="搜索工作室成员"]');
      if (!input) throw new Error('找不到成员搜索框');
      await act(async () => {
        const descriptor = Object.getOwnPropertyDescriptor(world.dom.HTMLInputElement.prototype, 'value');
        descriptor!.set!.call(input, 'bob');
        input.dispatchEvent(new world.dom.Event('input', { bubbles: true }));
        await flush();
      });
      await flushUi(3);
      const searched = domHtml();
      await act(async () => {
        const descriptor = Object.getOwnPropertyDescriptor(world.dom.HTMLInputElement.prototype, 'value');
        descriptor!.set!.call(input, '');
        input.dispatchEvent(new world.dom.Event('input', { bubbles: true }));
        await flush();
      });
      await flushUi(2);
      return { searched, cleared: domHtml() };
    },

    // 4. 刷新名录、我的称号与管理工作区入口
    async ({ store }) => {
      await click(() => buttonByText('刷新名录'));
      await flushUi(3);
      const refreshed = snapshotState(store);
      await click(() => buttonByText('我的称号'));
      const titlesNav = {
        activeTab: store.getState().activeTab,
        growthSegment: store.getState().growthSegment,
      };
      await click(() => buttonByText('考勤管理'));
      const attendanceNav = {
        activeTab: store.getState().activeTab,
        captainAdminSection: store.getState().captainAdminSection,
      };
      await click(() => buttonByText('管理活动'));
      const eventsNav = {
        activeTab: store.getState().activeTab,
        captainAdminSection: store.getState().captainAdminSection,
      };
      return {
        refreshed,
        titlesNav: serialize(titlesNav),
        attendanceNav: serialize(attendanceNav),
        eventsNav: serialize(eventsNav),
        html: domHtml(),
      };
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
  const base = createWorldData();
  world = { ...base, dom: null, root: null, el: null };
  const mods = await ensureModules();
  world.dom = await setupDom();
  bridgeTarget = makeBridge();
  world.dom.orbit = bridgeTarget;
  const store = mods.store;
  const rt = mods.storeRuntime;
  rt.lastPunchSyncAt = 0;
  rt.lastOrbitSyncAt = 0;
  rt.lastCardSyncAt = 0;
  rt.lastPresenceSyncAt = 0;
  rt.lastCalendarSyncAt = 0;
  rt.lastOverlayRequest = undefined;
  rt.initializedEpoch = undefined;
  rt.restoring = undefined;
  rt.pendingAuth = undefined;
  rt.wsConnected = false;
  rt.wsHasConnected = false;
  rt.orbitCenterAttemptedEpoch = undefined;
  rt.pendingCenterUpdates = undefined;
  rt.sequences.clear();
  rt.reconciled.clear();
  rt.repairs.clear();
  store.setState(store.getInitialState(), true);
  store.setState({
    ready: true,
    auth: { ...memberA },
    authEpoch: 1,
    activeTab: 'punch-studio',
    growthSegment: 'calendar',
    captainAdminSection: null,
    teamRanking: [
      {
        userId: 'u1', username: 'alice', displayName: 'Alice', realName: '爱丽丝', nickname: '', teamName: '2025级',
        qualified: true, rank: 1, totalDurationSeconds: 7200, avatar: 'https://a.test/avatar.png', titles: [{
          id: 't1', name: '晨星', description: '说明', proposer: 'Alice', category: 'honor', forced: false, icon: 'crown', theme: 'amber',
        }],
      },
      { userId: 'u2', username: 'bob', displayName: 'Bob', realName: '鲍勃', teamName: '2024级', qualified: false, rank: 2, totalDurationSeconds: 3660, avatar: '' },
      { userId: 'u3', username: 'carol', displayName: 'Carol', teamName: '2023级', qualified: true, rank: 3, totalDurationSeconds: 60, avatar: '' },
    ],
    teamActive: [{ userId: 'u1', username: 'alice', displayName: 'Alice', checkedInAt: '2026-12-20T01:00:00.000Z' }],
    teamEvents: [{ id: 'ev1', title: '周会', startTime: '2026-12-19T10:00:00.000Z', location: 'A101', description: '总结' }],
    studioMembers: world.members,
    studioMembersLoading: false,
    studioMembersError: null,
    memberBlogs: [
      {
        userId: 'u1', username: 'alice', displayName: 'Alice', avatarUrl: '', isCaptain: true,
        blogUrl: 'https://blog.test/u/alice', blogTitle: 'Alice Blog', bio: '', tags: [], rssUrl: null,
        hasRecentPost: false, latestPostTitle: null, latestPostUrl: null, latestPostAt: null,
        updatedAt: '2026-12-19T00:00:00.000Z',
      },
    ],
  });
  const Page = kind === 'legacy' ? mods.legacyPage.PunchStudioPage : mods.currentPage.PunchStudioPage;
  const originalConsoleError = console.error;
  const originalConsoleWarn = console.warn;
  console.error = (...args: unknown[]) => world.trace.push(['console.error', serialize(args)]);
  console.warn = (...args: unknown[]) => world.trace.push(['console.warn', serialize(args)]);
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
    };
  } finally {
    console.error = originalConsoleError;
    console.warn = originalConsoleWarn;
    await unmountPage();
    world.dom?.close?.();
  }
}

describe('差分：PunchStudioPage 固定特征场景', () => {
  it('排行榜筛选、成员搜索、刷新与导航行为在新旧实现间完全一致', async () => {
    const legacyRun = await runScenario('legacy');
    const currentRun = await runScenario('current');
    const failedIndex = legacyRun.outcomes.findIndex((outcome) => outcome.status === 'error');
    if (failedIndex >= 0) {
      throw new Error(`工作室页差分场景第 ${failedIndex + 1} 步执行失败：${JSON.stringify(legacyRun.outcomes[failedIndex])}`);
    }
    assertSameValue(legacyRun.finalHtml, currentRun.finalHtml, '工作室页最终 DOM');
    assertSameValue(legacyRun.finalState, currentRun.finalState, '工作室页最终 Store 状态');
    assertSameValue(legacyRun.outcomes, currentRun.outcomes, '工作室页每步结果');
    assertSameValue(legacyRun.trace, currentRun.trace, '工作室页外部调用轨迹');
    assertSameValue(legacyRun.toasts, currentRun.toasts, '工作室页 Toast 通知');
  }, 30_000);
});
