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

async function setup({ shortcut = '', active = true, desktop = true, platform = 'win32' as NodeJS.Platform } = {}) {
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
      ...client, platform,
      system: { ...client.system, setGlobalShortcut, setShortcutRecording, isGlobalShortcutActive, updateConfig },
    };
  }
  const { GlobalShortcutSettings } = await import('../src/pages/settings/GlobalShortcutSettings');
  page = await mount(<GlobalShortcutSettings />);
  const { el } = page;
  const button = el.querySelector<HTMLButtonElement>('button')!;
  const click = (target = button) => act(async () => { target.click(); });
  const send = (type: 'keydown' | 'keyup') => async (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent(type, { key, ...init, bubbles: true, cancelable: true });
    await act(async () => { button.dispatchEvent(event); });
    return event;
  };
  const clear = () => click(el.querySelector<HTMLButtonElement>('[aria-label="清除呼出/隐藏主界面快捷键"]')!);
  const saved = () => useOrbitStore.getState().config.globalShortcuts.toggleMainWindow;
  const status = () => el.querySelector('[role="status"]')?.textContent;
  const error = () => el.querySelector('[role="alert"]')?.textContent;
  return { el, button, click, press: send('keydown'), release: send('keyup'), clear, saved, status, error,
    setGlobalShortcut, setShortcutRecording, isGlobalShortcutActive, updateConfig };
}

const ctrl = { ctrlKey: true };

test('松开单键后等待桌面端成功才更新对应字段，可重设和清除', async () => {
  const { el, button, click, press, release, status, clear, saved, setGlobalShortcut, setShortcutRecording,
    isGlobalShortcutActive, updateConfig } = await setup();
  expect(el.textContent).toContain('全局快捷键');
  expect(el.textContent).toContain('呼出/隐藏主界面');
  expect(el.querySelectorAll('[role="group"]')).toHaveLength(1);
  expect(el.textContent).toContain('同时触发其他应用的快捷键');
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
  expect(status()).toBe('Ctrl+Shift+O');
  expect(setGlobalShortcut).not.toHaveBeenCalled();
  await release('o');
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
  expect(saved()).toBe('Ctrl+Shift+O');
  await release('F10');
  expect(saved()).toBe('F10');
  await clear();
  expect(setShortcutRecording.mock.calls).toEqual([[true], [false], [true], [false]]);
  expect(setGlobalShortcut.mock.calls).toEqual([
    ['toggleMainWindow', 'Ctrl+Shift+O'], ['toggleMainWindow', 'F10'], ['toggleMainWindow', ''],
  ]);
  expect(saved()).toBe('');
  expect(el.textContent).toContain('未设置');
  expect(isGlobalShortcutActive).toHaveBeenCalledTimes(2);
  expect(updateConfig).not.toHaveBeenCalled();
});

test('开始录制时通知主进程暂停原生快捷键，录制中卸载时恢复', async () => {
  const { click, press, release, setGlobalShortcut, setShortcutRecording } = await setup();
  expect(setShortcutRecording).not.toHaveBeenCalled();
  await click();
  await press('k', ctrl);
  await press('v', ctrl);
  expect(setShortcutRecording.mock.calls).toEqual([[true]]);
  await page.render(null);
  await release('v', ctrl);
  expect(setGlobalShortcut).not.toHaveBeenCalled();
  expect(setShortcutRecording.mock.calls).toEqual([[true], [false]]);
});

test('仅录制时拦截命令面板快捷键，无效组合可继续录制，Tab 保留默认行为', async () => {
  const { el, button, click, press, release, setGlobalShortcut, setShortcutRecording } = await setup();
  const onKeyDown = mock(() => {});
  window.addEventListener('keydown', onKeyDown);
  await click();
  await press('x', { shiftKey: true });
  expect(el.querySelector('[role="alert"]')?.textContent).toContain('Ctrl');
  await release('x');
  expect((await press('k', { ctrlKey: true })).defaultPrevented).toBe(true);
  expect(onKeyDown).not.toHaveBeenCalled();
  expect(el.querySelector('[role="alert"]')).toBeNull();
  await release('k', ctrl);
  expect(el.querySelector('[role="alert"]')?.textContent).toContain('快捷命令');
  expect(setShortcutRecording.mock.calls).toEqual([[true]]);
  await press('F24');
  expect((await press('Tab', { shiftKey: true })).defaultPrevented).toBe(false);
  await release('F24');
  expect(setShortcutRecording.mock.calls).toEqual([[true], [false]]);
  expect(button.textContent).toBe('设置');
  expect(el.querySelector('[role="alert"]')).toBeNull();
  expect((await press('k', { ctrlKey: true })).defaultPrevented).toBe(false);
  expect(onKeyDown).toHaveBeenCalledTimes(2);
  expect(setGlobalShortcut).not.toHaveBeenCalled();
  window.removeEventListener('keydown', onKeyDown);
});

for (const [platform, modifier, flags, label, accelerator] of [
  ['win32', 'Control', ctrl, 'Ctrl', 'Ctrl+K+V'],
  ['darwin', 'Meta', { metaKey: true }, '⌘', 'Super+K+V'],
] as const) {
  test(`${label}+K 仅在单独松开时报冲突，继续按 V 后松开任一已录入的键只保存一次`, async () => {
    const { click, press, release, saved, status, error, setGlobalShortcut, setShortcutRecording } = await setup({ platform });
    await click();
    await press(modifier, flags);
    expect(status()).toBe(label);
    await press('k', flags);
    expect(status()).toBe(`${label}+K`);
    expect(error()).toBeUndefined();
    await release('k', flags);
    expect(error()).toContain('快捷命令');
    await press('k', flags);
    await press('k', { ...flags, repeat: true });
    await press('v', flags);
    await release('x', flags);
    expect(status()).toBe(`${label}+K+V`);
    expect(error()).toBeUndefined();
    expect(setGlobalShortcut).not.toHaveBeenCalled();
    await release(platform === 'darwin' ? modifier : 'v');
    expect(saved()).toBe(accelerator);
    await release('k');
    expect(setGlobalShortcut.mock.calls).toEqual([['toggleMainWindow', accelerator]]);
    expect(setShortcutRecording.mock.calls).toEqual([[true], [false]]);
  });
}

test('不保存无效组合的前缀或后缀，松开后可重录三个不同的字母或数字', async () => {
  const { click, press, release, saved, status, error, setGlobalShortcut } = await setup({ shortcut: 'F8' });
  await click();
  for (const keys of [['j', 'j'], ['x', 'F8'], ['x', ' '], ['j', 'k', 'l', 'm']]) {
    for (const key of keys) await press(key, ctrl);
    expect(error()).toContain('不同的字母或数字');
    await press('q', ctrl);
    for (const key of [...keys, 'q']) await release(key, ctrl);
    expect(saved()).toBe('F8');
  }
  for (const key of ['Shift', 'AltGraph', 'v']) {
    await press('a', ctrl);
    await press(key, { ...ctrl, shiftKey: true });
    expect(error()).toContain('修饰键');
    await release(key, ctrl);
    await release('a', ctrl);
  }
  await press('a', ctrl);
  await press('2', ctrl);
  await press('c', ctrl);
  expect(error()).toBeUndefined();
  expect(status()).toBe('Ctrl+A+2+C');
  expect(setGlobalShortcut).not.toHaveBeenCalled();
  await release('Control');
  expect(setGlobalShortcut.mock.calls).toEqual([['toggleMainWindow', 'Ctrl+A+2+C']]);
});

test('Mac QWERTZ 松开首个普通键时保存多键的实际键位，预览和单键仍使用当前布局的字符', async () => {
  const { click, press, release, status, saved, setGlobalShortcut } = await setup({ platform: 'darwin' });
  const meta = { metaKey: true, code: 'MetaLeft' };
  const z = { metaKey: true, code: 'KeyY' };
  const v = { metaKey: true, code: 'KeyV' };
  await click();
  await press('Meta', meta);
  await press('z', z);
  expect(status()).toBe('⌘+Z');
  await press('v', v);
  expect(status()).toBe('⌘+Z+V');
  expect(setGlobalShortcut).not.toHaveBeenCalled();
  await release('z', z);
  expect(saved()).toBe('Super+Z@Y+V');
  expect(status()).toBe('⌘+Z+V');
  await release('v', v);
  await release('Meta');

  await click();
  await press('Meta', meta);
  await press('z', z);
  await release('Meta');
  expect(saved()).toBe('Super+Z');
  expect(status()).toBe('⌘+Z');
  expect(setGlobalShortcut.mock.calls).toEqual([
    ['toggleMainWindow', 'Super+Z@Y+V'], ['toggleMainWindow', 'Super+Z'],
  ]);
});

test('Mac 无效组合仅收到 ⌘ 的松开事件后仍可重录', async () => {
  const { click, press, release, error, setGlobalShortcut } = await setup({ platform: 'darwin' });
  await click();
  await press('k', { metaKey: true });
  await press('F1', { metaKey: true });
  await release('Meta');
  expect(error()).toContain('不同的字母或数字');
  await press('F1');
  await release('F1');
  expect(setGlobalShortcut.mock.calls).toEqual([['toggleMainWindow', 'F1']]);
});

test('输入法不参与录制，空格按下和松开均不触发按钮，仍可录制 Ctrl+Space', async () => {
  const { button, click, press, release, saved, status, setGlobalShortcut } = await setup();
  await click();
  await press('k', { ...ctrl, isComposing: true });
  await release('k', ctrl);
  await press('j', ctrl);
  await press('v', { ...ctrl, isComposing: true });
  await release('j', ctrl);
  await release('v');
  expect((await press(' ')).defaultPrevented).toBe(true);
  expect((await release(' ')).defaultPrevented).toBe(true);
  expect(button.textContent).toBe('取消');
  expect(setGlobalShortcut).not.toHaveBeenCalled();
  await press(' ', ctrl);
  expect(status()).toBe('Ctrl+Space');
  expect((await release(' ', ctrl)).defaultPrevented).toBe(true);
  expect(saved()).toBe('Ctrl+Space');
});

test('点击取消、Esc、按钮或窗口失焦均保留原键，恢复注册后再检查是否生效', async () => {
  const { el, button, click, press, release, saved, error, setGlobalShortcut, setShortcutRecording,
    isGlobalShortcutActive } = await setup({ shortcut: 'Super+F8' });
  const calls: string[] = [];
  setShortcutRecording.mockImplementation(recording => { calls.push(recording ? 'pause' : 'resume'); });
  isGlobalShortcutActive.mockImplementation(async () => { calls.push('check'); return false; });
  for (const cancel of [click, () => press('Escape'), () => act(async () => { button.blur(); }),
    () => act(async () => { window.dispatchEvent(new Event('blur')); })]) {
    calls.length = 0;
    await click();
    await press('k', ctrl);
    await press('v', ctrl);
    expect(button.textContent).toBe('取消');
    expect(calls).toEqual(['pause']);
    expect(error()).toBeUndefined();
    await cancel();
    await release('v', ctrl);
    expect(calls).toEqual(['pause', 'resume', 'check']);
    expect(error()).toBe('快捷键未生效，请重设或清除。');
    expect(el.querySelector('kbd')?.textContent).toBe('Win+F8');
    expect(saved()).toBe('Super+F8');
  }
  expect(setGlobalShortcut).not.toHaveBeenCalled();
});

test('保存期间不检查，保存失败且旧键未能恢复时同时提示两个问题', async () => {
  const { el, click, press, release, saved, setGlobalShortcut, isGlobalShortcutActive } = await setup({ shortcut: 'F8' });
  const pending = Promise.withResolvers<void>();
  setGlobalShortcut.mockReturnValueOnce(pending.promise);
  isGlobalShortcutActive.mockClear();
  isGlobalShortcutActive.mockResolvedValueOnce(false);
  await click();
  await press('F9');
  await release('F9');
  expect(isGlobalShortcutActive).not.toHaveBeenCalled();
  await act(async () => { pending.reject(new Error('无法写入设置')); });
  expect(isGlobalShortcutActive.mock.calls).toEqual([['toggleMainWindow']]);
  expect(saved()).toBe('F8');
  expect(Array.from(el.querySelectorAll('[role="alert"]'), node => node.textContent)).toEqual([
    '无法写入设置', '快捷键未生效，请重设或清除。',
  ]);
});

test('启动未生效时提示重设或清除，保存失败保留旧键，重试成功才撤掉警告', async () => {
  const { el, click, press, release, clear, saved, setGlobalShortcut, setShortcutRecording,
    isGlobalShortcutActive } = await setup({ shortcut: 'F3', active: false });
  expect(isGlobalShortcutActive).toHaveBeenCalledWith('toggleMainWindow');
  expect(el.querySelector('[role="alert"]')?.textContent).toBe('快捷键未生效，请重设或清除。');
  setGlobalShortcut.mockRejectedValueOnce(new Error('快捷键已被占用'));
  await click();
  await press('k', ctrl);
  await press('v', ctrl);
  await release('k', ctrl);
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
  await press('F24');
  await release('F24');
  expect(saved()).toBe('F24');
  expect(el.querySelector('[role="alert"]')).toBeNull();
});

test('浏览器预览提示仅桌面端可设置，不能录制或伪装保存成功', async () => {
  const { el, button, click, press, release, saved } = await setup({ desktop: false });
  expect(el.textContent).toContain('桌面客户端');
  expect(button.disabled).toBe(true);
  await click();
  await press('F8');
  await release('F8');
  expect(saved()).toBe('');
  expect(el.textContent).toContain('未设置');
});
