import { expect, mock, test } from 'bun:test';
import { getOrbitCommands, runGlobalShortcut } from '../src/components/orbitCommands';
import { useOrbitStore } from '../src/stores/useOrbitStore';

const recent = { title: '周报', url: 'https://doc.lecspace.top/p/weekly', visitedAt: 123 };

test('全局快捷键按当前登录状态导航，不打断弹窗或重复打开命令面板', () => {
  const initial = useOrbitStore.getState();
  const setActiveTab = mock(() => {});
  const setLoginModalOpen = mock(() => {});
  const setCommandPaletteOpen = mock(() => {});
  try {
    useOrbitStore.setState({ setActiveTab, setLoginModalOpen, setCommandPaletteOpen });
    runGlobalShortcut('openToday');
    expect(setActiveTab).not.toHaveBeenCalled();
    useOrbitStore.setState({ ready: true });
    runGlobalShortcut('openDoc');
    expect(setLoginModalOpen).toHaveBeenCalledWith(true);
    expect(setActiveTab).not.toHaveBeenCalled();
    useOrbitStore.setState({ auth: { ...initial.auth, authenticated: true } });
    for (const blocked of [{ loginModalOpen: true }, { activeOverlayCount: 1 }, { uiProviderOverlayCount: 1 }, { commandPaletteOpen: true }]) {
      useOrbitStore.setState({ ...blocked });
      runGlobalShortcut('openSettings');
      runGlobalShortcut('openCommandPalette');
      useOrbitStore.setState({ loginModalOpen: false, activeOverlayCount: 0, uiProviderOverlayCount: 0, commandPaletteOpen: false });
    }
    expect(setActiveTab).not.toHaveBeenCalled();
    expect(setCommandPaletteOpen).not.toHaveBeenCalled();
    for (const action of ['openToday', 'openSchedule', 'openDoc', 'openInbox', 'openSettings', 'openCommandPalette'] as const) {
      runGlobalShortcut(action);
    }
    expect(setActiveTab.mock.calls).toEqual([['punch-today'], ['schedule'], ['doc'], ['inbox'], ['settings']]);
    expect(setCommandPaletteOpen.mock.calls).toEqual([[true]]);
  } finally {
    useOrbitStore.setState(initial, true);
  }
});

test('访客、成员和队长分别只能搜索当前身份适用的命令', () => {
  const auth = useOrbitStore.getState().auth;
  const ids = (authenticated: boolean, isAdmin: boolean) =>
    getOrbitCommands({ ...auth, authenticated, isAdmin }, [recent], false, () => {})
      .flatMap((group) => group.items.map((item) => item.id));
  expect(ids(false, true)).toContain('login');
  expect(ids(false, true)).not.toContain('doc');
  expect(ids(false, true)).not.toContain('captain-admin');
  expect(ids(false, true)).not.toContain('recent:' + recent.url);
  expect(ids(true, false)).not.toContain('login');
  expect(ids(true, false)).not.toContain('captain-admin');
  expect(ids(true, true)).toContain('captain-admin');
  for (const tab of ['punch-today', 'schedule', 'punch-growth', 'punch-cards', 'punch-studio', 'blogs',
    'doc', 'hub', 'inbox', 'products', 'settings']) expect(ids(true, false)).toContain(tab);
});

test('最近文档跳转、主题和侧栏复用工作台入口，面板关闭后等待重叠浮层释放', async () => {
  const initial = useOrbitStore.getState();
  const previousWindow = globalThis.window;
  const navigate = mock(async (_url: string) => {});
  const updateConfig = mock(async () => {});
  const toggle = mock(() => {});
  const setOverlayVisible = mock(async (_visible: boolean) => {});
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true,
    value: { orbit: { doc: { navigate, setOverlayVisible, listRecents: async () => [recent] } } } });
  try {
    useOrbitStore.setState({ updateConfig });
    const state = useOrbitStore.getState();
    state.setCommandPaletteOpen(true);
    await Promise.resolve();
    expect(useOrbitStore.getState().docRecents).toEqual([recent]);
    const groups = getOrbitCommands({ ...state.auth, authenticated: true }, [recent], false, toggle);
    const commands = groups.flatMap((group) => group.items);
    await commands.find((item) => item.id === 'recent:' + recent.url)!.run();
    expect(navigate.mock.calls).toEqual([[recent.url]]);
    expect(useOrbitStore.getState().activeTab).toBe('doc');
    for (const theme of ['dark', 'light', 'system']) await commands.find((item) => item.id === 'theme:' + theme)!.run();
    expect(updateConfig.mock.calls).toEqual([{ theme: 'dark' }, { theme: 'light' }, { theme: 'system' }].map((patch) => [patch]));
    const sidebar = commands.find((item) => item.id === 'sidebar')!;
    expect(sidebar.label).toBe('收起侧边栏');
    sidebar.run();
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(getOrbitCommands(state.auth, [], true, toggle).at(-1)?.items.find((i) => i.id === 'sidebar')?.label).toBe('展开侧边栏');
    state.setUiProviderOverlayCount(1);
    state.setCommandPaletteOpen(false);
    expect(setOverlayVisible.mock.calls).toEqual([[true]]);
    state.setUiProviderOverlayCount(0);
    expect(setOverlayVisible.mock.calls).toEqual([[true], [false]]);
  } finally {
    useOrbitStore.setState(initial, true);
    if (previousWindow === undefined) Reflect.deleteProperty(globalThis, 'window');
    else globalThis.window = previousWindow;
  }
});

test('较早的最近文档查询不能覆盖最新列表', async () => {
  const savedWindow = globalThis.window;
  const initial = useOrbitStore.getState();
  let finishFirst!: (items: typeof recent[]) => void;
  const first = new Promise<typeof recent[]>((resolve) => { finishFirst = resolve; });
  const listRecents = mock(() => Promise.resolve([recent])).mockImplementationOnce(() => first);
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { orbit: { doc: { listRecents } } } });
  try {
    const pending = initial.refreshDocRecents();
    await initial.refreshDocRecents();
    finishFirst([{ ...recent, title: '已过期' }]);
    await pending;
    expect(useOrbitStore.getState().docRecents).toEqual([recent]);
  } finally {
    useOrbitStore.setState(initial, true);
    if (savedWindow === undefined) Reflect.deleteProperty(globalThis, 'window');
    else globalThis.window = savedWindow;
  }
});
