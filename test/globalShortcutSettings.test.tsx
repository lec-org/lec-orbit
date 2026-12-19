import { afterEach, expect, mock, test } from 'bun:test';
import { act } from 'react';
import { getOrbitClient } from '../src/services/orbitClient';
import { globalShortcutLabels, type GlobalShortcuts, type GlobalShortcutSlot } from '../src/shared/shortcuts';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { mount, setupDom } from './helpers/queryDom';

let page: Awaited<ReturnType<typeof mount>>;
afterEach(async () => {
  await page.unmount();
  useOrbitStore.setState(useOrbitStore.getInitialState(), true);
});

async function setup({ shortcut = '', shortcuts, active = true, desktop = true }: {
  shortcut?: string;
  shortcuts?: GlobalShortcuts;
  active?: boolean | ((action: string, slot?: GlobalShortcutSlot) => Promise<boolean>);
  desktop?: boolean;
} = {}) {
  setupDom();
  const initial = useOrbitStore.getState().config;
  if (shortcuts || shortcut) {
    useOrbitStore.setState({ config: { ...initial, globalShortcuts: shortcuts ?? { toggleMainWindow: shortcut } } });
  }
  const client = getOrbitClient();
  const setGlobalShortcut = mock(async (_action: string, _key: string, _slot?: GlobalShortcutSlot) => {});
  const setShortcutRecording = mock((_recording: boolean) => {});
  const isGlobalShortcutActive = mock(async (action: string, slot?: GlobalShortcutSlot) =>
    typeof active === 'boolean' ? active : active(action, slot));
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
  const byLabel = (label: string) => el.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const click = (target = button) => act(async () => { target.click(); });
  const press = async (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, ...init, bubbles: true, cancelable: true });
    await act(async () => { (document.activeElement ?? button).dispatchEvent(event); });
    return event;
  };
  const clear = () => click(byLabel('清除呼出/隐藏主界面快捷键'));
  const saved = () => useOrbitStore.getState().config.globalShortcuts.toggleMainWindow;
  return { el, button, byLabel, click, press, clear, saved, setGlobalShortcut, setShortcutRecording, isGlobalShortcutActive, updateConfig };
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
  expect(el.querySelector('button:enabled')).toBeNull();
  expect(button.disabled).toBe(true);
  await click();
  await press('F8');
  expect(saved()).toBe('');
  expect(el.textContent).toContain('未设置');
});

test('每个未绑定的动作只有一个设置入口，首次录制后才显示备用入口', async () => {
  const { el, byLabel, click, press, setGlobalShortcut } = await setup();
  expect(el.querySelectorAll('button')).toHaveLength(7);
  expect(el.textContent?.match(/在其他应用中也能使用/g)).toHaveLength(1);
  const entries = Object.entries(globalShortcutLabels);
  for (const [index, [action, label]] of entries.entries()) {
    const button = byLabel(`设置${label}快捷键`);
    expect(button.closest('[role="group"]')?.getAttribute('aria-labelledby')).toBe(`shortcut-${action}`);
    await click(button);
    await press(`F${index + 1}`);
    expect(byLabel(`设置${label}备用快捷键`).disabled).toBe(false);
  }
  expect(setGlobalShortcut.mock.calls).toEqual(entries.map(([action], i) => [action, `F${i + 1}`]));
});

test('主、备用快捷键可分别重设或清除，只剩备用时仍可录入主快捷键或清除备用', async () => {
  const { byLabel, click, press, setGlobalShortcut, isGlobalShortcutActive } = await setup({
    shortcuts: { toggleMainWindow: 'F1', openToday: 'F2', alternate: { toggleMainWindow: 'F3' } },
  });
  const shortcuts = () => useOrbitStore.getState().config.globalShortcuts;
  await click(byLabel('设置打开今日专注备用快捷键'));
  await press('F4');
  expect(isGlobalShortcutActive).toHaveBeenCalledWith('openToday', 'alternate');
  await click(byLabel('重设打开今日专注备用快捷键'));
  await press('F5');
  await click(byLabel('清除打开今日专注快捷键'));
  expect(shortcuts()).toEqual({ toggleMainWindow: 'F1', openToday: '', alternate: { toggleMainWindow: 'F3', openToday: 'F5' } });
  expect(byLabel('重设打开今日专注备用快捷键').disabled).toBe(false);
  await click(byLabel('设置打开今日专注快捷键'));
  await press('F6');
  expect(shortcuts().alternate?.openToday).toBe('F5');
  await click(byLabel('清除打开今日专注快捷键'));
  await click(byLabel('清除打开今日专注备用快捷键'));
  expect(byLabel('设置打开今日专注快捷键').closest('[role="group"]')?.querySelectorAll('button')).toHaveLength(1);
  expect(shortcuts().alternate).toEqual({ toggleMainWindow: 'F3', openToday: '' });
  expect(setGlobalShortcut.mock.calls).toEqual([
    ['openToday', 'F4', 'alternate'], ['openToday', 'F5', 'alternate'], ['openToday', ''],
    ['openToday', 'F6'], ['openToday', ''], ['openToday', '', 'alternate'],
  ]);
});

test('同一动作或其他动作的两组组合都参与冲突检查，换键可直接继续录制', async () => {
  const { el, byLabel, click, press, setGlobalShortcut, setShortcutRecording } = await setup({
    shortcuts: { toggleMainWindow: 'Control+G', alternate: { openSchedule: 'F9' } },
  });
  await click(byLabel('设置呼出/隐藏主界面备用快捷键'));
  await press('g', { ctrlKey: true });
  expect(el.querySelector('[role="alert"]')?.textContent).toContain('呼出/隐藏主界面');
  await press('F9');
  expect(el.querySelector('[role="alert"]')?.textContent).toContain(globalShortcutLabels.openSchedule);
  expect(setGlobalShortcut).not.toHaveBeenCalled();
  expect(setShortcutRecording.mock.calls).toEqual([[true]]);
  await press('F8');
  expect(setGlobalShortcut.mock.calls).toEqual([['toggleMainWindow', 'F8', 'alternate']]);
  expect(setShortcutRecording.mock.calls).toEqual([[true], [false]]);
  expect(el.querySelector('[role="alert"]')).toBeNull();
});

test('启动时分别检查两组快捷键，警告只关联失败的组合，检查异常不泄漏 IPC 信息', async () => {
  const { el, byLabel, click, isGlobalShortcutActive } = await setup({
    shortcuts: { toggleMainWindow: 'F1', alternate: { toggleMainWindow: 'F2', openInbox: 'F3' } },
    active: async (action, slot) => {
      if (action === 'openInbox') throw new Error('Error invoking remote method');
      return slot !== 'alternate';
    },
  });
  expect(isGlobalShortcutActive.mock.calls).toEqual([
    ['toggleMainWindow'], ['toggleMainWindow', 'alternate'], ['openInbox', 'alternate'],
  ]);
  const [conflict, failure] = el.querySelectorAll('[role="alert"]');
  expect(conflict.textContent).toContain('未生效');
  expect(byLabel('重设呼出/隐藏主界面备用快捷键').getAttribute('aria-describedby')).toContain(conflict.id);
  expect(byLabel('重设呼出/隐藏主界面快捷键').getAttribute('aria-describedby')).not.toContain(conflict.id);
  expect(failure.textContent).toBe('无法检查快捷键是否生效');
  await click(byLabel('清除打开通知中心备用快捷键'));
  expect(el.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(el.textContent).not.toContain('remote method');
});
