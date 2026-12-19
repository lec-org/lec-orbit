import { expect, mock, spyOn, test } from 'bun:test';
import { mount, setupDom } from './helpers/queryDom';
import { flush, holdOverview, member, setupOrbit, state } from './helpers/orbitQueries';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { orbitServerApi } from '../src/services/orbitServerApi';
import { act } from 'react';
import { overviewTransport } from '../src/services/overview';
import { HubPage } from '../src/pages/hub';

test('进入并挂载工坊，记录目录、在线态和排行榜请求，释放本地屏障后结束加载', async () => {
  setupDom();
  const f = setupOrbit();
  useOrbitStore.setState({ auth: member(), ready: true });
  const gate = Promise.withResolvers<never[]>();
  f.bridge.hub.listBuiltins.mockReturnValue(gate.promise);
  f.bridge.hub.listInstalled.mockResolvedValue([]);
  f.presence.mockResolvedValue([]);
  f.catalog.mockResolvedValue([]);
  const board = spyOn(orbitServerApi, 'getMiniAppLeaderboard').mockResolvedValue({ items: [] } as never);
  state().setActiveTab('hub');
  const page = await mount(<HubPage />);
  try {
    expect(f.catalog).toHaveBeenCalledTimes(1);
    expect(state().hubLoading).toBe(true);
    const { act } = await import('react');
    await act(async () => { gate.resolve([]); await flush(); });
    expect(f.catalog).toHaveBeenCalledTimes(1);
    expect(f.presence).toHaveBeenCalledTimes(1);
    expect(board).toHaveBeenCalledTimes(1);
    expect(state().hubLoading).toBe(false);
  } finally { await page.unmount(); mock.restore(); }
});


test('工坊只开放当前上架的悬浮版本，不向作者提供待审核包的启动或游戏评分入口', async () => {
  setupDom();
  const f = setupOrbit();
  const auth = member();
  useOrbitStore.setState({ ready: true, activeTab: 'hub', auth });
  f.bridge.hub.listBuiltins.mockResolvedValue([]);
  f.bridge.hub.listInstalled.mockResolvedValue([]);
  const item = { id: 'orbit-desktop-pet', type: 'miniapp', engine: 'web', name: '桌宠', ownerId: auth.profile?.subject, tags: [] };
  const version = { id: 'v1', version: '1.0.0', channel: 'release', manifest: {
    window: { defaultMode: 'overlay', supportedModes: ['overlay'] }, runtime: {},
  } };
  const pending = { ...version, id: 'v2', version: '2.0.0', status: 'pending',
    bundleUrl: 'https://example.test/v2.lecapp', bundleSha256: 'b'.repeat(64) };
  const active = { ...version, status: 'approved',
    bundleUrl: 'https://example.test/v1.lecapp', bundleSha256: 'a'.repeat(64) };
  const prepare = spyOn(f.bridge.hub, 'prepare').mockResolvedValue(null);
  const launch = spyOn(f.bridge.hub, 'launch').mockResolvedValue({
    appId: item.id, name: item.name, mode: 'overlay', loading: false,
  } as never);
  const leaderboard = { items: [{ appId: item.id, name: item.name, rank: 1, avgRating: null }] };
  spyOn(overviewTransport, 'read').mockResolvedValue({
    catalog: [{ ...item, latestVersion: pending, pendingVersion: pending }], presence: [], leaderboard,
  } as never);
  const page = await mount(<HubPage />);
  const open = () => Array.from(page.el.querySelectorAll('button')).some(b => b.textContent === '打开');
  try {
    expect(page.el.textContent).toContain('仅可打开当前上架的正式版');
    expect(open()).toBe(false);
    await act(async () => useOrbitStore.setState({ hubCatalog: [
      { ...item, status: 'published', activeVersion: active, latestVersion: pending, pendingVersion: pending },
    ] as never }));
    expect(open()).toBe(true);
    expect(page.el.textContent).not.toContain('数据趋势');
    const shortcut = () => page.el.querySelector<HTMLButtonElement>('button[aria-label="打开《桌宠》"]')!;
    expect(shortcut().disabled).toBe(false);
    await act(async () => {
      Array.from(page.el.querySelectorAll<HTMLButtonElement>('button'))
        .find(button => button.textContent === '我的作品')!.click();
    });
    expect(shortcut().disabled).toBe(true);
    await act(async () => { shortcut().click(); await flush(); });
    expect(prepare).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  } finally { await page.unmount(); mock.restore(); }
});

test('隐藏窗口轮询零请求，回到可见后恢复十五秒轮询', async () => {
  setupDom(); const f = setupOrbit(); useOrbitStore.setState({ auth: member() });
  f.bridge.hub.listBuiltins.mockResolvedValue([]);
  f.bridge.hub.listInstalled.mockResolvedValue([]);
  f.catalog.mockResolvedValue([]); f.presence.mockResolvedValue([]);
  spyOn(orbitServerApi, 'getMiniAppLeaderboard').mockResolvedValue({ items: [] });
  let tick!: () => void;
  spyOn(window, 'setInterval').mockImplementation((fn, ms) => { if (ms === 15_000) tick = fn; return 17; });
  state().setActiveTab('hub');
  const page = await mount(<HubPage />);
  const { act } = await import('react');
  Object.defineProperty(document, 'visibilityState', {configurable:true, value:'hidden'});
  await act(async () => { tick(); await flush(); }); expect(f.presence).toHaveBeenCalledTimes(1);
  Object.defineProperty(document, 'visibilityState', {configurable:true, value:'visible'});
  await act(async () => { tick(); await flush(); }); expect(f.presence).toHaveBeenCalledTimes(2);
  await page.unmount(); mock.restore();
});

test('离开后返回工坊，前一次迟到的目录和在线态不能覆盖新结果', async () => {
  setupDom(); const f = setupOrbit(); useOrbitStore.setState({ auth: member(), activeTab:'hub' });
  const gate = Promise.withResolvers<never[]>();
  f.catalog.mockReturnValueOnce(gate.promise);
  f.presence.mockReturnValueOnce(gate.promise);
  const first = state().refreshHubData();
  state().setActiveTab('settings'); state().setActiveTab('hub');
  await state().refreshHubData();
  gate.resolve([{id:'旧'}] as never); await first;
  expect(state()).toMatchObject({hubCatalog:[{appId:'远端'}], hubPresence:[{userId:'在线'}]});
  mock.restore();
});


test('换账号时工坊排行重新读取，并忽略旧账号的迟到榜单', async () => {
  setupDom(); const f = setupOrbit();
  f.bridge.hub.listBuiltins.mockResolvedValue([]); f.bridge.hub.listInstalled.mockResolvedValue([]);
  f.catalog.mockResolvedValue([]); f.presence.mockResolvedValue([]);
  useOrbitStore.setState({ready:true, activeTab:'hub', auth:member()});
  const gate = Promise.withResolvers<never>();
  const row = (name: string) => ({ items:[{appId:name, name, rank:1, avgRating:null}] });
  const board = spyOn(orbitServerApi, 'getMiniAppLeaderboard').mockReturnValueOnce(gate.promise).mockResolvedValue(row('乙榜') as never);
  const page = await mount(<HubPage />);
  const { act } = await import('react');
  try {
    await act(async () => { state().setAuthState(member('乙')); await flush(); });
    await act(async () => { gate.resolve(row('甲榜') as never); await flush(); });
    expect(board).toHaveBeenCalledTimes(2);
    expect(page.el.textContent).toContain('乙榜'); expect(page.el.textContent).not.toContain('甲榜');
  } finally { await page.unmount(); state().setAuthState(useOrbitStore.getInitialState().auth); mock.restore(); }
});


test('本地 IPC 失败时立即结束加载，远端仍在途也能显示原错误', async () => {
  setupDom(); const f = setupOrbit(); useOrbitStore.setState({auth:member()});
  f.bridge.hub.listBuiltins.mockRejectedValue(new Error('本地目录异常'));
  const gate = Promise.withResolvers<never[]>(); f.catalog.mockReturnValue(gate.promise);
  const read = state().refreshHubData();
  try {
    await flush();
    expect(state()).toMatchObject({hubLoading:false, hubError:'本地目录异常'});
  } finally { gate.resolve([]); await read; mock.restore(); }
});


test('目录和轮询重叠时只发一条在线查询，两个消费者都能完成', async () => {
  setupDom(); const f = setupOrbit(); useOrbitStore.setState({auth:member(), activeTab:'hub'});
  const gate = Promise.withResolvers<never[]>(); f.presence.mockReturnValueOnce(gate.promise);
  const catalog = state().refreshHubData(); const tick = state().refreshHubPresence();
  expect(f.presence).toHaveBeenCalledTimes(1);
  gate.resolve([{userId:'成员'}] as never); await Promise.all([catalog,tick]);
  expect(state().hubPresence).toEqual([{userId:'成员'}]); mock.restore();
});


test('工坊首次共用聚合排行，切换最高评分再切回综合推荐读取并展示新排名', async () => {
  setupDom();
  const f = setupOrbit();
  useOrbitStore.setState({ ready: true, activeTab: 'hub', auth: member() });
  f.bridge.hub.listBuiltins.mockResolvedValue([]);
  f.bridge.hub.listInstalled.mockResolvedValue([]);
  const board = (name: string) => ({ items: [{ appId: name, name, rank: 1, avgRating: null }] });
  const aggregate = spyOn(overviewTransport, 'read').mockResolvedValue({
    catalog: [], presence: [], leaderboard: board('进页排名'),
  });
  const read = spyOn(orbitServerApi, 'getMiniAppLeaderboard')
    .mockResolvedValueOnce(board('评分排名') as never).mockResolvedValueOnce(board('最新综合排名') as never);
  const page = await mount(<HubPage />);
  const count = () => aggregate.mock.calls.length + read.mock.calls.length;
  try {
    expect(count()).toBe(1);
    expect(page.el.textContent).toContain('进页排名');
    for (const [label, reads, name] of [['最高评分', 2, '评分排名'], ['综合推荐', 3, '最新综合排名']] as const) {
      const button = Array.from(page.el.querySelectorAll('button')).find(b => b.textContent?.includes(label))!;
      await act(async () => { button.click(); await flush(); });
      expect(count()).toBe(reads);
      expect(page.el.textContent).toContain(name);
    }
  } finally { await page.unmount(); mock.restore(); }
});

test('离开工坊后收到聚合不支持，丢弃三条旧读取，复访正常加载', async () => {
  setupDom();
  const f = setupOrbit();
  useOrbitStore.setState({ auth: member(), activeTab: 'hub' });
  const gate = Promise.withResolvers<undefined>();
  spyOn(overviewTransport, 'read').mockImplementationOnce(() => gate.promise);
  const board = spyOn(orbitServerApi, 'getMiniAppLeaderboard');
  const first = state().refreshHubData();
  state().setActiveTab('inbox');
  gate.resolve(undefined);
  await first;
  try {
    expect([f.catalog, f.presence, board].map(read => read.mock.calls.length)).toEqual([0, 0, 0]);
    expect(state().hubError).toBeNull();
    state().setActiveTab('hub');
    await state().refreshHubData();
    expect([f.catalog, f.presence, board].map(read => read.mock.calls.length)).toEqual([1, 1, 1]);
    expect(state().hubCatalog).toEqual([{ appId: '远端' }] as never);
  } finally { mock.restore(); }
});

test('驻留工坊时本地目录先失败，聚合 404 后仍显示综合排行和在线人数', async () => {
  setupDom();
  const f = setupOrbit();
  useOrbitStore.setState({ ready: true, auth: member(), activeTab: 'hub' });
  const route = '/api/v1/hub/overview';
  const overview = holdOverview(route);
  const local = Promise.withResolvers<never>();
  f.bridge.hub.listBuiltins.mockReturnValueOnce(local.promise);
  f.presence.mockResolvedValue([{ userId: '甲', displayName: '在线成员甲', appId: '一', appName: '作品一' }] as never);
  const board = spyOn(orbitServerApi, 'getMiniAppLeaderboard').mockResolvedValue({
    sort: 'composite', items: [{ rank: 1, name: '综合榜作品', appId: '一', avgRating: null }],
  } as never);
  const page = await mount(<HubPage />);
  try {
    expect(overview.requests).toEqual([route]);
    await act(async () => { local.reject(new Error('本地目录异常')); await flush(); });
    expect(page.el.textContent).toContain('本地目录异常');
    await act(async () => { overview.missing(); await flush(); });
    expect([f.catalog, f.presence, board].map(read => read.mock.calls.length)).toEqual([0, 1, 1]);
    expect(page.el.textContent).toContain('综合榜作品');
    const online = page.el.querySelector('[aria-label="此刻谁在玩"]');
    expect(online?.textContent).toContain('在线成员甲');
    expect(online?.textContent).toMatch(/1\s*人在玩/);
    expect(page.el.textContent).toContain('本地目录异常');
  } finally { await page.unmount(); mock.restore(); }
});
