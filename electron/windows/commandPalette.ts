import { app, WebContentsView, type BrowserWindow } from 'electron';
import { safeSendToWindow } from './safeSend';

/** 监听后续创建的原生子视图，只有主窗内获得焦点的阅读区可以请求命令面板。
 * 返回的回调在所有遮挡来源释放后恢复原阅读区焦点。
 */
export function bindNativeCommandPalette(getMainWindow: () => BrowserWindow | null | undefined): () => void {
  let paletteSourceView: WebContentsView | undefined;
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
      paletteSourceView = source;
      main.webContents.focus();
      safeSendToWindow(main, 'orbit:system:commandPalette');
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
