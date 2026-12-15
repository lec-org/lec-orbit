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
    await act(async () => { update().click(); });
    await select('桌宠与推送 Bot');
    expect(visible().textContent).toContain('导入形象包');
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
