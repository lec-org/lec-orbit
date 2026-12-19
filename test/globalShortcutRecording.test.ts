import { expect, mock, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { GlobalShortcutBinding } from '../electron/globalShortcutBinding';

const display = { workArea: { x: 0, y: 0, width: 1440, height: 960 } };
class Reader {
  getVisible = () => true;
  webContents = { isDestroyed: () => false, isFocused: () => true, focus: mock(() => {}) };
}
class MainWindow extends EventEmitter {
  contentView = { children: [] as Reader[] };
  webContents = Object.assign(new EventEmitter(), {
    setIgnoreMenuShortcuts: mock((_ignore: boolean) => {}), isDestroyed: () => false,
    send: mock((_channel: string, _action: string) => {}), focus: mock(() => {}),
  });
  isFocused = () => true;
  isVisible = () => true;
  isDestroyed = () => false;
  isMinimized = () => false;
  show = mock(() => {});
  focus = mock(() => {});
  hide = mock(() => {});
  loadFile = async () => {};
}

mock.module('electron', () => ({
  BrowserWindow: MainWindow,
  nativeTheme: new EventEmitter(),
  powerMonitor: new EventEmitter(),
  screen: { getAllDisplays: () => [display], getPrimaryDisplay: () => display },
  app: Object.assign(new EventEmitter(), { focus() {} }), net: {}, session: {}, shell: {}, safeStorage: {}, WebContentsView: Reader,
}));
const { WindowManager } = await import('../electron/windows/windowManager');
const { bindNativeCommandPalette } = await import('../electron/windows/commandPalette');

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
  }, () => manager.triggerGlobalShortcut('toggleMainWindow'));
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
    manager.triggerGlobalShortcut('openSchedule');
    expect(win.hide).not.toHaveBeenCalled();
    expect(win.show).not.toHaveBeenCalled();
    expect(win.webContents.setIgnoreMenuShortcuts.mock.calls).toEqual([[true]]);
    end();
    manager.setShortcutRecording(false);
    trigger!();
    expect(win.hide).toHaveBeenCalledTimes(1);
    expect(win.webContents.setIgnoreMenuShortcuts.mock.calls).toEqual([[true], [false]]);
  }
});

test('冷启动只派发最后一次导航，重载后等待新订阅，快捷命令把焦点交给主渲染层', () => {
  const manager = new WindowManager(
    { get: () => ({}) } as never, {} as never, () => 'test', () => false,
    '', '', {} as never, { htmlPath: 'index.html' },
  );
  manager.triggerGlobalShortcut('openToday');
  const win = manager.getMainWindow() as unknown as MainWindow;
  const wc = win.webContents;
  const delivered = () => wc.send.mock.calls.filter(([channel]) => channel === 'orbit:system:globalShortcut').map(([, action]) => action);
  manager.triggerGlobalShortcut('openSchedule');
  expect(delivered()).toEqual([]);
  manager.setGlobalShortcutReady(true);
  manager.setGlobalShortcutReady(true);
  expect(delivered()).toEqual(['openSchedule']);
  expect(win.focus).toHaveBeenCalled();
  expect(win.hide).not.toHaveBeenCalled();
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  const reader = new Reader();
  win.contentView.children.push(reader);
  const restore = bindNativeCommandPalette(() => manager.getMainWindow());
  manager.triggerGlobalShortcut('openCommandPalette');
  expect(delivered()).toEqual(['openSchedule']);
  manager.setGlobalShortcutReady(true);
  expect(wc.focus).toHaveBeenCalled();
  expect(delivered()).toEqual(['openSchedule', 'openCommandPalette']);
  restore();
  restore();
  expect(reader.webContents.focus).toHaveBeenCalledTimes(1);
  manager.triggerGlobalShortcut('openCommandPalette');
  win.contentView.children.pop();
  restore();
  expect(reader.webContents.focus).toHaveBeenCalledTimes(1);
  manager.setGlobalShortcutReady(false);
  manager.triggerGlobalShortcut('openInbox');
  manager.triggerGlobalShortcut('toggleMainWindow');
  manager.setGlobalShortcutReady(true);
  expect(win.hide).toHaveBeenCalled();
  manager.setGlobalShortcutReady(false);
  manager.triggerGlobalShortcut('openToday');
  manager.setShortcutRecording(true);
  manager.setGlobalShortcutReady(true);
  manager.setShortcutRecording(false);
  expect(delivered()).toEqual(['openSchedule', 'openCommandPalette', 'openCommandPalette']);
});
