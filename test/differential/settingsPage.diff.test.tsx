import { describe, it, mock, spyOn } from 'bun:test';
import { act } from 'react';
import {
  assertSameValue,
  normalizeValue,
  type StepOutcome,
} from '../../server/specs/differential/harness';

/**
 * 差分测试（Differential Testing）：设置页 src/pages/settings/index.tsx 旧实现 vs 当前实现。
 *
 * 在 happy-dom 中挂载真实页面与子组件，mock window.orbit / orbitServerApi / toast，
 * 按同一组交互序列驱动旧/新页面，对比每步 DOM 快照、Store 快照与外部调用轨迹。
 */

const guest: any = {
  authenticated: false,
  profile: null,
  isStudioMember: false,
  isAdmin: false,
};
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
  config: Record<string, any>;
  autoLaunch: boolean;
  autoLaunchUnavailable: boolean;
  configErrorOnce: boolean;
  checkUpdateResult: Record<string, any>;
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

const UI_SETTLE_MAX_ROUNDS = 40;
const UI_SETTLE_STABLE_ROUNDS = 2;

async function flushAct() {
  await act(async () => {
    await flush();
  });
}

function waitOnePaint(): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(fallback);
      setTimeout(resolve, 0);
    };
    const fallback = setTimeout(finish, 100);
    requestAnimationFrame(finish);
  });
}

/**
 * @lec-space/ui 弹窗会通过异步 effect 切换 DOM（包含 inert 属性），
 * 其模态 inert 由 requestAnimationFrame + setTimeout(afterPaint) 延后写入。
 * 固定轮数的 setImmediate 可能卡在 inert 更新前，导致新旧实现采到不同的瞬态 DOM；
 * 这里持续刷新直到 DOM 稳定，并额外等待一轮真实绘制帧后再确认无变化。
 */
async function waitForUiSettled() {
  let lastHtml = '';
  let stableRounds = 0;
  for (let round = 0; round < UI_SETTLE_MAX_ROUNDS; round += 1) {
    await flushAct();
    const currentHtml = world.dom.document.body.innerHTML;
    if (currentHtml !== lastHtml) {
      lastHtml = currentHtml;
      stableRounds = 0;
      continue;
    }
    stableRounds += 1;
    if (stableRounds < UI_SETTLE_STABLE_ROUNDS) continue;
    await act(async () => {
      await waitOnePaint();
      await flush();
    });
    if (world.dom.document.body.innerHTML === currentHtml) return;
    lastHtml = '';
    stableRounds = 0;
  }
}

async function flushUi(rounds = 5) {
  for (let index = 0; index < rounds; index += 1) {
    await flushAct();
  }
  await waitForUiSettled();
}

function normalizeHtml(html: string): string {
  const ids = new Map<string, string>();
  let next = 0;
  const idFor = (raw: string) => {
    if (!ids.has(raw)) {
      ids.set(raw, `__id${next++}__`);
    }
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

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    world.dom.HTMLInputElement.prototype,
    'value',
  );
  descriptor!.set!.call(input, value);
  input.dispatchEvent(new world.dom.Event('input', { bubbles: true }));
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
      onStateChanged: () => () => undefined,
      getSocialConnections: () => Promise.resolve({ ok: true, items: [] }),
      listStudioMembers: () => Promise.resolve({ ok: true, items: [] }),
      pickAndUploadAvatar: () => Promise.resolve({ ok: false, cancelled: true }),
      updateAvatarUrl: () => Promise.resolve({ ok: false, message: 'update failed' }),
      changePassword: () => Promise.resolve({ ok: false, message: '当前密码不正确' }),
      signOut: () => Promise.resolve(guest),
    }),
    doc: makeSection('doc', {
      setOverlayVisible: () => Promise.resolve(undefined),
    }),
    system: makeSection('system', {
      getConfig: () => {
        if (world.configErrorOnce) {
          world.configErrorOnce = false;
          return Promise.reject(new Error('config read failed'));
        }
        return Promise.resolve({
          ...world.config,
          autoLaunch: world.autoLaunch,
          autoLaunchUnavailable: world.autoLaunchUnavailable,
        });
      },
      updateConfig: (patch: Record<string, unknown>) => {
        world.config = { ...world.config, ...patch };
        return Promise.resolve({ ...world.config });
      },
      checkUpdate: () => Promise.resolve({ ...world.checkUpdateResult }),
      downloadUpdate: () => Promise.resolve({ ...world.checkUpdateResult, stage: 'downloading', progressPercent: 10 }),
      installUpdate: () => Promise.resolve(undefined),
      getVersionChangelog: () => Promise.resolve(null),
      isGlobalShortcutActive: () => Promise.resolve(true),
      setShortcutRecording: () => undefined,
      setGlobalShortcut: () => Promise.resolve(undefined),
      openExternal: () => Promise.resolve(undefined),
    }),
    storage: makeSection('storage', {
      clearUserCache: () => Promise.resolve(undefined),
    }),
    pet: makeSection('pet', {
      getState: () => Promise.resolve(bridgeTarget.petState),
      listPacks: () => Promise.resolve([]),
      onStateChanged: () => () => undefined,
      selectPack: () => Promise.resolve({ pack: { id: 'orbit-default' } }),
      importPack: () => Promise.resolve({ canceled: true }),
      removePack: () => Promise.resolve({ ok: true }),
    }),
    petState: {
      enabled: false,
      visible: false,
      pack: { id: 'orbit-default', name: '默认精灵', builtin: true },
      scale: 1,
      petTheme: 'system',
      roamEnabled: false,
      anchorX: 0.86,
      displayMode: 'always',
      theme: 'light',
    },
  };
}

function createWorld(): Omit<World, 'dom' | 'root' | 'el'> {
  return {
    trace: [],
    toasts: [],
    config: {} as Record<string, any>,
    autoLaunch: false,
    autoLaunchUnavailable: false,
    configErrorOnce: false,
    checkUpdateResult: {
      currentVersion: '0.2.10',
      available: true,
      checked: true,
      stage: 'available',
      latestVersion: '0.3.0',
      canAutoInstall: true,
      releaseNotes: '新版本说明',
    },
  };
}

mock.module('@/services/orbitToast', () => ({
  notifyToast: (options: any) => {
    world.toasts.push({
      title: options?.title,
      description: options?.description,
      tone: options?.tone,
    });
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
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: dom,
  });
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
  const { Window: _Window } = await import('happy-dom');
  void _Window;
  const { createRoot } = await import('react-dom/client');
  const [legacyPage, currentPage, storeModule, ipcModule, orbitServerApiModule, storeRuntime] = await Promise.all([
    import('./legacy/settingsPage.legacy'),
    import('../../src/pages/settings'),
    import('@/stores/useOrbitStore'),
    import('@shared/ipc'),
    import('@/services/orbitServerApi'),
    import('../../src/stores/useOrbitStore/runtime'),
  ]);
  const { orbitServerApi } = orbitServerApiModule;
  spyOn(orbitServerApi, 'listBotTokens').mockImplementation(((...args: any[]) => {
    traceCall('orbitServerApi.listBotTokens', args);
    return Promise.resolve({ items: [] });
  }) as any);
  spyOn(orbitServerApi, 'getPetProfile').mockImplementation(((...args: any[]) => {
    traceCall('orbitServerApi.getPetProfile', args);
    return Promise.resolve({ profile: null, coinBalance: 0 });
  }) as any);
  modules = {
    legacyPage,
    currentPage,
    store: storeModule.useOrbitStore,
    OrbitConfigSchema: ipcModule.OrbitConfigSchema,
    storeRuntime: storeRuntime.runtime,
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
    root.render(<Page theme="light" />);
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

function buildSteps(): Array<(ctx: { store: any; Page: any }) => unknown> {
  return [
    // 1. 初始渲染（账号与安全）
    ({ store }) => ({
      html: domHtml(),
      state: snapshotState(store),
    }),

    // 2. 外观与桌面：切换主题/底板/开关/程序坞恢复默认
    async ({ store }) => {
      await click(() => world.dom.document.querySelector('[role="tab"][aria-label="外观与桌面"]') as HTMLElement);
      const afterTab = domHtml();
      const preset = visibleElements<HTMLButtonElement>('button[aria-pressed="false"]')[0];
      if (!preset) throw new Error('找不到底板预设按钮');
      await click(() => preset);
      const afterPreset = { html: domHtml(), config: serialize(store.getState().config) };

      const switches = visibleElements<HTMLElement>('[role="switch"]');
      if (!switches.length) throw new Error('找不到外观开关');
      await click(() => switches[0]!);
      const afterSwitch = serialize(store.getState().config);

      await click(() => buttonByText('恢复默认'));
      await flushUi(2);
      const afterReset = { html: domHtml(), config: serialize(store.getState().config) };
      return { afterTab, afterPreset, afterSwitch, afterReset };
    },

    // 3. 悬浮球与提醒：切换开关与分段选项
    async ({ store }) => {
      await click(() => world.dom.document.querySelector('[role="tab"][aria-label="悬浮球与提醒"]') as HTMLElement);
      const afterTab = domHtml();
      const switches = visibleElements<HTMLElement>('[role="switch"]');
      if (!switches.length) throw new Error('找不到提醒开关');
      await click(() => switches[0]!);
      const afterSwitch = serialize(store.getState().config);
      const option = visibleElements<HTMLButtonElement>('button').find(
        (button) => button.textContent?.trim() === '90分',
      );
      if (option) {
        await click(() => option);
      }
      const afterOption = { html: domHtml(), config: serialize(store.getState().config) };
      return { afterTab, afterSwitch, afterOption };
    },

    // 4. 桌宠与推送 Bot
    async () => {
      await click(() => world.dom.document.querySelector('[role="tab"][aria-label="桌宠与推送 Bot"]') as HTMLElement);
      await flushUi(3);
      const html = domHtml();
      const switchElement = visibleElements<HTMLElement>('[role="switch"]')[0];
      if (switchElement) {
        await click(() => switchElement);
      }
      await flushUi(2);
      return { html, afterToggle: domHtml() };
    },

    // 5. 快捷键与存储：检查更新 / 下载更新 / 打开更新日志
    async ({ store }) => {
      await click(() => world.dom.document.querySelector('[role="tab"][aria-label="快捷键与存储"]') as HTMLElement);
      await flushUi(2);
      const afterTab = domHtml();
      await click(() => buttonByText('检查更新'));
      await flushUi(3);
      const afterCheck = { html: domHtml(), updateInfo: serialize(store.getState().updateInfo) };
      await click(() => buttonByText('下载 v0.3.0'));
      await flushUi(2);
      const afterDownload = domHtml();
      await click(() => buttonByText('v0.3.0 更新日志'));
      await flushUi(3);
      const afterChangelog = domHtml();
      const closeButton = visibleElements<HTMLButtonElement>('button').find(
        (button) => button.getAttribute('aria-label') === '关闭' || button.textContent?.trim() === '关闭',
      );
      if (closeButton) await click(() => closeButton);
      return { afterTab, afterCheck, afterDownload, afterChangelog };
    },

    // 6. 账号弹窗：头像与修改密码校验
    async ({ store }) => {
      await click(() => world.dom.document.querySelector('[role="tab"][aria-label="账号与安全"]') as HTMLElement);
      await flushUi(2);
      await click(() => buttonByText('更换头像'));
      const avatarOpen = domHtml();
      await click(() => buttonByText('取消'));
      const avatarClosed = domHtml();

      await click(() => buttonByText('修改密码'));
      const passwordOpen = domHtml();
      await act(async () => {
        const inputs = [...world.dom.document.querySelectorAll<HTMLInputElement>('input[autocomplete$="-password"]')];
        setInputValue(inputs[0]!, 'old-password');
        setInputValue(inputs[1]!, 'short');
        setInputValue(inputs[2]!, 'short');
        await flush();
      });
      await click(() => buttonByText('确认修改'));
      const passwordValidated = domHtml();
      await click(() => buttonByText('取消'));
      return {
        avatarOpen,
        avatarClosed,
        passwordOpen,
        passwordValidated,
        state: snapshotState(store),
      };
    },

    // 7. 未登录状态与登录弹窗入口
    async ({ store }) => {
      await act(async () => {
        store.setState({ auth: { ...guest }, authEpoch: 2 });
        await flush();
      });
      await flushUi(3);
      const guestHtml = domHtml();
      await click(() => buttonByText('立即登录'));
      const afterLoginClick = {
        html: domHtml(),
        loginModalOpen: store.getState().loginModalOpen,
      };
      await act(async () => {
        store.setState({ loginModalOpen: false });
        await flush();
      });
      return { guestHtml, afterLoginClick };
    },

    // 8. Windows 自启同步与失败提示
    async ({ store }) => {
      world.autoLaunch = true;
      world.autoLaunchUnavailable = true;
      await act(async () => {
        world.dom.dispatchEvent(new world.dom.Event('focus'));
        await flush();
      });
      await flushUi(3);
      const unavailable = {
        html: domHtml(),
        config: serialize(store.getState().config),
        toasts: serialize(world.toasts),
      };

      world.autoLaunch = false;
      world.autoLaunchUnavailable = false;
      world.configErrorOnce = true;
      await act(async () => {
        world.dom.dispatchEvent(new world.dom.Event('focus'));
        await flush();
      });
      await flushUi(3);
      const failed = {
        html: domHtml(),
        config: serialize(store.getState().config),
        toasts: serialize(world.toasts),
      };
      return { unavailable, failed };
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
  world.config = mods.OrbitConfigSchema.parse({
    theme: 'light',
    backdropPreset: 'glacier',
    backdropMotion: true,
    dockBaseSize: 42,
    dockMagnification: 1.5,
    closeToTray: false,
    autoLaunch: false,
    remindersEnabled: true,
    floatingBallEnabled: true,
    desktopPetEnabled: false,
    desktopPetScale: 1,
    desktopPetTheme: 'system',
    desktopPetDisplayMode: 'always',
    desktopPetRoamEnabled: false,
    desktopPetPackId: 'orbit-default',
  });
  world.autoLaunch = false;
  world.autoLaunchUnavailable = false;
  world.configErrorOnce = false;
  bridgeTarget = makeBridge();
  world.dom.orbit = bridgeTarget;
  const store = mods.store;
  mods.storeRuntime.lastOverlayRequest = undefined;
  mods.storeRuntime.restoring = undefined;
  mods.storeRuntime.pendingAuth = undefined;
  store.setState(store.getInitialState(), true);
  store.setState({
    ready: true,
    auth: { ...memberA },
    authEpoch: 1,
    settingsCategory: 'account',
    config: { ...world.config },
    updateInfo: {
      currentVersion: '0.2.10',
      available: false,
      checked: false,
      stage: 'idle',
    },
    updateBannerDismissed: false,
    studioMembers: [],
  });

  const Page = kind === 'legacy' ? mods.legacyPage.SettingsPage : mods.currentPage.SettingsPage;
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
      outcomes.push(await captureStepAsync(async () => serialize(await step({ store, Page }))));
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

describe('差分：SettingsPage 固定特征场景', () => {
  it('渲染结果、交互状态与外部依赖调用轨迹在新旧实现间完全一致', async () => {
    const legacyRun = await runScenario('legacy');
    const currentRun = await runScenario('current');
    const failedIndex = legacyRun.outcomes.findIndex((outcome) => outcome.status === 'error');
    if (failedIndex >= 0) {
      throw new Error(`设置页差分场景第 ${failedIndex + 1} 步执行失败：${JSON.stringify(legacyRun.outcomes[failedIndex])}`);
    }
    assertSameValue(legacyRun.finalHtml, currentRun.finalHtml, '设置页最终 DOM');
    assertSameValue(legacyRun.finalState, currentRun.finalState, '设置页最终 Store 状态');
    assertSameValue(legacyRun.outcomes, currentRun.outcomes, '设置页每步结果');
    assertSameValue(legacyRun.trace, currentRun.trace, '设置页外部调用轨迹');
    assertSameValue(legacyRun.toasts, currentRun.toasts, '设置页 Toast 通知');
  }, 30_000);
});
