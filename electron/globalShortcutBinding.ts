import type { globalShortcut } from 'electron';
import { formatShortcut } from '../src/shared/shortcuts';

export class ShortcutRegistrationError extends Error {}

export class GlobalShortcutBinding {
  private accelerator = '';

  constructor(
    private readonly shortcuts: Pick<typeof globalShortcut, 'register' | 'unregister'>,
    private readonly onTrigger: () => void,
  ) {}

  get active(): boolean {
    return this.accelerator !== '';
  }

  restore(saved: string): void {
    if (!saved) return;
    try {
      // 旧版允许直接配置 Electron 组合（例如 Ctrl+Tab），不能套用新录制器的选键限制。
      this.replace(saved);
    } catch (error) {
      // 启动冲突不清空配置，设置页会提示未生效。
      console.warn(`无法恢复全局快捷键 ${saved}`, error);
    }
  }

  replace(accelerator: string, persist?: () => void): void {
    if (accelerator === this.accelerator) {
      // 启动时注册失败后，仍需允许清空配置中未生效的快捷键。
      persist?.();
      return;
    }

    if (accelerator) {
      const message = `无法设置 ${formatShortcut(accelerator, process.platform)}，该组合已被占用或系统不支持。`;
      let registered: boolean;
      try {
        registered = this.shortcuts.register(accelerator, this.onTrigger);
      } catch (cause) {
        throw new ShortcutRegistrationError(message, { cause });
      }
      if (!registered) throw new ShortcutRegistrationError(message);
    }

    try {
      persist?.();
    } catch (error) {
      if (accelerator) this.shortcuts.unregister(accelerator);
      throw error;
    }

    if (this.accelerator) this.shortcuts.unregister(this.accelerator);
    this.accelerator = accelerator;
  }
}
