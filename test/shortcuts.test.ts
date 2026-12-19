import { expect, test } from 'bun:test';
import { formatShortcut, hasMultipleKeys, normalizeShortcut, shortcutFromEvent, splitShortcut, withShortcutPositions } from '../src/shared/shortcuts';

const key = { key: 'k', code: 'KeyK', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, repeat: false };

test('组合键录制区分主键区、小键盘与 macOS 修饰键', () => {
  expect(shortcutFromEvent({ ...key, ctrlKey: true, shiftKey: true }, 'win32')).toBe('Ctrl+Shift+K');
  expect(shortcutFromEvent({ ...key, ctrlKey: true, key: 'a', code: 'KeyQ' }, 'win32')).toBe('Ctrl+A');
  expect(shortcutFromEvent({ ...key, ctrlKey: true, shiftKey: true, key: '!', code: 'Digit1' }, 'win32')).toBe('Ctrl+Shift+1');
  expect(shortcutFromEvent({ ...key, altKey: true, key: '1', code: 'Numpad1' }, 'win32')).toBe('Alt+num1');
  expect(shortcutFromEvent({ ...key, key: 'F12', code: 'F12' }, 'linux')).toBe('F12');
  expect(shortcutFromEvent({ ...key, key: '˚', metaKey: true, altKey: true }, 'darwin')).toBe('Alt+Super+K');
  expect(formatShortcut('Alt+Super+K', 'darwin')).toBe('Option+⌘+K');
  expect(formatShortcut('Super+F12', 'win32')).toBe('Win+F12');
  expect(normalizeShortcut('Shift+CommandOrControl+K', 'darwin')).toBe('Shift+Super+K');
  expect(normalizeShortcut('CommandOrControl+Shift+K', 'win32')).toBe('Ctrl+Shift+K');
});

test('Mac 多键同时保留布局字符和检测用的键位，不改变其他平台与单键', () => {
  const codes = ['KeyY', 'KeyV'];
  const chord = normalizeShortcut(withShortcutPositions('Super+Z+V', codes, 'darwin'), 'darwin');
  expect(splitShortcut(chord)).toEqual({ modifiers: ['Super'], keys: ['Z', 'V'], positions: ['Y', 'V'] });
  expect(formatShortcut(chord, 'darwin')).toBe('⌘+Z+V');
  expect(withShortcutPositions('Super+Z', ['KeyY'], 'darwin')).toBe('Super+Z');
  expect(withShortcutPositions('Ctrl+Z+V', codes, 'win32')).toBe('Ctrl+Z+V');
  expect(() => normalizeShortcut(chord, 'linux')).toThrow();
  for (const invalid of ['Super+Z@Y', 'Super+Z@Y+Y', 'Super+Z@Y+Z', 'Ctrl+C@X@J+K']) {
    expect(() => normalizeShortcut(invalid, 'darwin')).toThrow();
  }
});

test('跳过修饰键、输入法和长按重复事件，拒绝普通输入、无效组合及快捷命令键', () => {
  expect(shortcutFromEvent({ ...key, key: 'Control', ctrlKey: true }, 'win32')).toBeNull();
  expect(shortcutFromEvent({ ...key, nativeEvent: { isComposing: true } }, 'win32')).toBeNull();
  expect(shortcutFromEvent({ ...key, repeat: true }, 'win32')).toBeNull();
  for (const invalid of ['K', 'Shift+K', 'Ctrl+', 'Ctrl+Alt', 'Ctrl+Ctrl+Y', 'Ctrl+F25', 'Command+K', null]) {
    expect(() => normalizeShortcut(invalid, 'win32')).toThrow();
  }
  expect(() => normalizeShortcut('Ctrl+K', 'win32')).toThrow('快捷命令');
  expect(() => normalizeShortcut('CommandOrControl+K', 'darwin')).toThrow('快捷命令');
  expect(normalizeShortcut('', 'win32')).toBe('');
});

test('保留键可作为多键预览的一部分，单独结束仍拒绝，普通键不能误当作修饰键', () => {
  const k = { ...key, ctrlKey: true };
  const v = { ...k, key: 'v', code: 'KeyV' };
  const preview = shortcutFromEvent(k, 'win32', '')!;
  expect(preview).toBe('Ctrl+K');
  expect(() => normalizeShortcut(preview, 'win32')).toThrow('快捷命令');
  expect(shortcutFromEvent(v, 'win32', preview)).toBe('Ctrl+K+V');
  expect(shortcutFromEvent({ ...v, repeat: true }, 'win32', preview)).toBeNull();
  expect(() => shortcutFromEvent({ ...v, altKey: true }, 'win32', preview)).toThrow('修饰键');
  expect(normalizeShortcut('CommandOrControl+K+V', 'darwin')).toBe('Super+K+V');
  expect(formatShortcut('Super+K+V', 'darwin')).toBe('⌘+K+V');
  expect(normalizeShortcut('Alt+Control+W+5+A', 'linux')).toBe('Ctrl+Alt+W+5+A');
  expect(splitShortcut('Ctrl+Alt+W+5+A')).toEqual({ modifiers: ['Ctrl', 'Alt'], keys: ['W', '5', 'A'] });
  for (const input of ['Ctrl+V+V', 'Ctrl+K+Shift', 'Ctrl+K+Space', 'K+V', 'Shift+K+V', 'Ctrl+K+V+X+Y', 'Ctrl+K+', 'Ctrl+F2+V']) {
    expect(() => normalizeShortcut(input, 'win32')).toThrow();
  }
  for (const value of ['Ctrl+Tab', 'cmdorctrl+Shift+K', 'Control+Alt+F24', 'Option+Plus']) expect(hasMultipleKeys(value)).toBe(false);
  for (const value of ['Ctrl+K+V', 'K+V', 'Ctrl+K+V+X', 'Ctrl+k+v']) expect(hasMultipleKeys(value)).toBe(true);
});
