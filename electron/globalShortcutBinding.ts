import type { globalShortcut } from 'electron';
import { formatShortcut, hasMultipleKeys, normalizeShortcut, splitShortcut } from '../src/shared/shortcuts';
import { openShortcutProbe, ShortcutUnavailableError, type KeyChord } from './shortcutKeyState';

export interface ActiveChord extends KeyChord {
  check(): boolean;
  deferPrefix(key: string, run: () => void): void;
}

export class GlobalShortcutBinding {
  private accelerator = '';
  private release?: () => void;
  private chord?: ActiveChord;

  constructor(
    private readonly shortcuts: Pick<typeof globalShortcut, 'register' | 'unregister'>,
    private readonly onTrigger: () => void,
    private readonly openProbe = openShortcutProbe,
  ) {}

  get active(): boolean {
    return !!this.release;
  }

  get activeChord() { return this.chord; }

  setRecording(recording: boolean) {
    // 系统可能截走已注册普通键及其余按键，导致重录时只收到残缺组合。
    if (recording && !this.chord) {
      this.release?.();
      this.release = undefined;
    } else if (!recording && !this.active) {
      this.restore(this.accelerator);
    }
  }

  restore(saved: string): void {
    if (!saved) return;
    try {
      // 仍允许旧版手填的单键组合（例如 Ctrl+Tab）。多个普通键必须走独立检测。
      this.replace(saved);
    } catch (error) {
      // 启动冲突不清空配置，设置页会提示未生效。
      console.warn(`无法恢复全局快捷键 ${saved}`, error);
    }
  }

  replace(accelerator: string, persist?: () => void): void {
    if (accelerator === this.accelerator && (!accelerator || this.active)) {
      // 启动时注册失败后，仍需允许清空配置中未生效的快捷键。
      persist?.();
      return;
    }

    const watcher = hasMultipleKeys(accelerator)
      ? this.watch(splitShortcut(normalizeShortcut(accelerator, process.platform))) : undefined;
    const release = watcher?.release ?? (accelerator ? this.register(accelerator) : undefined);

    try {
      persist?.();
    } catch (error) {
      release?.();
      throw error;
    }

    this.release?.();
    this.release = release;
    this.chord = watcher?.chord;
    this.accelerator = accelerator;
  }

  private register(accelerator: string) {
    const message = `无法设置 ${formatShortcut(accelerator, process.platform)}，该组合已被占用或系统不支持。`;
    try {
      if (this.shortcuts.register(accelerator, this.onTrigger)) return () => this.shortcuts.unregister(accelerator);
    } catch (cause) {
      throw new ShortcutUnavailableError(message, { cause });
    }
    throw new ShortcutUnavailableError(message);
  }

  private watch(chord: KeyChord) {
    let probe: ReturnType<typeof openShortcutProbe> | undefined;
    try {
      const source = probe = this.openProbe(chord);
      // 启动或换绑时已经按住的组合，须先松开再触发。
      let held = source.matches();
      let prefix: { key: string; run: () => void } | undefined;
      const check = () => {
        const down = source.matches();
        const trigger = !held && down;
        held = down;
        // 阻止默认操作后有的平台不再投递 keyUp，沿用本轮检测判断前缀何时松开。
        if (down) prefix = undefined;
        else if (prefix && !source.matches(prefix.key)) {
          const { run } = prefix;
          prefix = undefined;
          run();
        }
        if (trigger) this.onTrigger();
        return down;
      };
      const timer = setInterval(check, 16);
      timer.unref();
      const deferPrefix = (key: string, run: () => void) => { prefix = { key, run }; };
      return { chord: { ...chord, check, deferPrefix }, release: () => { clearInterval(timer); source.close?.(); } };
    } catch (cause) {
      probe?.close?.();
      if (cause instanceof ShortcutUnavailableError) throw cause;
      throw new ShortcutUnavailableError('无法启用全局多键组合，请改用修饰键搭配一个普通键。', { cause });
    }
  }
}
