import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { act, createElement } from 'react';
import { CapsuleHealth } from '../electron/capsules/capsuleHealth';
import type { CapsuleManager } from '../electron/capsules/capsuleManager';
import { DocWorkspacePage } from '../src/pages/doc-workspace';
import { getOrbitEndpoints } from '../src/shared/env';
import { prepareLecDocSeed } from '../scripts/prepare-lec-doc-seed';
import { b, capsuleClock, first, rollback, second, setup, trust } from './helpers/capsule';
import { mount, setupDom } from './helpers/queryDom';
import { flush, setupOrbit, state } from './helpers/orbitQueries';

const views: View[] = [];
const openExternal = mock(async (_url: string) => {});
const origin = 'http://127.0.0.1:39147';
const bounds = { x: 0, y: 0, width: 800, height: 500 };

class Contents extends EventEmitter {
  url = '';
  destroyed = false;
  reloadId = '';
  navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  getURL() { return this.url; }
  getTitle() { return '云文档'; }
  executeJavaScript = async () => {};
  navigateInPage(url: string) {
    this.url = url;
    this.emit('did-navigate-in-page', {}, url, true);
  }
  isDestroyed() { return this.destroyed; }
  setWindowOpenHandler() {}
  close() { this.destroyed = true; this.emit('destroyed'); }
  send(name: string, id: string) {
    if (name.endsWith('prepareForReload')) this.reloadId = id;
  }
  async loadURL(url: string) {
    this.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false });
    this.url = url;
    this.emit('did-navigate', {}, url, 200);
    this.emit('did-finish-load');
  }
}
class View {
  webContents = new Contents();
  visible = false;
  constructor() { views.push(this); }
  setVisible(value: boolean) { this.visible = value; }
  setBounds() {}
}
mock.module('electron', () => ({
  app: {}, BrowserWindow: class {}, WebContentsView: View, nativeTheme: {}, session: {}, powerMonitor: {},
  screen: {}, shell: { openExternal },
}));
const { WindowManager } = await import('../electron/windows/windowManager');
const { LocalDocHost } = await import('../electron/doc/localDocHost');

function workspace(manager: CapsuleManager, clock?: ReturnType<typeof capsuleClock>) {
  const host = new LocalDocHost({ capsuleOnly: true });
  Object.assign(host, { localOrigin: origin });
  const health = new CapsuleHealth(manager, clock);
  const wm = new WindowManager({ get: () => ({ docHibernateMinutes: 15 }) } as never,
    { recordDocVisit() {} } as never, () => '甲', () => false, '', '', host, { htmlPath: '' }, undefined,
    { getSharedSession: () => ({} as never), canAutoBridgeDocSignIn: () => false }, manager, health);
  Object.assign(wm, { mainWindow: {
    isDestroyed: () => false, isMinimized: () => false, isVisible: () => true,
    contentView: { children: [], addChildView() {}, removeChildView() {} },
  } });
  return { wm, health };
}

async function eventually(predicate: () => boolean) {
  for (let i = 0; i < 300 && !predicate(); i++) await Bun.sleep(2);
  expect(predicate()).toBe(true);
}
afterEach(() => {
  views.length = 0;
  openExternal.mockClear();
  mock.restore();
});

test('14 强制更新阻塞新开，实时推送字节数，失败不放行已撤销的旧包，手动重试后自动挂载', async () => {
  const { manager, store, source } = await setup();
  source.policy = b;
  await manager.checkForUpdate();
  const old = await manager.prepareMount();
  if (old.kind !== 'local') throw new Error('旧版未安装');
  await manager.confirmHealthy(old.mount.boot);
  await manager.releaseMount(old.mount.mountId);
  source.policy = rollback;
  const resume = Promise.withResolvers<void>();
  const download = source.downloadZip.bind(source);
  source.downloadZip = async (_id, _file, options) => {
    options.onProgress?.(75);
    await resume.promise;
    throw new Error('下载中断');
  };
  const { wm, health } = workspace(manager);
  wm.activateDoc(bounds);
  await eventually(() => wm.getDocState().capsuleDownload?.bytes === 75);
  expect(wm.getDocState()).toMatchObject({
    mounted: false, capsuleRecovery: true, capsuleRemoteAllowed: false, capsuleDownload: { bytes: 75, total: 150 },
  });
  wm.openDocExternal();
  expect(openExternal).not.toHaveBeenCalled();
  resume.resolve();
  await eventually(() => !!wm.getDocState().capsuleUpdatingMessage?.includes('更新失败'));
  expect(store.state()).toMatchObject({ highestPolicySeq: 3, lastKnownGoodId: second, activeArtifactId: null });
  expect(views).toHaveLength(0);
  source.downloadZip = download;
  await wm.docReload();
  await eventually(() => views.length === 1);
  expect(store.state().activeArtifactId).toBe(first);
  expect(views[0].visible).toBe(false);
  wm.reportDocBoot(store.state().pendingBoot!.attemptId, true);
  expect(views[0].visible).toBe(true);
  health.dispose();
});

test('宿主过旧停止下载，只有当前策略授权时才响应显式浏览器操作', async () => {
  const { manager, source } = await setup(undefined, undefined, '0.2.10');
  const { wm, health } = workspace(manager);
  wm.activateDoc(bounds);
  await eventually(() => wm.getDocState().capsuleUpgrade === true);
  expect(wm.getDocState()).toMatchObject({ capsuleRecovery: true, capsuleRemoteAllowed: true });
  expect(source.downloads).toBe(0);
  expect(openExternal).not.toHaveBeenCalled();
  wm.openDocExternal();
  expect(openExternal).toHaveBeenCalledTimes(1);
  source.policy = rollback;
  await manager.checkForUpdate();
  wm.openDocExternal();
  expect(openExternal).toHaveBeenCalledTimes(1);
  expect(wm.getDocState().capsuleRemoteAllowed).toBe(false);
  health.dispose();
});

test('12 可交互编辑器先握手，否决后保留视图，观察期崩溃自动回到允许的种子', async () => {
  const { manager, resources, publish, source, store } = await setup();
  await prepareLecDocSeed(await publish(), resources, trust);
  source.policy = b;
  await manager.checkForUpdate();
  const { wm, health } = workspace(manager);
  wm.activateDoc(bounds);
  await eventually(() => views.length === 1);
  const wc = views[0].webContents;
  const attempt = store.state().pendingBoot!.attemptId;
  wm.reportDocBoot(attempt, true);
  expect(views[0].visible).toBe(true);
  wm.reportDocBoot(attempt, false, '根边界故障');
  await eventually(() => !!wc.reloadId);
  wm.confirmDocReload(wc.reloadId, false);
  expect(wc.destroyed).toBe(false);
  expect(views[0].visible).toBe(true);
  health.dispose();

  const other = await setup();
  await prepareLecDocSeed(await other.publish(), other.resources, trust);
  other.source.policy = b;
  await other.manager.checkForUpdate();
  const next = workspace(other.manager);
  next.wm.activateDoc(bounds);
  await eventually(() => views.length === 2);
  next.wm.reportDocBoot(other.store.state().pendingBoot!.attemptId, true);
  views[1].webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  await eventually(() => views.length === 3);
  expect(views[1].webContents.destroyed).toBe(true);
  expect(other.store.state()).toMatchObject({ activeArtifactId: first, lastKnownGoodId: null });
  next.health.dispose();
});

test('H3 故障握手通过后从 B 回退到健康 A，两次自动恢复都保留本次打开的失败记录', async () => {
  const { manager, resources, publish, source, store } = await setup();
  await prepareLecDocSeed(await publish(), resources, trust);
  const good = await manager.prepareMount();
  if (good.kind !== 'local') throw new Error('种子未挂载');
  await manager.confirmHealthy(good.mount.boot);
  await manager.releaseMount(good.mount.mountId);
  source.policy = b;
  await manager.checkForUpdate();
  const { wm, health } = workspace(manager);
  const prepare = spyOn(manager, 'prepareMount');
  wm.activateDoc(bounds);
  const opening = spyOn(health, 'newOpening');
  for (const [index, artifactId] of [second, first].entries()) {
    await eventually(() => views.length === index + 1);
    const wc = views[index].webContents;
    const boot = store.state().pendingBoot!;
    expect(boot.artifactId).toBe(artifactId);
    wm.reportDocBoot(boot.attemptId, true);
    wm.reportDocBoot(boot.attemptId, false, '根边界故障');
    await eventually(() => !!wc.reloadId);
    wm.confirmDocReload(wc.reloadId, true);
    expect(wc.destroyed).toBe(true);
    expect(health.failedAttempts).toEqual([second, first].slice(0, index + 1));
  }
  await eventually(() => wm.getDocState().capsuleRecovery === true);
  expect(opening).not.toHaveBeenCalled();
  expect(prepare.mock.calls).toEqual([[[]], [[second]], [[second, first]]]);
  await wm.docReload();
  await eventually(() => views.length === 3);
  expect(opening).toHaveBeenCalledTimes(1);
  expect(health.failedAttempts).toEqual([]);
  health.dispose();
});

test('H3 晋升后整页导航未报告首绘，超时后退出加载并保留健康版本', async () => {
  const { manager, store } = await setup();
  await manager.checkForUpdate();
  const time = capsuleClock();
  const { wm, health } = workspace(manager, time);
  wm.activateDoc(bounds);
  await eventually(() => views.length === 1);
  wm.reportDocBoot(store.state().pendingBoot!.attemptId, true);
  time.tick(15_000);
  await store.serial(() => {});
  expect(store.state().lastKnownGoodId).toBe(first);
  await views[0].webContents.loadURL(origin + '/next');
  expect(views[0].visible).toBe(false);
  time.tick(20_000);
  expect(wm.getDocState()).toMatchObject({ capsulePreparing: false, capsuleRecovery: true });
  await eventually(() => !store.state().activeArtifactId);
  expect(store.state().lastKnownGoodId).toBe(first);
  expect(store.records()[0].failedVersions).toEqual([]);
  health.dispose();
});

test('13 单点登录可见，登录服务无法访问时给出原生重试入口，不隔离本地制品', async () => {
  const { manager, store } = await setup();
  await manager.checkForUpdate();
  const time = capsuleClock();
  const { wm, health } = workspace(manager, time);
  wm.activateDoc(bounds);
  await eventually(() => views.length === 1);
  const wc = views[0].webContents;
  const boot = store.state().pendingBoot!;
  for (const url of [origin + '/api/auth/lec-sso/login', getOrbitEndpoints().ssoEndpoint + '/sign-in']) {
    await wc.loadURL(url);
    expect(views[0].visible).toBe(true);
    wm.reportDocBoot(boot.attemptId, true);
    time.tick(60_000);
    await store.serial(() => {});
    expect(store.state().pendingBoot?.stage).toBe('H1');
    expect(wc.destroyed).toBe(false);
  }
  wc.emit('did-fail-load', {}, -105, '域名解析失败', wc.getURL(), true);
  await eventually(() => wm.getDocState().capsuleRecovery === true && !store.state().activeArtifactId);
  expect(wm.getDocState().capsuleUpdatingMessage).toContain('登录服务');
  await manager.checkForUpdate();
  await flush();
  expect(wm.getDocState().capsuleRecovery).toBe(true);
  expect(views).toHaveLength(1);
  expect(store.records().every((record) => !record.failedVersions.length)).toBe(true);
  health.dispose();
});

test('本地胶囊无感打开，后台暂存新版本不打断当前视图，关闭重开后自动使用新版本', async () => {
  const { manager, source, store } = await setup();
  await manager.checkForUpdate();
  const time = capsuleClock();
  const { wm, health } = workspace(manager, time);
  const initial = wm.activateDoc(bounds);
  expect(initial).toMatchObject({ capsulePreparing: false, capsuleRecovery: false, mounted: false });
  await eventually(() => views.length === 1);
  const view = views[0]!;
  const boot = store.state().pendingBoot!;
  expect(boot.artifactId).toBe(first);
  wm.reportDocBoot(boot.attemptId, true);
  await eventually(() => view.visible);
  time.tick(15_000);
  await store.serial(() => {});
  expect(store.state().lastKnownGoodId).toBe(first);

  source.policy = b;
  await manager.checkForUpdate();
  expect(store.state()).toMatchObject({ activeArtifactId: first, stagedArtifactId: second, lastKnownGoodId: first });
  expect(views).toHaveLength(1);
  expect(view.webContents.destroyed).toBe(false);
  expect(view.visible).toBe(true);
  expect(view.webContents.reloadId).toBe('');
  expect(wm.getDocState()).toMatchObject({
    mounted: true, capsulePreparing: false, capsuleRecovery: false, capsuleUpdateReady: true,
  });
  expect(wm.getDocState().capsuleUpdatingMessage).toBeUndefined();

  wm.deactivateDoc();
  const closing = wm.requestSafeReload('hibernate');
  wm.confirmDocReload(view.webContents.reloadId, true);
  expect(await closing).toBe(true);
  await eventually(() => view.webContents.destroyed);
  wm.activateDoc(bounds);
  expect(wm.getDocState()).toMatchObject({ capsulePreparing: false, capsuleRecovery: false });
  await eventually(() => views.length === 2);
  expect(store.state().pendingBoot?.artifactId).toBe(second);
  health.dispose();
});

test('新版本首次打开失败时静默记录故障并回退 lastKnownGood', async () => {
  const { manager, source, store } = await setup();
  await manager.checkForUpdate();
  const time = capsuleClock();
  const { wm, health } = workspace(manager, time);
  wm.activateDoc(bounds);
  await eventually(() => views.length === 1);
  wm.reportDocBoot(store.state().pendingBoot!.attemptId, true);
  time.tick(15_000);
  await store.serial(() => {});
  expect(store.state().lastKnownGoodId).toBe(first);

  source.policy = b;
  await manager.checkForUpdate();
  wm.deactivateDoc();
  const wc = views[0]!.webContents;
  const closing = wm.requestSafeReload('hibernate');
  wm.confirmDocReload(wc.reloadId, true);
  expect(await closing).toBe(true);
  await eventually(() => wc.destroyed);
  wm.activateDoc(bounds);
  await eventually(() => views.length === 2);
  const secondBoot = store.state().pendingBoot!;
  expect(secondBoot.artifactId).toBe(second);

  wm.reportDocBoot(secondBoot.attemptId, false, '根边界故障');
  await eventually(() => views.length === 3);
  expect(store.state().pendingBoot?.artifactId).toBe(first);
  expect(store.records().find((record) => record.artifactId === second)?.failedVersions.length).toBeGreaterThan(0);
  expect(wm.getDocState()).toMatchObject({ capsulePreparing: false, capsuleRecovery: false });
  const fallbackBoot = store.state().pendingBoot!;
  wm.reportDocBoot(fallbackBoot.attemptId, true);
  await eventually(() => views[2]!.visible);
  expect(wm.getDocState().capsuleRecovery).toBe(false);
  health.dispose();
});

test('原生恢复页显示下载进度、重试、升级与显式远端入口，撤销授权后移除入口', async () => {
  setupDom();
  const { bridge } = setupOrbit();
  const reload = spyOn(bridge.doc, 'reload').mockResolvedValue(undefined);
  const browser = spyOn(bridge.doc, 'openExternal').mockResolvedValue(undefined);
  const upgrade = spyOn(bridge.system, 'checkUpdate').mockResolvedValue({ available: false } as never);
  const page = await mount(createElement(DocWorkspacePage));
  const update = (patch: object) => act(async () => {
    state().setDocState({ ...state().docState, capsuleRecovery: true, ...patch });
    await flush();
  });
  const click = (label: string) => act(async () => {
    const button = [...page.el.querySelectorAll('button')].find((item) => item.textContent === label);
    expect(button).toBeDefined();
    button!.click();
  });
  try {
    Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
    await act(async () => {
      state().setDocState({ ...state().docState, mounted: true });
      window.dispatchEvent(new Event('offline'));
    });
    expect(page.el.textContent).toContain('当前处于离线状态');
    await update({ capsuleDownload: { bytes: 1024, total: 2048 }, capsuleRemoteAllowed: false });
    expect(page.el.querySelector('progress')?.getAttribute('max')).toBe('2048');
    expect(page.el.textContent).toContain('1.0 KB / 2.0 KB');
    expect(page.el.textContent).not.toContain('重试');
    expect(page.el.textContent).not.toContain('在浏览器中打开');
    await update({ capsuleDownload: undefined, capsuleUpdatingMessage: '下载失败', capsuleRemoteAllowed: true });
    expect(page.el.textContent).toContain('下载失败');
    await click('重试');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(browser).not.toHaveBeenCalled();
    await click('在浏览器中打开');
    expect(browser).toHaveBeenCalledTimes(1);
    await update({ capsuleUpgrade: true, capsuleRemoteAllowed: false });
    expect(page.el.textContent).not.toContain('在浏览器中打开');
    await click('检查 Orbit 更新');
    expect(upgrade).toHaveBeenCalledTimes(1);
  } finally {
    await page.unmount();
  }
});

test('加载停止后跳入本地登录，首绘完成 H2，进入工作台连续观察十五秒后晋升', async () => {
  const { manager, store } = await setup();
  await manager.checkForUpdate();
  const time = capsuleClock();
  const { wm, health } = workspace(manager, time);
  wm.activateDoc(bounds);
  await eventually(() => store.state().pendingBoot?.stage === 'H1');
  const view = views[0]!;
  const wc = view.webContents;
  wc.emit('did-stop-loading');
  expect(view.visible).toBe(false);
  wc.navigateInPage(origin + '/login?redirect=/');
  expect(view.visible).toBe(true);
  wm.reportDocBoot(store.state().pendingBoot!.attemptId, true);
  await store.serial(() => {});
  expect(store.state().pendingBoot?.stage).toBe('H2');
  time.tick(60_000);
  expect(store.state().lastKnownGoodId).toBeNull();
  wc.navigateInPage(origin + '/');
  expect(view.visible).toBe(true);
  expect(wm.getDocState().capsulePreparing).toBe(false);
  time.tick(14_999);
  await store.serial(() => {});
  expect(store.state().lastKnownGoodId).toBeNull();
  time.tick(1);
  await store.serial(() => {});
  expect(store.state()).toMatchObject({ lastKnownGoodId: first, pendingBoot: null });
  time.tick(20_000);
  expect(wc.destroyed).toBe(false);
  expect(store.records()[0].failedVersions).toEqual([]);
  health.dispose();
});

test('云文档挂载异常时进入原生恢复页', async () => {
  const { manager } = await setup();
  const { wm, health } = workspace(manager);
  const prepare = spyOn(manager, 'prepareMount').mockRejectedValueOnce(new Error('挂载异常'));
  wm.activateDoc(bounds);
  await eventually(() => wm.getDocState().capsuleRecovery === true);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(wm.getDocState().capsuleUpdatingMessage).toBe('云文档加载失败，请稍后重试');
  expect(views).toHaveLength(0);
  health.dispose();
});
