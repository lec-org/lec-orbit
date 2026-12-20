import { expect, mock, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { OrbitBridge } from '../src/shared/ipc';

const display = { workArea: { x: 0, y: 0, width: 1440, height: 960 } };
let menu: Electron.MenuItemConstructorOptions[];
let bridge: OrbitBridge;
const ipcRenderer = Object.assign(new EventEmitter(), { send: mock((_channel: string, _ready: boolean) => {}) });
class MainWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), {
    mainFrame: {}, isDestroyed: () => false,
    send: (channel: string, section: string) => ipcRenderer.emit(channel, {}, section),
  });
  isDestroyed = () => false;
  isMinimized = () => false;
  show() {}
  focus() {}
  async loadFile() {}
}
mock.module('electron', () => ({
  BrowserWindow: MainWindow, nativeTheme: new EventEmitter(), powerMonitor: new EventEmitter(),
  screen: { getAllDisplays: () => [display], getPrimaryDisplay: () => display },
  app: { focus() {}, getVersion: () => 'test' }, net: {}, session: {}, shell: {}, safeStorage: {}, WebContentsView: class {},
  Tray: class extends EventEmitter { setToolTip() {} setContextMenu() {} },
  Menu: { buildFromTemplate: (items: typeof menu) => { menu = items; } },
  nativeImage: { createFromBuffer: () => ({ setTemplateImage() {} }) },
  ipcRenderer, contextBridge: { exposeInMainWorld: (_name: string, value: OrbitBridge) => { bridge = value; } },
}));
const { WindowManager } = await import('../electron/windows/windowManager');
const { TrayManager } = await import('../electron/tray/trayManager');
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() });
try {
  await import('../electron/preload');
} finally {
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
  else Reflect.deleteProperty(globalThis, 'window');
}

function setup() {
  const manager = new WindowManager({ get: () => ({}) } as never, {} as never, () => 'test', () => false,
    '', '', { toCanonicalUrl: (url: string) => url, getMode: () => 'remote' } as never, { htmlPath: 'index.html' });
  new TrayManager({ onShowMain() {}, onQuickPunch() {}, onQuit() {},
    onManageOverlay: section => manager.openOverlaySettings(section),
  }).init();
  const click = (label: string) => menu.find(item => item.label === label)!.click!({} as never, undefined, {} as never);
  const subscribe = (received: string[]) => {
    const sender = manager.getMainWindow()!.webContents;
    ipcRenderer.send.mockImplementation((channel, ready) => {
      if (channel === 'orbit:hub:manageOverlayReady' && manager.acceptsMainFrame({ sender, senderFrame: sender.mainFrame } as Electron.IpcMainEvent)) {
        manager.setManageOverlayReady(ready);
      }
    });
    return bridge.hub.onManageOverlay!(section => received.push(section));
  };
  return { manager, click, subscribe };
}

for (const [label, section] of [['管理官方桌宠…', 'pet'], ['管理官方悬浮球…', 'reminders']]) {
  test(`${label} 主窗关闭后首次点击等订阅，只投递一次`, () => {
    const { manager, click, subscribe } = setup();
    const received: string[] = [];
    manager.createMainWindow().emit('closed');
    click(label);
    const win = manager.getMainWindow()!;
    win.emit('ready-to-show');
    win.webContents.emit('did-finish-load');
    const off = subscribe(received);
    manager.setManageOverlayReady(true);
    expect(received).toEqual([section]);
    click(label);
    expect(received).toEqual([section, section]);
    off();
    win.emit('closed');
  });
}

test('冷启动只保留最后一次选择，重载等待重新订阅，关闭丢弃待处理导航', () => {
  const { manager, click, subscribe } = setup();
  const received: string[] = [];
  click('管理官方桌宠…');
  click('管理官方悬浮球…');
  const off = subscribe(received);
  const win = manager.getMainWindow()!;
  win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  click('管理官方桌宠…');
  expect(received).toEqual(['reminders']);
  off();
  subscribe(received)();
  expect(received).toEqual(['reminders', 'pet']);
  click('管理官方悬浮球…');
  win.emit('closed');
  manager.createMainWindow();
  expect(manager.acceptsMainFrame({ sender: win.webContents, senderFrame: win.webContents.mainFrame } as Electron.IpcMainEvent)).toBe(false);
  subscribe(received)();
  expect(received).toEqual(['reminders', 'pet']);
});
