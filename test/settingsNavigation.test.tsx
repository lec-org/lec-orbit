import { expect, mock, test } from 'bun:test';
import { act } from 'react';
import { SettingsPage } from '../src/pages/settings';
import { getOrbitClient } from '../src/services/orbitClient';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { mount, setupDom } from './helpers/queryDom';
import { flush } from './helpers/orbitQueries';

test('游客只看到个人设置，切换分组保留更新请求、禁用状态和完成结果', async () => {
  setupDom();
  const client = getOrbitClient();
  const check = Promise.withResolvers<Awaited<ReturnType<typeof client.system.checkUpdate>>>();
  const checkUpdate = mock(() => check.promise);
  const listStudioInvites = mock(async () => []);
  window.orbit = { ...client, auth: { ...client.auth, listStudioInvites }, system: { ...client.system, checkUpdate } };
  const page = await mount(<SettingsPage theme="light" />);
  const visible = () => page.el.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!;
  const select = (name: string) => act(async () => {
    page.el.querySelector<HTMLButtonElement>(`[role="tab"][aria-label="${name}"]`)!.click();
  });
  const update = () => [...visible().querySelectorAll('button')].find(button => button.textContent === '检查更新')!;
  try {
    expect(visible().textContent).toContain('立即登录');
    expect(page.el.textContent).not.toContain('前往管理中心');
    expect(page.el.textContent).not.toContain('修改密码');
    await select('快捷键与存储');
    expect(visible().textContent).not.toContain('v0.1.0');
    await act(async () => { update().click(); });
    await select('桌宠与推送 Bot');
    expect(visible().textContent).toContain('桌宠成长档案');
    expect(visible().textContent).not.toContain('导入形象包');
    expect(visible().textContent).toContain('登录 LecSSO');
    await select('快捷键与存储');
    expect(update().disabled).toBe(true);
    await select('外观与桌面');
    await act(async () => {
      check.resolve({ ...await client.system.getUpdateState(), checked: true, currentVersion: '1.2.3' });
      await flush();
    });
    expect(visible().textContent).not.toContain('1.2.3');
    await select('快捷键与存储');
    expect(visible().textContent).toContain('v1.2.3');
    expect(update().disabled).toBe(false);
    expect(checkUpdate).toHaveBeenCalledTimes(1);
    expect(listStudioInvites).not.toHaveBeenCalled();
  } finally {
    await page.unmount();
    useOrbitStore.setState(useOrbitStore.getInitialState(), true);
  }
});

test('更新日志不拿已安装版本代替未知的新版本，收到版本号后只显示一个 v 前缀', async () => {
  setupDom();
  Object.assign(globalThis, {
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  });
  const client = getOrbitClient();
  const getVersionChangelog = mock(async () => null);
  window.orbit = { ...client, system: { ...client.system, getVersionChangelog } };
  const info = { currentVersion: '1.2.3', checked: true, available: true };
  useOrbitStore.setState({ settingsCategory: 'storage', updateInfo: info, refreshStudioMembers: async () => {} });
  const page = await mount(<SettingsPage theme="light" />);
  try {
    expect(page.el.textContent).not.toContain('undefined');
    const log = [...page.el.querySelectorAll('button')].find(button => button.textContent === '更新日志')!;
    await act(async () => { log.click(); await flush(); });
    const dialog = () => document.querySelector('[role="dialog"]')!.textContent;
    expect(dialog()).toContain('Orbit 更新日志');
    expect(dialog()).not.toContain('新版本 v1.2.3');
    expect(getVersionChangelog).not.toHaveBeenCalled();
    await act(async () => {
      useOrbitStore.setState({ updateInfo: { ...info, latestVersion: ' v1.3.0 ' } });
      await flush();
    });
    expect(page.el.textContent).toContain('v1.3.0 更新日志');
    expect(dialog()).toContain('发现 Orbit 新版本 v1.3.0');
    expect(getVersionChangelog).toHaveBeenCalledWith('1.3.0');
  } finally {
    await page.unmount();
    useOrbitStore.setState(useOrbitStore.getInitialState(), true);
  }
});
