import { expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import { DocWorkspacePage } from '../src/pages/doc-workspace';
import { orbitServerApi } from '../src/services/orbitServerApi';
import { mount, setupDom } from './helpers/queryDom';
import { flush, member, setupOrbit, state } from './helpers/orbitQueries';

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

test('云文档编辑权申请在重开、取消、切号时重置理由并绑定当前目标提交', async () => {
  setupDom();
  Object.assign(globalThis, {
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  });
  const { bridge } = setupOrbit();
  const controls = await import('@lec-space/ui/input');
  spyOn(controls, 'Textarea').mockImplementation(({ onValueChange, value, ...p }: any) => (
    <textarea {...p} value={value} onInput={(e) => onValueChange?.(e.currentTarget.value)} />
  ));
  let triggerEdit!: (payload: { pageId?: string; pageSlug?: string; pageTitle?: string; reason?: string }) => void;
  spyOn(bridge.doc, 'onEditRequestTriggered').mockImplementation((cb) => {
    triggerEdit = cb;
    return () => {};
  });
  spyOn(bridge.doc, 'activate').mockResolvedValue({ ...state().docState, active: true, mounted: true });
  const submitGate = Promise.withResolvers<{ description?: string }>();
  const createReq = spyOn(orbitServerApi, 'createDocEditRequest').mockReturnValueOnce(submitGate.promise as never);
  state().setAuthState(member('甲'));
  await flush();

  const page = await mount(<DocWorkspacePage />);
  const getTextarea = () => document.body.querySelector<HTMLTextAreaElement>('textarea');
  const setReason = async (text: string) =>
    act(async () => {
      const el = getTextarea()!;
      el.value = text;
      el.dispatchEvent(new window.Event('input', { bubbles: true }));
      await flush();
    });
  try {
    // 1. 打开文档 A 并输入理由，取消后再打开文档 B（未带 reason）时理由必须清空
    await act(async () => {
      triggerEdit({ pageId: 'doc-a', pageTitle: '文档甲', reason: '初始理由A' });
      await flush();
    });
    expect(getTextarea()?.value).toBe('初始理由A');
    await setReason('手动修改后的理由A');
    expect(getTextarea()?.value).toBe('手动修改后的理由A');

    const cancelBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent === '取消')!;
    await act(async () => {
      cancelBtn.click();
      await flush();
    });
    expect(getTextarea()).toBeNull();

    await act(async () => {
      triggerEdit({ pageId: 'doc-b', pageTitle: '文档乙' });
      await flush();
    });
    expect(getTextarea()?.value).toBe('');
    expect(document.body.textContent).toContain('文档乙');

    // 2. 提交文档 B 请求途中切换新目标文档 C，文档 B 的迟到响应不能关闭文档 C 弹窗或清掉理由
    await setReason('提交给文档乙的理由');
    const submitBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent === '发送给作者审批')!;
    await act(async () => {
      submitBtn.click();
      await flush();
    });
    expect(createReq).toHaveBeenCalledWith('doc-b', '提交给文档乙的理由');

    await act(async () => {
      triggerEdit({ pageId: 'doc-c', pageTitle: '文档丙', reason: '文档丙理由' });
      await flush();
    });
    await act(async () => {
      submitGate.resolve({ description: '文档乙已发' });
      await flush();
    });
    expect(document.body.textContent).toContain('文档丙');
    expect(getTextarea()?.value).toBe('文档丙理由');

    // 3. 切换账号立即关闭并重置编辑权申请状态
    await act(async () => {
      state().setAuthState(member('乙'));
      await flush();
    });
    expect(getTextarea()).toBeNull();
    await act(async () => {
      triggerEdit({ pageId: 'doc-d', pageTitle: '文档丁' });
      await flush();
    });
    expect(getTextarea()?.value).toBe('');
  } finally {
    await page.unmount();
    mock.restore();
  }
});
