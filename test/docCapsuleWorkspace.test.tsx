import { expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import { DocWorkspacePage } from '../src/pages/doc-workspace';
import { mount, setupDom } from './helpers/queryDom';
import { setupOrbit, state } from './helpers/orbitQueries';

test('提示条独占一行，视口缩小后同步原生坐标，编辑否决时保留页面并允许重试', async () => {
  setupDom();
  const { bridge } = setupOrbit();
  const doc = bridge.doc;
  let viewport!: HTMLElement;
  let measure!: () => void;
  class Observer {
    constructor(callback: () => void) { measure = callback; }
    observe(el: HTMLElement) { viewport = el; }
    disconnect() {}
  }
  Object.assign(globalThis, { ResizeObserver: Observer });
  const activate = spyOn(doc, 'activate').mockResolvedValue({ ...state().docState, active: true, mounted: true });
  const bounds = spyOn(doc, 'setBounds').mockResolvedValue(undefined);
  const reload = spyOn(doc, 'reload').mockImplementation(async () => {
    state().setDocState({ ...state().docState, capsuleUpdatingMessage: '正在同步编辑内容，稍后刷新' });
  });
  const page = await mount(<DocWorkspacePage />);
  try {
    expect(page.el.textContent).not.toContain('立即刷新');
    await act(async () => state().setDocState({ ...state().docState, capsuleUpdateReady: true }));
    const bar = page.el.querySelector('[role="status"]')!;
    expect(bar.textContent).toContain('云文档已更新，刷新后生效');
    expect(bar.nextElementSibling).toBe(viewport);
    expect(viewport.contains(bar)).toBe(false);
    viewport.getBoundingClientRect = () => new DOMRect(12, 96, 800, 504);
    measure();
    expect(bounds).toHaveBeenCalledWith({ x: 12, y: 96, width: 800, height: 504 });
    const button = bar.querySelector('button')!;
    expect(button.textContent).toBe('立即刷新');
    await act(async () => button.click());
    expect(reload).toHaveBeenCalledTimes(1);
    expect(bar.textContent).toContain('正在同步编辑内容，稍后刷新');
    expect(button.disabled).toBe(false);
    expect(activate).toHaveBeenCalledTimes(1);
    await act(async () => state().setDocState({ ...state().docState, capsulePreparing: true }));
    expect(page.el.textContent).toContain('正在准备云文档');
    expect(page.el.textContent).not.toContain('立即刷新');
    await act(async () => state().setDocState({ ...state().docState, overlayHidden: true }));
    expect(page.el.textContent).toContain('文档视图已临时避让当前弹窗');
    expect(page.el.textContent).not.toContain('正在准备云文档');
  } finally {
    await page.unmount();
    mock.restore();
  }
});
