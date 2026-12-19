import { expect, mock, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { GlobalShortcutBinding } from '../electron/globalShortcutBinding';

const display = { workArea: { x: 0, y: 0, width: 1440, height: 960 } };
const app = new EventEmitter();
class Reader {
  getVisible = () => true;
  webContents = Object.assign(new EventEmitter(), { focus: mock(() => {}), isFocused: () => true, isDestroyed: () => false });
}
class MainWindow extends EventEmitter {
  contentView = { children: [new Reader()] };
  webContents = Object.assign(new EventEmitter(), { setIgnoreMenuShortcuts: mock((_ignore: boolean) => {}),
    focus: mock(() => {}), send: mock((_channel: string) => {}), isFocused: () => true, isDestroyed: () => false });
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
  app, net: {}, session: {}, shell: {}, safeStorage: {}, WebContentsView: Reader,
}));
const { WindowManager } = await import('../electron/windows/windowManager');
const { bindNativeCommandPalette } = await import('../electron/windows/commandPalette');

test('完整多键不打开命令面板；单独 K 松开才执行，粘贴、录制和文档内部弹窗互不干扰', () => {
  const win = new MainWindow();
  const main = win.webContents;
  const doc = win.contentView.children[0].webContents;
  const mac = process.platform === 'darwin';
  let down = false, prefix = false, dialog = false, recording = false;
  const binding = new GlobalShortcutBinding({ register: () => false, unregister() {} }, () => {},
    () => ({ matches: key => key === 'K' ? prefix : down }));
  binding.replace(mac ? 'Super+K+V' : 'Ctrl+K+V');
  const restore = bindNativeCommandPalette(() => win as never, () => recording ? undefined : binding.activeChord, () => dialog);
  const key = (receiver: EventEmitter, key: string, type = 'keyDown', repeat = false) => {
    const event = { preventDefault: mock(() => {}) };
    receiver.emit('before-input-event', event, { type, key, control: !mac, meta: mac, isAutoRepeat: repeat });
    return event.preventDefault.mock.calls.length > 0;
  };
  for (const receiver of [main, doc]) {
    app.emit('web-contents-created', {}, receiver);
    main.send.mockClear();
    expect(key(receiver, 'v')).toBe(false);
    prefix = true;
    expect(key(receiver, 'k')).toBe(true);
    expect(key(receiver, 'k', 'keyDown', true)).toBe(true);
    expect(main.send).not.toHaveBeenCalled();
    down = true;
    expect(key(receiver, 'v')).toBe(true);
    down = false;
    prefix = false;
    expect(key(receiver, 'v', 'keyDown', true)).toBe(true);
    key(receiver, 'k', 'keyUp');
    expect(main.send).not.toHaveBeenCalled();
    key(receiver, 'k');
    receiver.emit('blur');
    key(receiver, 'k', 'keyUp');
    expect(main.send).not.toHaveBeenCalled();
    prefix = true;
    key(receiver, 'k');
    // X11 上 preventDefault 后可能不再投递 keyUp，按键状态也应能完成派发。
    binding.activeChord!.check();
    expect(main.send).not.toHaveBeenCalled();
    prefix = false;
    binding.activeChord!.check();
    key(receiver, 'k', 'keyUp');
    expect(main.send.mock.calls).toEqual([['orbit:system:commandPalette']]);
    restore();
  }
  expect(doc.focus).toHaveBeenCalledTimes(1);
  main.send.mockClear();
  main.focus.mockClear();
  dialog = true;
  key(doc, 'k');
  key(doc, 'k', 'keyUp');
  expect(main.focus).not.toHaveBeenCalled();
  expect(main.send).not.toHaveBeenCalled();
  dialog = false;
  recording = true;
  expect(key(main, 'k')).toBe(false);
  expect(key(main, 'v')).toBe(false);
  binding.replace('');
});

test('录制期间释放旧组合且不切窗，结束、失焦、重载或渲染进程退出后恢复菜单和热键', () => {
  const manager = new WindowManager(
    { get: () => ({}) } as never, {} as never, () => 'test', () => false,
    '', '', {} as never, { htmlPath: 'index.html' },
  );
  const win = manager.createMainWindow() as unknown as MainWindow;
  let trigger: () => void;
  const binding = new GlobalShortcutBinding({
    register: (_key, callback) => { trigger = callback; return true; },
    unregister: () => {},
  }, () => manager.toggleMainWindow());
  manager.onShortcutRecordingChanged = value => binding.setRecording(value);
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
    expect(binding.active).toBe(false);
    trigger!();
    expect(win.hide).not.toHaveBeenCalled();
    expect(win.webContents.setIgnoreMenuShortcuts.mock.calls).toEqual([[true]]);
    end();
    expect(binding.active).toBe(true);
    manager.setShortcutRecording(false);
    trigger!();
    expect(win.hide).toHaveBeenCalledTimes(1);
    expect(win.webContents.setIgnoreMenuShortcuts.mock.calls).toEqual([[true], [false]]);
  }
});
