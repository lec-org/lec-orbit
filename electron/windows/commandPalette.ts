import { app, WebContentsView, type BrowserWindow } from 'electron';
import { safeSendToWindow } from './safeSend';

const paletteSources = new WeakMap<BrowserWindow, WebContentsView>();

/** 全局组合和窗口内的快捷命令共用焦点移交，取消时可回到原来的编辑器。 */
export function focusForCommandPalette(main: BrowserWindow, source?: WebContentsView): void {
  const current = source ?? main.contentView.children.find((view): view is WebContentsView =>
    view instanceof WebContentsView && view.getVisible() && !view.webContents.isDestroyed() && view.webContents.isFocused());
  if (current) paletteSources.set(main, current);
  main.webContents.focus();
}

/** 监听后续创建的原生子视图，只有主窗内获得焦点的阅读区可以请求命令面板。
 * 返回的回调在所有遮挡来源释放后恢复原阅读区焦点。
 */
export function bindNativeCommandPalette(getMainWindow: () => BrowserWindow | null | undefined): () => void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.key.toLowerCase() !== 'k' || input.alt || input.shift ||
          input.isComposing || input.isAutoRepeat) return;
      const modifier = process.platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta;
      if (!modifier) return;
      const main = getMainWindow();
      if (!main?.isFocused() || main.webContents === contents) return;
      const source = main.contentView.children.find((view): view is WebContentsView =>
        view instanceof WebContentsView && view.getVisible() && view.webContents === contents);
      if (!source) return;
      event.preventDefault();
      focusForCommandPalette(main, source);
      safeSendToWindow(main, 'orbit:system:commandPalette');
    });
  });

  return () => {
    // 仅当原阅读视图仍挂在主窗且可见时归还焦点；切页、休眠或换窗后跳过。
    const main = getMainWindow();
    if (!main) return;
    const source = paletteSources.get(main);
    paletteSources.delete(main);
    if (source && main.isFocused() && main.contentView.children.includes(source) && source.getVisible() && !source.webContents.isDestroyed()) {
      source.webContents.focus();
    }
  };
}
