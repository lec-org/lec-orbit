import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { CapsuleHealth } from '../electron/capsules/capsuleHealth';
import type { CapsuleMount } from '../electron/capsules/capsuleManager';
import { getOrbitEndpoints } from '../src/shared/env';

const local = 'http://127.0.0.1:39123';
const doc = getOrbitEndpoints().docWebUrl;
const bounds = { x: 1, y: 2, width: 800, height: 500 };
const views: View[] = [];
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const ipc = Object.assign(new EventEmitter(), { send: mock(() => {}) });
const expose = mock((_key: string, _bridge: unknown) => {});

class Contents extends EventEmitter {
  mainFrame = { url: '' };
  navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  destroyed = false;
  requests: string[] = [];
  reloadIgnoringCache = mock(() => {});
  isDestroyed() { return this.destroyed; }
  getURL() { return this.mainFrame.url; }
  stop = mock(() => {});
  getTitle() { return '云文档'; }
  setWindowOpenHandler() {}
  executeJavaScript = async () => {};
  async loadURL(url: string) {
    this.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false });
    this.mainFrame.url = url;
    this.emit('did-navigate');
  }
  send(name: string, id: string) {
    if (name === 'orbit:doc-bridge:prepareForReload') this.requests.push(id);
  }
  close() { this.destroyed = true; this.emit('destroyed'); }
}

class View {
  webContents = new Contents();
  visible = true;
  constructor(readonly options: Electron.WebContentsViewConstructorOptions) { views.push(this); }
  setVisible(show: boolean) { this.visible = show; }
  setBounds() {}
  get boot() {
    const arg = this.options.webPreferences?.additionalArguments?.[0];
    if (arg) return JSON.parse(decodeURIComponent(arg.split('=')[1]!));
  }
}

mock.module('electron', () => ({
  app: {}, BrowserWindow: class {}, nativeTheme: {}, powerMonitor: {}, screen: {}, session: {}, shell: {},
  WebContentsView: View, contextBridge: { exposeInMainWorld: expose }, ipcRenderer: ipc,
}));
const { LocalDocHost } = await import('../electron/doc/localDocHost');
const { WindowManager } = await import('../electron/windows/windowManager');

function setup(legacy = false, health?: CapsuleHealth) {
  const host = new LocalDocHost();
  Object.assign(host, { localOrigin: local });
  const channel = { highestPolicySeq: 1, stagedArtifactId: null as string | null };
  let progress = (_event: { phase: string }) => {};
  let generation = 0;
  const session = {};
  const manager = {
    getState: () => ({ channel }),
    onProgress(listener: typeof progress) { progress = listener; },
    prepareMount: mock(async () => {
      const mountId = String(++generation);
      channel.stagedArtifactId = null;
      const mount = { mountId, artifactId: mountId, activeRequests: 0, draining: false,
        boot: { mountId, attemptId: '启动' + mountId } } as CapsuleMount;
      return { kind: 'local', mount };
    }),
    releaseMount: mock(async () => true),
  };
  const recordDocVisit = mock((_scope: string, _url: string, _title: string) => {});
  const wm = new WindowManager({ get: () => ({ docHibernateMinutes: 15 }) } as never,
    { recordDocVisit } as never, () => '账户', () => false, '', '', host, { htmlPath: '' }, undefined,
    { getSharedSession: () => session as never, canAutoBridgeDocSignIn: () => false },
    legacy ? undefined : manager as never, health);
  const main = new Contents();
  const children: View[] = [];
  Object.assign(wm, { mainWindow: {
    isDestroyed: () => false, isMinimized: () => false, isVisible: () => true, webContents: main,
    contentView: { children, addChildView: (v: View) => children.push(v),
      removeChildView: (v: View) => children.splice(children.indexOf(v), 1) },
  } });
  const stage = () => { channel.stagedArtifactId = '2'; channel.highestPolicySeq++; progress({ phase: 'Staged' }); };
  const initial = wm.activateDoc(bounds, doc + '/p/AbC123xYz9?tab=1#标题');
  return { wm, host, manager, main, stage, initial, recordDocVisit };
}

afterEach(() => {
  views.length = 0;
  mock.restore();
});

test('专用桥只透传固定代次和最小协议，解除订阅后停止准备通知', async () => {
  const boot = { attemptId: '甲', mountId: '一' };
  process.argv.push('--orbit-doc-boot=' + encodeURIComponent(JSON.stringify(boot)));
  try { await import('../electron/doc/docPreload'); } finally { process.argv.pop(); }
  const exposed = Object.fromEntries(expose.mock.calls) as Record<string, Record<string, any>>;
  const { orbitCapsuleBridge: common, orbitDocBridge: bridge } = exposed;
  const methods = ['reportReady', 'reportBootFailed', 'reportEditorState', 'onPrepareForReload', 'confirmReload'];
  expect(Object.keys(common).sort()).toEqual(['isOrbit', 'protocolVersion', ...methods].sort());
  expect(common).toMatchObject({ protocolVersion: 1, isOrbit: true });
  for (const method of methods) expect(bridge[method]).toBe(common[method]);
  expect(bridge.onThemeChanged).toBeFunction();
  common.reportReady({ attemptId: '甲' });
  expect(ipc.send).toHaveBeenLastCalledWith('orbit:doc-bridge:ready', { attemptId: '甲' }, boot);
  expect(bridge.protocolVersion).toBe(1);
  const handler = mock(() => {});
  const off = common.onPrepareForReload(handler);
  ipc.emit('orbit:doc-bridge:prepareForReload', {}, '请求一');
  off();
  ipc.emit('orbit:doc-bridge:prepareForReload', {}, '请求二');
  expect(handler).toHaveBeenCalledTimes(1);
  expect(handler).toHaveBeenCalledWith('请求一');
  for (const [method, name] of [
    ['notifyPageContext', 'pageContext'], ['requestEditAccess', 'requestEdit'], ['notifyOverlayChange', 'overlayChange'],
    ['reportReady', 'ready'], ['reportBootFailed', 'bootFailed'], ['reportEditorState', 'editorState'],
    ['confirmReload', 'confirmReload'],
  ]) {
    bridge[method]({ attemptId: '甲' });
    expect(ipc.send).toHaveBeenLastCalledWith('orbit:doc-bridge:' + name, { attemptId: '甲' }, boot);
  }
});

test('消息绑定发送者、主框架、精确源和启动代次，只有主窗口可控制更新', async () => {
  const { wm, main, initial } = setup();
  expect(initial).toMatchObject({ capsulePreparing: false, capsuleRecovery: false, mounted: false });
  await flush();
  const view = views[0]!;
  const wc = view.webContents;
  const event = { sender: wc, senderFrame: wc.mainFrame };
  const valid = (patch = {}, boot = view.boot, payload = {}) =>
    wm.acceptsDocBridge({ ...event, ...patch } as never, boot, payload);
  expect(valid()).toBe(true);
  wc.mainFrame.url = local + '/login';
  expect(valid()).toBe(true);
  expect(valid({ sender: main })).toBe(false);
  expect(valid({ senderFrame: { ...wc.mainFrame } })).toBe(false);
  expect(valid({}, { ...view.boot, mountId: '其他' })).toBe(false);
  expect(valid({}, { ...view.boot, attemptId: '旧' })).toBe(false);
  expect(valid({}, view.boot, { attemptId: '旧' })).toBe(false);
  expect(valid({}, null)).toBe(false);
  expect(wm.acceptsMainFrame(event as never)).toBe(false);
  expect(wm.acceptsMainFrame({ sender: main, senderFrame: main.mainFrame } as never)).toBe(true);
  expect(wm.acceptsMainFrame({ sender: main, senderFrame: wc.mainFrame } as never)).toBe(false);
  for (const url of [local + '0/', local + '@example.org/', '无效', doc, getOrbitEndpoints().ssoEndpoint]) {
    wc.mainFrame.url = url;
    expect(valid()).toBe(false);
  }
});

test('最近文档只采信当前路由匹配的页面数据，迟到的标题和加载事件不能串页', async () => {
  const { wm, recordDocVisit } = setup();
  await flush();
  const wc = views[0]!.webContents;
  const first = { pageSlug: 'AbC123xYz9', pageTitle: '开发手册' };
  const second = { pageSlug: 'D0cPage002', pageTitle: '会议记录' };
  wm.updateDocPageContext(first);
  const navigate = (path: string) => {
    wc.mainFrame.url = local + path;
    wc.emit('did-navigate-in-page', {}, wc.getURL(), true);
  };
  navigate('/wiki/D0cPage002/?tab=1#section');
  expect(wm.getDocState().pageContext).toBeNull();
  wc.emit('did-stop-loading');
  wm.updateDocPageContext(second);
  wm.updateDocPageContext(first);
  wc.emit('did-stop-loading');
  expect(wm.getDocState().pageContext).toEqual(second);
  expect(wm.getDocState().title).toBe(second.pageTitle);
  wm.updateDocPageContext({ ...second, pageTitle: '会议纪要' });
  wc.emit('did-navigate-in-page', {}, local + '/wiki/D0cPage002#frame', false);
  navigate('/wiki/D0cPage002/?tab=1#results');
  navigate('/wiki/D0cPage002/?tab=2#results');
  navigate('/home');
  wm.updateDocPageContext(second);
  wc.emit('did-stop-loading');
  expect(wm.getDocState().pageContext).toBeNull();
  expect(recordDocVisit.mock.calls).toEqual([
    ['账户', doc + '/wiki/AbC123xYz9?tab=1#%E6%A0%87%E9%A2%98', '开发手册'],
    ['账户', doc + '/wiki/D0cPage002/?tab=1#section', '会议记录'],
    ['账户', doc + '/wiki/D0cPage002/?tab=1#section', '会议纪要'],
    ['账户', doc + '/wiki/D0cPage002/?tab=1#results', '会议纪要'],
    ['账户', doc + '/wiki/D0cPage002/?tab=2#results', '会议纪要'],
  ]);
});

test('从其他页面选择最近文档时，挂载完成前最后一次选择生效，复用旧视图时不回跳', async () => {
  const { wm } = setup();
  wm.deactivateDoc();
  wm.navigateDoc(doc + '/wiki/D0cPage002');
  wm.activateDoc(bounds);
  wm.navigateDoc(doc + '/wiki/D0cPage003#next');
  await flush();
  expect(views).toHaveLength(1);
  const wc = views[0]!.webContents;
  expect(wc.getURL()).toBe(local + '/wiki/D0cPage003#next');
  wm.deactivateDoc();
  wm.navigateDoc(doc + '/wiki/D0cPage002');
  wm.activateDoc(bounds);
  expect(wc.getURL()).toBe(local + '/wiki/D0cPage002');
  const load = spyOn(wc, 'loadURL');
  wm.navigateDoc(doc + '/wiki/D0cPage002');
  expect(load).not.toHaveBeenCalled();
  const pending = Promise.withResolvers<void>();
  load.mockImplementationOnce(() => pending.promise);
  wm.navigateDoc(doc + '/wiki/D0cPage003');
  wm.navigateDoc(doc + '/wiki/D0cPage003');
  wm.navigateDoc(doc + '/wiki/D0cPage002');
  pending.reject(Object.assign(new Error('取消导航'), { code: 'ERR_ABORTED' }));
  await flush();
  expect(load.mock.calls).toEqual([[local + '/wiki/D0cPage003']]);
  expect(wc.stop).toHaveBeenCalledTimes(1);
  wc.emit('did-stop-loading');
  wm.navigateDoc(doc + '/wiki/D0cPage003');
  wm.navigateDoc(doc + '/wiki/D0cPage003');
  expect(wc.getURL()).toBe(local + '/wiki/D0cPage003');
  expect(wc.stop).toHaveBeenCalledTimes(1);
});

test('胶囊就绪前隐藏视图，单点登录可见，宿主浮层与尺寸限制仍生效', async () => {
  const { wm } = setup();
  await flush();
  const view = views[0]!;
  expect(view.visible).toBe(false);
  await view.webContents.loadURL(getOrbitEndpoints().ssoEndpoint + '/sign-in');
  expect(view.visible).toBe(true);
  await view.webContents.loadURL(local + '/wiki/AbC123xYz9');
  expect(view.visible).toBe(false);
  wm.reportDocBoot('错误', true);
  expect(view.visible).toBe(false);
  wm.setOverlayVisible(true);
  wm.reportDocBoot(view.boot.attemptId, true);
  expect(view.visible).toBe(false);
  wm.setDocBounds({ ...bounds, height: 0 });
  wm.setOverlayVisible(false);
  expect(view.visible).toBe(false);
  wm.setDocBounds(bounds);
  expect(view.visible).toBe(true);
});

test('下载完成仅提示，否决和过期确认不销毁，安全确认后等待排空再恢复规范链接', async () => {
  const { wm, stage, host, manager } = setup();
  await flush();
  const old = views[0]!;
  const wc = old.webContents;
  wm.reportDocBoot(old.boot.attemptId, true);
  stage();
  expect(wm.getDocState()).toMatchObject({
    capsuleUpdateReady: true, capsulePreparing: false, capsuleRecovery: false, mounted: true,
  });
  expect(wm.getDocState().capsuleUpdatingMessage).toBeUndefined();
  expect(old.visible).toBe(true);
  expect(wc.requests).toHaveLength(0);
  wm.reportDocEditorState(true);
  const first = wm.requestSafeReload('reload');
  wm.confirmDocReload(wc.requests[0]!, false);
  expect(await first).toBe(false);
  expect(wm.getDocState().capsuleUpdatingMessage).toContain('正在同步编辑内容');
  const gate = Promise.withResolvers<boolean>();
  const unmount = spyOn(host, 'unmountCapsule');
  const drain = host.unmountCapsule.bind(host);
  unmount.mockImplementationOnce(async (id) => { await gate.promise; return drain(id); });
  const second = wm.docReload();
  wm.confirmDocReload(wc.requests[0]!, true);
  expect(wc.destroyed).toBe(false);
  wm.confirmDocReload(wc.requests[1]!, true);
  await second;
  await flush();
  expect(wc.destroyed).toBe(true);
  expect(manager.releaseMount).toHaveBeenCalledWith('1');
  expect(manager.prepareMount).toHaveBeenCalledTimes(1);
  expect(wm.getDocState().capsulePreparing).toBe(false);
  gate.resolve(true);
  await flush();
  const next = views[1]!;
  expect(next.webContents.getURL()).toBe(local + '/wiki/AbC123xYz9?tab=1#%E6%A0%87%E9%A2%98');
  expect(next.options.webPreferences?.session).toBe(old.options.webPreferences?.session);
  expect(wm.getDocState().capsuleUpdateReady).toBe(false);
  wm.reportDocBoot(old.boot.attemptId, true);
  expect(next.visible).toBe(false);
  expect(wm.acceptsDocBridge({ sender: wc, senderFrame: wc.mainFrame } as never, old.boot, {})).toBe(false);
  wm.reportDocBoot(next.boot.attemptId, true);
  expect(next.visible).toBe(true);
});

test('休眠被否决后重新计时，确认前重新激活作废旧请求，安全休眠后重新挂载', async () => {
  const { wm } = setup();
  await flush();
  const view = views[0]!;
  const wc = view.webContents;
  wm.reportDocBoot(view.boot.attemptId, true);
  const timers: Array<() => void> = [];
  const schedule = globalThis.setTimeout;
  spyOn(globalThis, 'setTimeout').mockImplementation((job, ms) => {
    if (ms !== 900000) return schedule(job, ms);
    timers.push(job);
    return 0 as never;
  });
  wm.deactivateDoc();
  timers.shift()!();
  wm.confirmDocReload(wc.requests[0]!, false);
  await flush();
  expect(timers.length).toBe(1);
  timers.shift()!();
  wm.activateDoc(bounds);
  wm.confirmDocReload(wc.requests[1]!, true);
  expect(wc.destroyed).toBe(false);
  wm.deactivateDoc();
  timers.shift()!();
  wm.confirmDocReload(wc.requests[2]!, true);
  await flush();
  expect(wm.getDocState().hibernated).toBe(true);
  expect(wc.destroyed).toBe(true);
  wm.activateDoc(bounds);
  await flush();
  expect(views).toHaveLength(2);
});

test('旧生产入口立即显示，不响应握手时超时保留页面并拒绝迟到确认', async () => {
  const { wm, initial } = setup(true);
  expect(initial.mounted).toBe(true);
  expect(initial.capsulePreparing).toBe(false);
  const view = views[0]!;
  expect(view.visible).toBe(true);
  expect(view.boot).toBeUndefined();
  const schedule = globalThis.setTimeout;
  spyOn(globalThis, 'setTimeout').mockImplementation((job, ms) => schedule(job, ms === 3000 ? 5 : ms));
  expect(await wm.requestSafeReload('reload')).toBe(false);
  wm.confirmDocReload(view.webContents.requests[0]!, true);
  expect(view.webContents.destroyed).toBe(false);
});

test('策略变化作废本次确认，登出立即销毁且只等待已发出的会话写入', async () => {
  const { wm, host, stage } = setup();
  await flush();
  const wc = views[0]!.webContents;
  const first = wm.requestSafeReload('reload');
  stage();
  wm.confirmDocReload(wc.requests[0]!, true);
  expect(await first).toBe(false);
  const drain = Promise.withResolvers<void>();
  spyOn(host, 'invalidateSessionCookies').mockReturnValue(drain.promise);
  const reload = wm.requestSafeReload('reload');
  const logout = wm.resetDocSession();
  expect(wc.destroyed).toBe(true);
  expect(await reload).toBe(false);
  wm.confirmDocReload(wc.requests[1]!, true);
  expect(wm.activateDoc(bounds).mounted).toBe(false);
  drain.resolve();
  await logout;
  wm.onAuthSessionUpdated(false);
  await flush();
  expect(views[1]!.webContents.getURL()).toBe(local + '/');
});

test('准备中切走不创建过期视图，启动失败后迟到就绪不能覆盖恢复提示', async () => {
  const { wm, manager } = setup();
  const gate = Promise.withResolvers<void>();
  const prepare = manager.prepareMount.getMockImplementation()!;
  manager.prepareMount.mockImplementationOnce(async () => { await gate.promise; return prepare(); });
  await flush();
  wm.deactivateDoc();
  wm.activateDoc(bounds);
  gate.resolve();
  await flush();
  expect(manager.releaseMount).toHaveBeenCalledWith('1');
  expect(views).toHaveLength(1);
  const view = views[0]!;
  wm.reportDocBoot(view.boot.attemptId, false);
  wm.reportDocBoot(view.boot.attemptId, true);
  expect(wm.getDocState().capsuleRecovery).toBe(true);
  expect(view.visible).toBe(false);
});

test('排空超时停在宿主恢复提示，用户重试成功后才能挂载下一代', async () => {
  const { wm, host, manager } = setup();
  await flush();
  const view = views[0]!;
  wm.reportDocBoot(view.boot.attemptId, true);
  spyOn(host, 'unmountCapsule').mockResolvedValueOnce(false);
  const pending = wm.docReload();
  wm.confirmDocReload(view.webContents.requests[0]!, true);
  await pending;
  await flush();
  expect(wm.getDocState()).toMatchObject({ mounted: false, capsuleRecovery: true, capsulePreparing: false });
  expect(manager.prepareMount).toHaveBeenCalledTimes(1);
  await wm.docReload();
  await flush();
  expect(manager.prepareMount).toHaveBeenCalledTimes(2);
  expect(views[1]!.visible).toBe(false);
  expect(wm.getDocState().capsuleRecovery).toBe(false);
});

test('快捷键也走确认，等待时路由或浮层变化会取消本次刷新', async () => {
  const { wm } = setup();
  await flush();
  const view = views[0]!;
  wm.reportDocBoot(view.boot.attemptId, true);
  const wc = view.webContents;
  const preventDefault = mock(() => {});
  wc.emit('before-input-event', { preventDefault, defaultPrevented: true }, { type: 'keyDown', key: 'r', control: true });
  expect(wc.requests).toHaveLength(0);
  wc.emit('before-input-event', { preventDefault }, { type: 'keyDown', key: 'r', meta: true });
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(wc.requests).toHaveLength(1);
  wc.emit('did-navigate-in-page', {}, wc.getURL(), true);
  wm.confirmDocReload(wc.requests[0]!, true);
  expect(wc.destroyed).toBe(false);
  const pending = wm.requestSafeReload('reload');
  wm.reportDocOverlay(true);
  wm.confirmDocReload(wc.requests[1]!, true);
  expect(await pending).toBe(false);
  expect(view.visible).toBe(true);
});

test('外部单点登录与授权接口直接刷新，未就绪且无编辑的本地页立即重建', async () => {
  const health = new CapsuleHealth({
    async advance() {}, async recordFailure() {}, async confirmHealthy() {},
  });
  const { wm, manager } = setup(false, health);
  await flush();
  const wc = views[0]!.webContents;
  const newOpening = spyOn(health, 'newOpening');
  const preventDefault = mock(() => {});
  for (const url of [getOrbitEndpoints().ssoEndpoint + '/sign-in', local + '/api/auth/lec-sso/login']) {
    await wc.loadURL(url);
    expect(wm.acceptsDocBridge({ sender: wc, senderFrame: wc.mainFrame } as never, views[0]!.boot, {})).toBe(false);
    await wm.docReload();
    wc.emit('before-input-event', { preventDefault }, { type: 'keyDown', key: 'r', meta: true });
  }
  expect(wc.reloadIgnoringCache).toHaveBeenCalledTimes(4);
  expect(wc.requests).toHaveLength(0);
  expect(newOpening).not.toHaveBeenCalled();
  await wc.loadURL(local + '/');
  wm.reportDocEditorState(true);
  const denied = wm.docReload();
  expect(newOpening).not.toHaveBeenCalled();
  wm.confirmDocReload(wc.requests[0]!, false);
  await denied;
  expect(newOpening).not.toHaveBeenCalled();
  wm.reportDocEditorState(false);
  wc.emit('before-input-event', { preventDefault }, { type: 'keyDown', key: 'F5' });
  expect(wc.destroyed).toBe(true);
  expect(wc.requests).toHaveLength(1);
  expect(newOpening).toHaveBeenCalledTimes(1);
  await flush();
  const stalled = views[1]!.webContents;
  await wm.docReload();
  expect(stalled.destroyed).toBe(true);
  expect(stalled.requests).toHaveLength(0);
  await flush();
  expect(manager.prepareMount).toHaveBeenCalledTimes(3);
  expect(newOpening).toHaveBeenCalledTimes(2);
  const ready = views[2]!.webContents;
  ready.emit('did-finish-load');
  wm.reportDocBoot(views[2]!.boot.attemptId, true);
  const pending = wm.docReload();
  expect(newOpening).toHaveBeenCalledTimes(2);
  wm.confirmDocReload(ready.requests[0]!, true);
  await pending;
  expect(newOpening).toHaveBeenCalledTimes(3);
  expect(ready.destroyed).toBe(true);
  await flush();
  health.dispose();
});

test('未打包且无本地资源时只允许配置的远端文档主框架使用旧桥', () => {
  const { wm, host } = setup(true);
  Object.assign(host, { localOrigin: null });
  const wc = views[0]!.webContents;
  const accepts = () => wm.acceptsDocBridge({ sender: wc, senderFrame: wc.mainFrame } as never, undefined, {});
  wc.mainFrame.url = doc + '/';
  expect(accepts()).toBe(true);
  wc.mainFrame.url = doc + '.example/';
  expect(accepts()).toBe(false);
});
