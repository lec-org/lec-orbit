import { expect, mock, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { GlobalShortcutBinding } from '../electron/globalShortcutBinding';

const display = { workArea: { x: 0, y: 0, width: 1440, height: 960 } };
class MainWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), { setIgnoreMenuShortcuts: mock((_ignore: boolean) => {}) });
  isFocused = () => true;
  isVisible = () => true;
  isDestroyed = () => false;
  hide = mock(() => {});
  loadFile = async () => {};
}

mock.module('electron', () => ({
  BrowserWindow: MainWindow,
  nativeTheme: new EventEmitter(),
  powerMonitor: new EventEmitter(),
  screen: { getAllDisplays: () => [display], getPrimaryDisplay: () => display },
  app: {}, net: {}, session: {}, shell: {}, safeStorage: {}, WebContentsView: class {},
}));
const { WindowManager } = await import('../electron/windows/windowManager');

test('录制期间保留原组合但不切窗，结束、失焦、重载或渲染进程退出后恢复菜单和热键', () => {
  const manager = new WindowManager(
    { get: () => ({}) } as never, {} as never, () => 'test', () => false,
    '', '', {} as never, { htmlPath: 'index.html' },
  );
  const win = manager.createMainWindow() as unknown as MainWindow;
  let trigger: () => void;
  const binding = new GlobalShortcutBinding({
    register: (_key, callback) => { trigger = callback; return true; },
    unregister: () => { throw new Error('录制时不应注销原热键'); },
  }, () => manager.toggleMainWindow());
  binding.restore('Ctrl+Tab');

  for (const end of [
    () => manager.setShortcutRecording(false),
    () => win.emit('blur'),
    () => win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }),
    () => win.webContents.emit('render-process-gone'),
  ]) {
    win.hide.mockClear();
    win.webContents.setIgnoreMenuShortcuts.mockClear();
    manager.setShortcutRecording(true);
    trigger!();
    expect(win.hide).not.toHaveBeenCalled();
    expect(win.webContents.setIgnoreMenuShortcuts.mock.calls).toEqual([[true]]);
    end();
    manager.setShortcutRecording(false);
    trigger!();
    expect(win.hide).toHaveBeenCalledTimes(1);
    expect(win.webContents.setIgnoreMenuShortcuts.mock.calls).toEqual([[true], [false]]);
  }
});
