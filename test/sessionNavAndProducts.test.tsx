import { afterEach, expect, mock, test } from 'bun:test';
import { act } from 'react';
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

test('应用导航精简卡片后仍能按原副标题和用途搜索', async () => {
  setupDom();
  setupOrbit();
  useOrbitStore.setState({ auth: member('队长', true) });
  const page = await mount(<ProductNavPage />);
  try {
    const input = page.el.querySelector<HTMLInputElement>('[aria-label="搜索工作室应用"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    for (const [keyword, name] of [
      ['团队知识库', 'LecDoc 云文档'],
      ['多人实时协同文档', 'LecDoc 云文档'],
      ['题库与算法训练', 'LecOJ 在线判题'],
      ['工作室桌面工作台', 'Orbit 伴程'],
      ['lec code editor', 'Line 编辑器'],
      ['lec-org 代码托管', 'GitHub 组织'],
      ['小程序与小游戏容器指南', 'Orbit 工坊开发文档'],
      ['身份与权限管理', 'Logto Admin 控制台'],
      ['official website', '乐程官网'],
    ] as const) {
      await act(async () => {
        setValue.call(input, keyword);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect([...page.el.querySelectorAll('h3')].map(title => title.textContent)).toEqual([name]);
      expect(page.el.textContent).not.toContain(keyword);
    }
  } finally {
    await page.unmount();
  }
});
