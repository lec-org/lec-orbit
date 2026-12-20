import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { act } from 'react';
import * as service from '@/services/officialOverlay';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { OfficialOverlayControl } from '../src/pages/settings/OfficialOverlayControl';
import { mount, setupDom } from './helpers/queryDom';
import { flush, member } from './helpers/orbitQueries';

const app = <OfficialOverlayControl appId="orbit-desktop-pet" active />;
let page: Awaited<ReturnType<typeof mount>>;
const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent === label)!;
const available = {
  availableVersion: '1.0.0', running: false, needsUpdate: false, installedVersion: undefined, reason: undefined,
};

beforeEach(() => {
  setupDom();
  Object.assign(globalThis, {
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  });
  useOrbitStore.setState({ auth: member('A'), authEpoch: 1 });
});

afterEach(async () => {
  await page?.unmount();
  useOrbitStore.setState(useOrbitStore.getInitialState(), true);
});

test('切号后忽略之前的状态响应，登出隐藏安装入口', async () => {
  const old = Promise.withResolvers<typeof available>();
  const status = spyOn(service, 'getOfficialStatus').mockReturnValueOnce(old.promise)
    .mockResolvedValue({ ...available, installedVersion: '1.0.0' });
  try {
    page = await mount(app);
    await act(async () => { useOrbitStore.setState({ auth: member('B'), authEpoch: 2 }); await flush(); });
    await act(async () => { old.resolve(available); await flush(); });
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
    .mockResolvedValue({ ...entry, running: true, reason: '暂时离线' });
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
