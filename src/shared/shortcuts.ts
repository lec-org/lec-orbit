import { z } from 'zod';

export const GlobalShortcutsSchema = z.object({ toggleMainWindow: z.string().default('') });
export const GlobalShortcutActionSchema = GlobalShortcutsSchema.keyof();
export type GlobalShortcutAction = z.infer<typeof GlobalShortcutActionSchema>;

const modifiers = ['Ctrl', 'Alt', 'Shift', 'Super'];
const functionKey = /^F(?:[1-9]|1\d|2[0-4])$/;
const namedKeys = new Set([
  'Space', 'Enter', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  'Up', 'Down', 'Left', 'Right', 'Plus', ',', '.', '/', ';', '[', ']', '\\', '-', '=', '`',
  'numdec', 'numadd', 'numsub', 'nummult', 'numdiv',
]);

/** 只校验新录制的组合；启动时由 Electron 直接解析之前保存的快捷键。 */
export function normalizeShortcut(value: unknown, platform: NodeJS.Platform): string {
  if (value === '') return '';
  if (typeof value !== 'string') throw new Error('快捷键格式无效');
  const parts = value.split('+');
  const key = parts.pop()!;
  if (!functionKey.test(key) && !/^([A-Z0-9]|num\d)$/.test(key) && !namedKeys.has(key)) {
    throw new Error('不支持该按键，请换一个组合');
  }
  const aliases = new Map([
    ['Control', 'Ctrl'], ['CommandOrControl', platform === 'darwin' ? 'Super' : 'Ctrl'],
    ['CmdOrCtrl', platform === 'darwin' ? 'Super' : 'Ctrl'], ['Meta', 'Super'],
  ]);
  if (platform === 'darwin') {
    aliases.set('Cmd', 'Super').set('Command', 'Super').set('Option', 'Alt');
  }
  const pressed = parts.map(part => aliases.get(part) ?? part);
  const ordered = modifiers.filter(name => pressed.includes(name));
  if (ordered.length !== pressed.length) throw new Error('快捷键修饰键无效或重复');
  if (!functionKey.test(key) && !ordered.some(name => name !== 'Shift')) {
    throw new Error(platform === 'darwin' ? '请搭配 ⌘、Control 或 Option 键' : '请搭配 Ctrl、Alt 或系统键');
  }
  if (key === 'K' && ordered.length === 1 && ordered[0] === (platform === 'darwin' ? 'Super' : 'Ctrl')) {
    throw new Error('该组合用于打开快捷命令，请换一个组合');
  }
  return [...ordered, key].join('+');
}

type ShortcutEvent = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'repeat'>
  & { isComposing?: boolean; nativeEvent?: { isComposing: boolean } };

const keyByCode = new Map([
  ['Minus', '-'], ['Equal', '='], ['Comma', ','], ['Period', '.'], ['Slash', '/'],
  ['Semicolon', ';'], ['BracketLeft', '['], ['BracketRight', ']'], ['Backslash', '\\'], ['Backquote', '`'],
  ['NumpadDecimal', 'numdec'], ['NumpadAdd', 'numadd'], ['NumpadSubtract', 'numsub'],
  ['NumpadMultiply', 'nummult'], ['NumpadDivide', 'numdiv'],
]);

export function shortcutFromEvent(event: ShortcutEvent, platform: NodeJS.Platform): string | null {
  if (event.repeat || event.isComposing || event.nativeEvent?.isComposing ||
      ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].includes(event.key)) return null;
  // 优先使用当前布局的字母；Shift+数字、Option+字母等已变为符号时才回到键位。
  let key = event.key;
  if (/^[a-zA-Z]$/.test(key)) key = key.toUpperCase();
  else if (/^(Key[A-Z]|Digit[0-9])$/.test(event.code)) key = event.code.slice(-1);
  else if (/^Numpad\d$/.test(event.code)) key = `num${event.code.slice(-1)}`;
  else if (key === ' ') key = 'Space';
  else if (key.startsWith('Arrow')) key = key.slice(5);
  else key = keyByCode.get(event.code) ?? key;
  const pressed = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Super'];
  return normalizeShortcut([...pressed.filter(Boolean), key].join('+'), platform);
}

export function formatShortcut(accelerator: string, platform: NodeJS.Platform): string {
  const mac = platform === 'darwin';
  return accelerator.split('+').map(key => {
    if (key === 'CommandOrControl' || key === 'CmdOrCtrl') return mac ? '⌘' : 'Ctrl';
    if (key === 'Super' && mac) return '⌘';
    if (key === 'Super' && platform === 'win32') return 'Win';
    if (key === 'Alt' && mac) return 'Option';
    return key;
  }).join('+');
}
