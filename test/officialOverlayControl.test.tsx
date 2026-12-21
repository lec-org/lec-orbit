import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import type { RunningMiniAppState } from '@shared/miniapp';
import * as service from '@/services/officialOverlay';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { OfficialOverlayControl } from '../src/pages/settings/OfficialOverlayControl';
import { mount, setupDom } from './helpers/queryDom';
import { flush, member } from './helpers/orbitQueries';

const app = <OfficialOverlayControl appId="orbit-desktop-pet" active />;
let page: Awaited<ReturnType<typeof mount>>;
const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent === label)!;
const available = { phase: 'stopped' as const, installedVersion: undefined, installedSha256: undefined };
const target = {
  appId: 'orbit-desktop-pet',
  remoteBundle: { version: '1.0.0', bundleSha256: 'a'.repeat(64), bundleUrl: 'https://example.org/pet.lecapp' },
};

beforeEach(() => {
  setupDom();
  Object.assign(globalThis, {
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  });
  useOrbitStore.setState({ auth: member('A'), authEpoch: 1 });
  spyOn(service, 'getOfficialRelease').mockResolvedValue(target);
});

afterEach(async () => {
  await page?.unmount();
  mock.restore();
  useOrbitStore.setState(useOrbitStore.getInitialState(), true);
});

test('切号后忽略之前的状态响应，登出隐藏安装入口', async () => {
  const old = Promise.withResolvers<typeof available>();
  const oldRelease = Promise.withResolvers<typeof target>();
  spyOn(service, 'getOfficialRelease').mockReturnValueOnce(oldRelease.promise).mockResolvedValue(target);
  const status = spyOn(service, 'getOfficialStatus').mockReturnValueOnce(old.promise)
    .mockResolvedValue({ ...available, installedVersion: '1.0.0' });
  try {
    page = await mount(app);
    await act(async () => { useOrbitStore.setState({ auth: member('B'), authEpoch: 2 }); await flush(); });
    await act(async () => { old.resolve(available); oldRelease.reject(new Error('旧账号无权访问')); await flush(); });
    expect(page.el.textContent).not.toContain('旧账号');
    expect(page.el.textContent).toContain('已停止');
    expect(page.el.textContent).not.toContain('安装并启动');
    await act(async () => { useOrbitStore.setState({ auth: useOrbitStore.getInitialState().auth, authEpoch: 3 }); });
    expect(page.el.textContent).toContain('登录后');
    expect(status).toHaveBeenCalledTimes(2);
  } finally {
    status.mockRestore();
  }
});

test('安装连点和切换面板不重复启动，失败后刷新状态', async () => {
  const task = Promise.withResolvers<void>();
  const status = spyOn(service, 'getOfficialStatus').mockResolvedValue(available);
  const start = spyOn(service, 'startOfficial').mockReturnValue(task.promise);
  try {
    page = await mount(app);
    await act(async () => { button('安装并启动').click(); button('安装并启动').click(); });
    await page.render(<OfficialOverlayControl appId="orbit-desktop-pet" active={false} />);
    await page.render(app);
    expect(page.el.textContent).toContain('正在处理');
    await act(async () => { task.reject(new Error('安装失败')); await flush(); });
    expect(start).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledTimes(2);
    expect(page.el.textContent).toContain('安装失败');
  } finally {
    status.mockRestore();
    start.mockRestore();
  }
});

test('悬浮应用运行态变更后可停止，停止前不能卸载', async () => {
  const entry = { ...available, installedVersion: '1.0.0' };
  const status = spyOn(service, 'getOfficialStatus').mockResolvedValueOnce(entry)
    .mockResolvedValue({ ...entry, phase: 'running' });
  try {
    page = await mount(app);
    await act(async () => {
      useOrbitStore.setState({ hubRuntime: { apps: [{
        appId: 'orbit-desktop-pet', name: '桌宠', type: 'miniapp', engine: 'web', version: '1.0.0',
        mode: 'overlay', supportedModes: ['overlay'], source: 'installed', sidepanelWidth: 400,
        crossOriginIsolated: false, loading: false, overlayHidden: false,
      }] } });
      await flush();
    });
    expect(button('停止').disabled).toBe(false);
    expect(button('卸载')).toBeUndefined();
  } finally {
    status.mockRestore();
  }
});

test('版本请求挂起时可以停止、确认卸载，失败实例可重新加载且不误报运行中', async () => {
  const version = Promise.withResolvers<typeof target>();
  spyOn(service, 'getOfficialRelease').mockReturnValue(version.promise);
  const instance: RunningMiniAppState = {
    appId: target.appId, name: '桌宠', type: 'miniapp', engine: 'web', version: '1.0.0',
    mode: 'overlay', supportedModes: ['overlay'], source: 'installed', sidepanelWidth: 400,
    crossOriginIsolated: false, loading: true, overlayHidden: false,
  };
  const runtime = (apps: RunningMiniAppState[]) => useOrbitStore.setState({ hubRuntime: { apps } });
  const reload = mock(async () => runtime([{ ...instance, loading: false }]));
  const close = mock(async () => runtime([]));
  const uninstall = mock(async () => {});
  Object.assign(window, { orbit: { hub: {
    listInstalled: async () => [{ appId: target.appId, version: '1.0.0', sha256: 'a'.repeat(64) }],
    getRuntimeSnapshot: async () => useOrbitStore.getState().hubRuntime, reload, close, uninstall,
  } } });
  useOrbitStore.setState({ refreshHubLocal: async () => {} });
  runtime([instance]);
  page = await mount(app);
  expect(page.el.textContent).toContain('启动中');
  expect(button('停止').disabled).toBe(false);
  await act(async () => { runtime([{ ...instance, loading: false, error: 'ERR_FILE_NOT_FOUND' }]); await flush(); });
  expect(page.el.textContent).toContain('启动失败');
  expect(page.el.textContent).not.toContain('运行中');
  expect(button('卸载')).toBeUndefined();
  await act(async () => { button('重新加载').click(); await flush(); });
  expect(reload).toHaveBeenCalledWith(target.appId);
  expect(page.el.textContent).toContain('运行中');
  await act(async () => { button('停止').click(); await flush(); });
  expect(close).toHaveBeenCalledWith(target.appId);
  expect(button('启动')).toBeUndefined();
  await act(async () => { button('卸载').click(); await flush(); });
  await act(async () => { button('确认卸载').click(); await flush(); });
  expect(uninstall).toHaveBeenCalledWith(target.appId);
  await act(async () => { version.resolve(target); await flush(); });
});

test('同版本摘要不同仍提示更新，检查失败后能重试', async () => {
  spyOn(service, 'getOfficialStatus').mockResolvedValue({ ...available, installedVersion: '1.0.0', installedSha256: 'b'.repeat(64) });
  spyOn(service, 'getOfficialRelease').mockRejectedValueOnce(new Error('当前账号无权访问该应用')).mockResolvedValue(target);
  page = await mount(app);
  expect(page.el.textContent).toContain('无权访问');
  expect(button('卸载').disabled).toBe(false);
  await act(async () => { button('刷新状态').click(); await flush(); });
  expect(button('更新并启动').disabled).toBe(false);
  expect(page.el.textContent).not.toContain('无权访问');
});

test('卸载需要明确确认，提示共享范围和保留数据', async () => {
  const status = spyOn(service, 'getOfficialStatus').mockResolvedValue({ ...available, installedVersion: '1.0.0' });
  const remove = spyOn(service, 'uninstallOfficial').mockResolvedValue(undefined);
  try {
    page = await mount(app);
    await act(async () => { button('卸载').click(); await flush(); });
    expect(document.body.textContent).toContain('所有账号');
    expect(document.body.textContent).toContain('个人皮肤会保留');
    expect(remove).not.toHaveBeenCalled();
    await act(async () => { button('确认卸载').click(); await flush(); });
    expect(remove).toHaveBeenCalledTimes(1);
  } finally {
    status.mockRestore();
    remove.mockRestore();
  }
});
