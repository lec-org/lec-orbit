// AUTO-GENERATED from b221f42:src/shared/shortcuts.ts by scripts/materialize-legacy.mjs
// 固定旧实现依赖（legacy oracle）；拆分验收通过后请删除本文件。
import { z } from 'zod';

export const GlobalShortcutsSchema = z.object({ toggleMainWindow: z.string().default('') });
export const GlobalShortcutActionSchema = GlobalShortcutsSchema.keyof();
export type GlobalShortcutAction = z.infer<typeof GlobalShortcutActionSchema>;

export const shortcutModifiers = ['Ctrl', 'Alt', 'Shift', 'Super'] as const;
export type ShortcutModifier = typeof shortcutModifiers[number];
const letterOrDigit = /^[A-Z0-9]$/;
const functionKey = /^F(?:[1-9]|1\d|2[0-4])$/;
const namedKeys = new Set([
  'Space', 'Enter', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  'Up', 'Down', 'Left', 'Right', 'Plus', ',', '.', '/', ';', '[', ']', '\\', '-', '=', '`',
  'numdec', 'numadd', 'numsub', 'nummult', 'numdiv',
]);

/** 多个普通键不能直接传给 Electron，否则前面的普通键会被忽略。兼容手填的旧版修饰键别名。 */
export function hasMultipleKeys(value: string): boolean {
  return value.split('+').filter(part => !/^(ctrl|control|cmd|command|cmdorctrl|commandorcontrol|shift|alt|option|altgr|super|meta)$/i.test(part)).length > 1;
}

// macOS 的原生检测使用美式键位码。仅有差异时附上键位，如德语布局的 Z@Y；显示仍用 Z。
export function withShortcutPositions(value: string, codes: Iterable<string>, platform: NodeJS.Platform): string {
  if (platform !== 'darwin' || !hasMultipleKeys(value)) return value;
  const { modifiers, keys } = splitShortcut(value);
  const positions = Array.from(codes);
  return [...modifiers, ...keys.map((key, index) => {
    const position = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(positions[index]);
    const code = position?.[1] ?? position?.[2];
    return code && key !== code ? `${key}@${code}` : key;
  })].join('+');
}

export function splitShortcut(value: string): { modifiers: ShortcutModifier[]; keys: string[]; positions?: string[] } {
  const parts = value.split('+');
  const modifiers = shortcutModifiers.filter(name => parts.includes(name));
  const keys = parts.slice(modifiers.length);
  if (!value.includes('@')) return { modifiers, keys };
  return { modifiers, keys: keys.map(k => k[0]), positions: keys.map(k => k.at(-1)!) };
}

function normalize(value: unknown, platform: NodeJS.Platform, preview: boolean): string {
  if (value === '') return '';
  if (typeof value !== 'string' || value.length > 80) throw new Error('快捷键格式无效');
  const aliases = new Map([
    ['Control', 'Ctrl'], ['CommandOrControl', platform === 'darwin' ? 'Super' : 'Ctrl'],
    ['CmdOrCtrl', platform === 'darwin' ? 'Super' : 'Ctrl'], ['Meta', 'Super'],
  ]);
  if (platform === 'darwin') {
    aliases.set('Cmd', 'Super').set('Command', 'Super').set('Option', 'Alt');
  }
  const parts = value.split('+').map(part => aliases.get(part) ?? part);
  const firstKey = parts.findIndex(part => !shortcutModifiers.some(name => name === part));
  const pressed = parts.slice(0, firstKey);
  const ordered = shortcutModifiers.filter(name => pressed.includes(name));
  if (firstKey < 0 || ordered.length !== pressed.length) throw new Error('快捷键修饰键无效或重复');
  const keys = parts.slice(firstKey);
  const key = keys[0];
  if (keys.length > 1) {
    const valid = platform === 'darwin' ? /^[A-Z0-9](?:@[A-Z0-9])?$/ : letterOrDigit;
    if (keys.length > 3 || keys.some(part => !valid.test(part)) ||
        new Set(keys.map(part => part[0])).size !== keys.length || new Set(keys.map(part => part.at(-1))).size !== keys.length) {
      throw new Error('多键组合请使用 2 到 3 个不同的字母或数字');
    }
  } else if (!functionKey.test(key) && !letterOrDigit.test(key) && !/^num\d$/.test(key) && !namedKeys.has(key)) {
    throw new Error('不支持该按键，请换一个组合');
  }
  if (!functionKey.test(key) && !ordered.some(name => name !== 'Shift')) {
    throw new Error(platform === 'darwin' ? '请搭配 ⌘、Control 或 Option 键' : '请搭配 Ctrl、Alt 或系统键');
  }
  if (!preview && keys.length === 1 && key === 'K' && ordered.length === 1 && ordered[0] === (platform === 'darwin' ? 'Super' : 'Ctrl')) {
    throw new Error('该组合用于打开快捷命令，请换一个组合');
  }
  return [...ordered, ...keys].join('+');
}

export function normalizeShortcut(value: unknown, platform: NodeJS.Platform): string {
  return normalize(value, platform, false);
}

type ShortcutEvent = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'repeat'>
  & { isComposing?: boolean; nativeEvent?: { isComposing: boolean } };

const keyByCode = new Map([
  ['Minus', '-'], ['Equal', '='], ['Comma', ','], ['Period', '.'], ['Slash', '/'],
  ['Semicolon', ';'], ['BracketLeft', '['], ['BracketRight', ']'], ['Backslash', '\\'], ['Backquote', '`'],
  ['NumpadDecimal', 'numdec'], ['NumpadAdd', 'numadd'], ['NumpadSubtract', 'numsub'],
  ['NumpadMultiply', 'nummult'], ['NumpadDivide', 'numdiv'],
]);

export function shortcutFromEvent(event: ShortcutEvent, platform: NodeJS.Platform, previous?: string): string | null {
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
  const pressed = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Super'].filter(Boolean);
  if (previous) {
    const { modifiers, keys } = splitShortcut(previous);
    if (modifiers.join('+') !== pressed.join('+')) throw new Error('请先按住修饰键，再按其他键');
    return normalize([...modifiers, ...keys, key].join('+'), platform, true);
  }
  // 录制预览时先保留 Ctrl+K，松键确定后才判断它是不是单独的快捷命令键。
  return normalize([...pressed, key].join('+'), platform, previous !== undefined);
}

export function formatShortcut(accelerator: string, platform: NodeJS.Platform): string {
  const mac = platform === 'darwin';
  return accelerator.split('+').map(key => {
    if (mac && /^[A-Z0-9]@[A-Z0-9]$/.test(key)) return key[0];
    if (key === 'CommandOrControl' || key === 'CmdOrCtrl') return mac ? '⌘' : 'Ctrl';
    if (key === 'Super' && mac) return '⌘';
    if (key === 'Super' && platform === 'win32') return 'Win';
    if (key === 'Alt' && mac) return 'Option';
    return key;
  }).join('+');
}
