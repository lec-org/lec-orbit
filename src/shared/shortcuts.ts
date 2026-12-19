import { z } from 'zod';

const primaryShortcuts = z.object({
  toggleMainWindow: z.string().default(''),
  openCommandPalette: z.string().optional(),
  openToday: z.string().optional(),
  openSchedule: z.string().optional(),
  openDoc: z.string().optional(),
  openInbox: z.string().optional(),
  openSettings: z.string().optional(),
});
export const GlobalShortcutActionSchema = primaryShortcuts.keyof();
export type GlobalShortcutAction = z.infer<typeof GlobalShortcutActionSchema>;
export const GlobalShortcutSlotSchema = z.enum(['primary', 'alternate']);
export type GlobalShortcutSlot = z.infer<typeof GlobalShortcutSlotSchema>;
// 保留原有动作键，第二组组合按需写入；升级时不会替用户注册任何新键。
export const GlobalShortcutsSchema = primaryShortcuts.extend({ alternate: primaryShortcuts.partial().optional() });
export type GlobalShortcuts = z.infer<typeof GlobalShortcutsSchema>;

export const globalShortcutLabels: Record<GlobalShortcutAction, string> = {
  toggleMainWindow: '呼出/隐藏主界面',
  openCommandPalette: '打开快捷命令',
  openToday: '打开今日专注',
  openSchedule: '打开日程课表',
  openDoc: '打开团队文档',
  openInbox: '打开通知中心',
  openSettings: '打开设置',
};

export function withGlobalShortcut(configured: GlobalShortcuts, action: GlobalShortcutAction,
  slot: GlobalShortcutSlot, accelerator: string): GlobalShortcuts {
  return slot === 'primary'
    ? { ...configured, [action]: accelerator }
    : { ...configured, alternate: { ...configured.alternate, [action]: accelerator } };
}

export function findShortcutConflict(configured: GlobalShortcuts, action: GlobalShortcutAction,
  slot: GlobalShortcutSlot, accelerator: string, platform: NodeJS.Platform): string | undefined {
  if (!accelerator) return;
  const target = normalizeShortcut(accelerator, platform);
  for (const other of GlobalShortcutActionSchema.options) {
    for (const position of GlobalShortcutSlotSchema.options) {
      if (other === action && position === slot) continue;
      const saved = position === 'primary' ? configured[other] : configured.alternate?.[other];
      if (!saved) continue;
      try {
        if (normalizeShortcut(saved, platform) === target) {
          return `该组合已用于「${globalShortcutLabels[other]}」，请换一个组合`;
        }
      } catch {
        // 旧配置可能是录制器不再接受的组合，仍由系统判断是否占用。
      }
    }
  }
}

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
