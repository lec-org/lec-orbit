import { shortcutModifiers, type ShortcutModifier, type splitShortcut } from '../src/shared/shortcuts';

export type KeyChord = ReturnType<typeof splitShortcut>;
export interface ShortcutProbe {
  /** 默认检查全部按键；指定普通键时，只检查它与全部修饰键。 */
  matches(key?: string): boolean;
  close?(): void;
}

export class ShortcutUnavailableError extends Error {}

// 多键只判断配置中的键是否同时按住，不注册子组合、不安装全局输入钩子。
function matchKeys({ modifiers, keys, positions }: KeyChord, codes: Record<ShortcutModifier, number[]>,
  codeForKey: (key: string) => number, down: (code: number) => boolean) {
  const required = (positions ?? keys).map(codeForKey);
  return (key?: string) => shortcutModifiers.every(name => codes[name].some(down) === modifiers.includes(name)) &&
    (key === undefined ? required.every(down) : keys.includes(key) && down(required[keys.indexOf(key)]));
}

// Apple 的 kVK_ANSI_* 是键位码，不是字符的 ASCII 码。
const macKeyCodes: Record<string, number> = {
  A: 0, S: 1, D: 2, F: 3, H: 4, G: 5, Z: 6, X: 7, C: 8, V: 9, B: 11,
  Q: 12, W: 13, E: 14, R: 15, Y: 16, T: 17, 1: 18, 2: 19, 3: 20, 4: 21,
  6: 22, 5: 23, 9: 25, 7: 26, 8: 28, 0: 29, O: 31, U: 32, I: 34, P: 35,
  L: 37, J: 38, K: 40, N: 45, M: 46,
};

export function openShortcutProbe(chord: KeyChord): ShortcutProbe {
  // 按需加载。未设置、普通快捷键以及不支持的平台均不启动检测。
  if (process.platform === 'win32') {
    const user = (require('koffi') as typeof import('koffi')).load('user32.dll');
    const state = user.func('short __stdcall GetAsyncKeyState(int key)');
    return { matches: matchKeys(chord, { Ctrl: [0x11], Alt: [0x12], Shift: [0x10], Super: [0x5b, 0x5c] },
      key => key.charCodeAt(0), code => state(code) < 0) };
  }
  if (process.platform === 'darwin') {
    const cg = (require('koffi') as typeof import('koffi')).load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
    if (!cg.func('bool CGPreflightListenEventAccess()')()) {
      throw new ShortcutUnavailableError('请在「系统设置 → 隐私与安全性 → 输入监控」中允许 Orbit，重启后再设置多键组合。');
    }
    const state = cg.func('bool CGEventSourceKeyState(int32_t source, uint16_t key)');
    return { matches: matchKeys(chord, { Ctrl: [59, 62], Alt: [58, 61], Shift: [56, 60], Super: [55, 54] },
      key => macKeyCodes[key], code => state(0, code)) };
  }
  if (process.platform !== 'linux' || !process.env.DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland' || process.env.WAYLAND_DISPLAY) {
    throw new ShortcutUnavailableError('当前桌面不支持全局多键组合，请改用修饰键搭配一个普通键。');
  }
  return openX11Probe(chord);
}

function openX11Probe(chord: KeyChord): ShortcutProbe {
  const x11 = (require('koffi') as typeof import('koffi')).load('libX11.so.6');
  const open = x11.func('void *XOpenDisplay(const char *name)');
  const close = x11.func('int XCloseDisplay(void *display)');
  const keycode = x11.func('uint8_t XKeysymToKeycode(void *display, unsigned long symbol)');
  const query = x11.func('int XQueryKeymap(void *display, void *keys)');
  const display = open(null);
  if (!display) throw new ShortcutUnavailableError('无法连接当前桌面，请改用单个普通键的组合。');
  try {
    const pair = (left: number) => [keycode(display, left), keycode(display, left + 1)].filter(Boolean);
    const codes = { Ctrl: pair(0xffe3), Alt: pair(0xffe9), Shift: pair(0xffe1), Super: pair(0xffeb) };
    const bits = Buffer.alloc(32);
    const matches = matchKeys(chord, codes, key => {
      const code = keycode(display, key.charCodeAt(0));
      if (!code) throw new ShortcutUnavailableError('当前键盘布局不支持该组合，请换一个组合。');
      return code;
    }, code => Boolean(bits[code >> 3] & (1 << (code & 7))));
    return {
      matches(key) {
        // X11 返回瞬时位图；只检查指定位置，判断后立即清空。
        try { return Boolean(query(display, bits)) && matches(key); }
        finally { bits.fill(0); }
      },
      close: () => close(display),
    };
  } catch (error) {
    close(display);
    throw error;
  }
}
