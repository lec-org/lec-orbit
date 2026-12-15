import { expect, test } from 'bun:test';
import { act } from 'react';
import { SettingsPage } from '../src/pages/settings';
import { getOrbitClient } from '../src/services/orbitClient';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { mount, setupDom } from './helpers/queryDom';
import { flush } from './helpers/orbitQueries';

test('Windows 设置页打开和重新聚焦时同步自启，不覆盖尚未保存的程序坞预览', async () => {
  setupDom();
  const client = getOrbitClient();
  const config = useOrbitStore.getState().config;
  let autoLaunch = true;
  let autoLaunchUnavailable = false;
  let reads = 0;
  window.orbit = {
    ...client,
    platform: 'win32',
    system: {
      ...client.system,
      getConfig: async () => {
        reads++;
        return { ...config, autoLaunch, autoLaunchUnavailable };
      },
    },
  };
  const page = await mount(<SettingsPage theme="light" />);
  try {
    expect(useOrbitStore.getState().config.autoLaunch).toBe(true);
    await act(async () => {
      page.el.querySelector<HTMLButtonElement>('[role="tab"][aria-label="外观与桌面"]')!.click();
    });
    autoLaunchUnavailable = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await flush();
    });
    expect(page.el.textContent).toContain('无法确认 Windows 启动项状态');
    autoLaunchUnavailable = false;
    autoLaunch = false;
    await act(async () => {
      useOrbitStore.setState({ config: { ...useOrbitStore.getState().config, dockBaseSize: 43 } });
      window.dispatchEvent(new Event('focus'));
      await flush();
    });
    expect(useOrbitStore.getState().config).toMatchObject({ autoLaunch: false, dockBaseSize: 43 });
    expect(page.el.textContent).not.toContain('无法确认 Windows 启动项状态');
  } finally {
    await page.unmount();
  }
  window.dispatchEvent(new Event('focus'));
  expect(reads).toBe(3);
});
