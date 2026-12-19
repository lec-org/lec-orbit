import { afterEach, expect, mock, test } from 'bun:test';
import { act } from 'react';
import { getOrbitClient } from '../src/services/orbitClient';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { mount, setupDom } from './helpers/queryDom';

let page: Awaited<ReturnType<typeof mount>>;
afterEach(async () => {
  await page.unmount();
  useOrbitStore.setState(useOrbitStore.getInitialState(), true);
});

async function setup({ shortcut = '', active = true, desktop = true } = {}) {
  setupDom();
  const initial = useOrbitStore.getState().config;
  if (shortcut) useOrbitStore.setState({ config: { ...initial, globalShortcuts: { toggleMainWindow: shortcut } } });
  const client = getOrbitClient();
  const setGlobalShortcut = mock(async (_action: string, _key: string) => {});
  const setShortcutRecording = mock((_recording: boolean) => {});
  const isGlobalShortcutActive = mock(async (_action: string) => active);
  const updateConfig = mock(async () => initial);
  if (desktop) {
    window.orbit = {
      ...client, platform: 'win32',
      system: { ...client.system, setGlobalShortcut, setShortcutRecording, isGlobalShortcutActive, updateConfig },
    };
  }
  const { GlobalShortcutSettings } = await import('../src/pages/settings/GlobalShortcutSettings');
  page = await mount(<GlobalShortcutSettings />);
  const { el } = page;
  const button = el.querySelector<HTMLButtonElement>('button')!;
  const click = (target = button) => act(async () => { target.click(); });
  const press = async (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, ...init, bubbles: true, cancelable: true });
    await act(async () => { button.dispatchEvent(event); });
    return event;
  };
  const clear = () => click(el.querySelector<HTMLButtonElement>('[aria-label="清除呼出/隐藏主界面快捷键"]')!);
  const saved = () => useOrbitStore.getState().config.globalShortcuts.toggleMainWindow;
  return { el, button, click, press, clear, saved, setGlobalShortcut, setShortcutRecording, isGlobalShortcutActive, updateConfig };
}

test('默认未设置，按键后等待桌面端成功才更新对应字段，可重设和清除', async () => {
  const { el, button, click, press, clear, saved, setGlobalShortcut, setShortcutRecording,
    isGlobalShortcutActive, updateConfig } = await setup();
  expect(el.textContent).toContain('全局快捷键');
  expect(el.textContent).toContain('呼出/隐藏主界面');
  expect(el.textContent).toContain('未设置');
  expect(isGlobalShortcutActive).not.toHaveBeenCalled();
  const pending = Promise.withResolvers<void>();
  setGlobalShortcut.mockReturnValueOnce(pending.promise);
  await click();
  expect(document.activeElement).toBe(button);
  await press('Control', { ctrlKey: true });
  await press('F2', { repeat: true });
  expect(setGlobalShortcut).not.toHaveBeenCalled();
  await press('o', { ctrlKey: true, shiftKey: true });
  expect(setGlobalShortcut).toHaveBeenCalledWith('toggleMainWindow', 'Ctrl+Shift+O');
  expect(setShortcutRecording.mock.calls).toEqual([[true], [false]]);
  expect(button.disabled).toBe(true);
  expect(saved()).toBe('');
  await act(async () => {
    useOrbitStore.setState(({ config }) => ({ config: { ...config, theme: 'dark' } }));
    pending.resolve();
  });
  expect(useOrbitStore.getState().config.theme).toBe('dark');
  expect(saved()).toBe('Ctrl+Shift+O');
  expect(el.querySelector('kbd')?.textContent).toBe('Ctrl+Shift+O');
  expect(button.textContent).toBe('重设');
  await click();
  await press('F10');
  expect(saved()).toBe('F10');
  await clear();
  expect(setShortcutRecording.mock.calls).toEqual([[true], [false], [true], [false]]);
  expect(setGlobalShortcut.mock.calls).toEqual([
    ['toggleMainWindow', 'Ctrl+Shift+O'], ['toggleMainWindow', 'F10'], ['toggleMainWindow', ''],
  ]);
  expect(saved()).toBe('');
  expect(el.textContent).toContain('未设置');
  expect(updateConfig).not.toHaveBeenCalled();
});

test('开始录制时通知主进程暂停原生快捷键，录制中卸载时恢复', async () => {
  const { click, setShortcutRecording } = await setup();
  expect(setShortcutRecording).not.toHaveBeenCalled();
  await click();
  expect(setShortcutRecording.mock.calls).toEqual([[true]]);
  await page.render(null);
  expect(setShortcutRecording.mock.calls).toEqual([[true], [false]]);
});

test('仅录制时拦截命令面板快捷键，无效组合可继续录制，Tab 保留默认行为', async () => {
  const { el, button, click, press, setGlobalShortcut, setShortcutRecording } = await setup();
  const onKeyDown = mock(() => {});
  window.addEventListener('keydown', onKeyDown);
  await click();
  await press('x', { shiftKey: true });
  expect(el.querySelector('[role="alert"]')?.textContent).toContain('Ctrl');
  expect((await press('k', { ctrlKey: true })).defaultPrevented).toBe(true);
  expect(onKeyDown).not.toHaveBeenCalled();
  expect(el.querySelector('[role="alert"]')?.textContent).toContain('快捷命令');
  expect(setShortcutRecording.mock.calls).toEqual([[true]]);
  expect((await press('Tab', { shiftKey: true })).defaultPrevented).toBe(false);
  expect(setShortcutRecording.mock.calls).toEqual([[true], [false]]);
  expect(button.textContent).toBe('设置');
  expect(el.querySelector('[role="alert"]')).toBeNull();
  expect((await press('k', { ctrlKey: true })).defaultPrevented).toBe(false);
  expect(onKeyDown).toHaveBeenCalledTimes(2);
  expect(setGlobalShortcut).not.toHaveBeenCalled();
  window.removeEventListener('keydown', onKeyDown);
});

test('点击取消、Esc、按钮或窗口失焦均退出录制并保留原快捷键', async () => {
  const { el, button, click, press, saved, setGlobalShortcut, setShortcutRecording } = await setup({ shortcut: 'Super+F8' });
  for (const cancel of [click, () => press('Escape'), () => act(async () => { button.blur(); }),
    () => act(async () => { window.dispatchEvent(new Event('blur')); })]) {
    await click();
    expect(button.textContent).toBe('取消');
    await cancel();
    expect(setShortcutRecording.mock.calls).toEqual([[true], [false]]);
    setShortcutRecording.mockClear();
    expect(el.querySelector('kbd')?.textContent).toBe('Win+F8');
    expect(saved()).toBe('Super+F8');
  }
  expect(setGlobalShortcut).not.toHaveBeenCalled();
});

test('启动冲突可见，重设或清除失败不覆盖旧键，重试成功才撤掉警告', async () => {
  const { el, click, press, clear, saved, setGlobalShortcut, setShortcutRecording,
    isGlobalShortcutActive } = await setup({ shortcut: 'F3', active: false });
  expect(isGlobalShortcutActive).toHaveBeenCalledWith('toggleMainWindow');
  expect(el.querySelector('[role="alert"]')?.textContent).toContain('未生效');
  setGlobalShortcut.mockRejectedValueOnce(new Error('快捷键已被占用'));
  await click();
  await press('F4');
  expect(setShortcutRecording.mock.calls).toEqual([[true], [false]]);
  expect(el.querySelector('[role="alert"]')?.textContent).toBe('快捷键已被占用');
  expect(saved()).toBe('F3');
  setGlobalShortcut.mockRejectedValueOnce(new Error('无法写入设置'));
  await clear();
  expect(el.querySelector('[role="alert"]')?.textContent).toBe('无法写入设置');
  expect(el.querySelector('kbd')?.textContent).toBe('F3');
  expect(saved()).toBe('F3');
  isGlobalShortcutActive.mockResolvedValue(true);
  await click();
  await press('F5');
  expect(saved()).toBe('F5');
  expect(el.querySelector('[role="alert"]')).toBeNull();
});

test('浏览器预览提示仅桌面端可设置，不能录制或伪装保存成功', async () => {
  const { el, button, click, press, saved } = await setup({ desktop: false });
  expect(el.textContent).toContain('桌面客户端');
  expect(button.disabled).toBe(true);
  await click();
  await press('F8');
  expect(saved()).toBe('');
  expect(el.textContent).toContain('未设置');
});
