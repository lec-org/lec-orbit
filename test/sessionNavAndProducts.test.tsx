import { afterEach, expect, mock, test } from 'bun:test';
import { STUDIO_PRODUCTS } from '../src/shared/products';
import { ProductNavPage } from '../src/pages/product-nav';
import {
  readSessionNavState,
  useOrbitStore,
  writeSessionNavState,
} from '../src/stores/useOrbitStore';
import { mount, setupDom } from './helpers/queryDom';
import { member, setupOrbit } from './helpers/orbitQueries';

afterEach(() => {
  try {
    window.sessionStorage?.clear();
  } catch {
    // 忽略无 DOM 测试环境
  }
  mock.restore();
});

test('页面导航状态在当前窗口重载周期内持久保留，非法或损坏内容安全回退默认值', () => {
  setupDom();
  setupOrbit();
  window.sessionStorage.clear();

  expect(readSessionNavState()).toEqual({
    activeTab: 'punch-today',
    captainAdminSection: null,
    growthSegment: 'calendar',
  });

  useOrbitStore.getState().setCaptainAdminSection('ledger');
  useOrbitStore.getState().setGrowthSegment('titles');
  useOrbitStore.getState().setActiveTab('captain-admin');

  expect(readSessionNavState()).toEqual({
    activeTab: 'captain-admin',
    captainAdminSection: 'ledger',
    growthSegment: 'titles',
  });

  window.sessionStorage.setItem('orbit:session-nav:v1', '{broken');
  expect(readSessionNavState()).toEqual({
    activeTab: 'punch-today',
    captainAdminSection: null,
    growthSegment: 'calendar',
  });

  writeSessionNavState({
    activeTab: 'invalid-tab' as never,
    captainAdminSection: 'invalid-section' as never,
    growthSegment: 'invalid-segment' as never,
  });
  expect(readSessionNavState()).toEqual({
    activeTab: 'punch-today',
    captainAdminSection: null,
    growthSegment: 'calendar',
  });
});

test('应用导航已移除网页打卡与 Punch 后台，并更新官网、云盘、GitHub、工坊文档与 Logto 后台图标', async () => {
  setupDom();
  setupOrbit();
  useOrbitStore.setState({ auth: member('队长', true) });
  const ids = STUDIO_PRODUCTS.map((item) => item.id);
  expect(ids).not.toContain('lec-punch');
  expect(ids).not.toContain('punch-admin');

  const page = await mount(<ProductNavPage />);
  try {
    const imgs = Array.from(page.el.querySelectorAll('img')).map((img) => img.getAttribute('src'));
    expect(imgs).toContain('./website-icon.png');
    expect(imgs).toContain('./drive-icon.png');
    expect(imgs.filter((src) => src === './icon.png').length).toBeGreaterThanOrEqual(2);
    expect(imgs.filter((src) => src === './sso-icon.png').length).toBeGreaterThanOrEqual(2);

    const githubCard = Array.from(page.el.querySelectorAll('h3')).find((el) =>
      el.textContent?.includes('GitHub 组织'),
    )?.closest('div')?.parentElement;
    expect(githubCard?.querySelector('svg')).not.toBeNull();
  } finally {
    await page.unmount();
  }
});
