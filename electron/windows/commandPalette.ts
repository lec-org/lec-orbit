import { app, WebContentsView, type BrowserWindow } from 'electron';
import type { ActiveChord } from '../globalShortcutBinding';
import { safeSendToWindow } from './safeSend';

/** 阅读区转发快捷命令；主页面仅在快捷命令与多键组合重叠时接管。 */
export function bindNativeCommandPalette(getMainWindow: () => BrowserWindow | null | undefined,
  getChord: () => ActiveChord | undefined, hasDocDialog: () => boolean): () => void {
  let paletteSourceView: WebContentsView | undefined;
  app.on('web-contents-created', (_event, contents) => {
    let pending: ActiveChord | undefined;
    const consumed = new Set<string>();
    contents.on('blur', () => { pending = undefined; });
    contents.on('before-input-event', (event, input) => {
      const key = input.key.toUpperCase();
      const chord = getChord();
      if (pending !== chord || input.isComposing) pending = undefined;
      if (!input.isAutoRepeat) consumed.delete(key);
      if (input.isComposing || (!pending && key !== 'K' && !chord?.keys.includes(key))) return;
      if (input.type !== 'keyDown') {
        pending?.check();
        return;
      }
      const main = getMainWindow();
      if (!main?.isFocused()) { pending = undefined; return; }
      const primary = main.webContents === contents;
      const source = primary ? undefined : main.contentView.children.find((view): view is WebContentsView =>
        view instanceof WebContentsView && view.getVisible() && view.webContents === contents);
      if (!primary && !source) { pending = undefined; return; }
      const continuation = pending && key !== 'K';
      if (continuation) pending = undefined;
      // 唤回后仍可能收到按键自动重复；不要在当前输入框中重复粘贴或刷新文档。
      if (chord?.keys.includes(key) && (consumed.has(key) || chord.check() || continuation)) {
        pending = undefined;
        consumed.add(key);
        event.preventDefault();
        return;
      }
      const mac = process.platform === 'darwin';
      const modifier = mac ? input.meta && !input.control : input.control && !input.meta;
      if (key !== 'K' || !modifier || input.alt || input.shift || hasDocDialog()) return;
      const open = () => {
        if (source) {
          paletteSourceView = source;
          main.webContents.focus();
        }
        safeSendToWindow(main, 'orbit:system:commandPalette');
      };
      if (chord?.keys.includes('K') && chord.modifiers.length === 1 && chord.modifiers[0] === (mac ? 'Super' : 'Ctrl')) {
        event.preventDefault();
        if (input.isAutoRepeat) return;
        pending = chord;
        chord.deferPrefix('K', () => {
          if (pending !== chord) return;
          pending = undefined;
          if (getChord() === chord && !hasDocDialog() && getMainWindow() === main && main.isFocused() &&
              !contents.isDestroyed() && contents.isFocused() && (!source || source.getVisible())) open();
        });
        return;
      }
      if (primary || input.isAutoRepeat) return;
      event.preventDefault();
      open();
    });
  });

  return () => {
    // 仅当原阅读视图仍挂在主窗且可见时归还焦点；切页、休眠或换窗后跳过。
    if (paletteSourceView) {
      const source = paletteSourceView;
      paletteSourceView = undefined;
      const main = getMainWindow();
      if (main?.isFocused() && main.contentView.children.includes(source) && source.getVisible() && !source.webContents.isDestroyed()) {
        source.webContents.focus();
      }
    }
  };
}
