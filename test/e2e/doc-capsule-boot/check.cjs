const { app, BrowserWindow, ipcMain, session, WebContentsView } = require('electron');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');

app.disableHardwareAcceleration();
app.on('web-contents-created', (_, wc) => wc.on('preload-error', (_event, file, error) => console.error(file, error)));
app.whenReady().then(async () => {
  // 独立构建真实宿主与沙箱 preload，不依赖已有的 out/ 或已登录的用户配置。
  const out = path.join(app.getPath('userData'), 'boot-test');
  execFileSync('bun', ['build', './electron/windows/windowManager.ts', './electron/capsules/capsuleHealth.ts',
    './electron/capsules/capsuleSeed.ts', './electron/capsules/capsuleKeys.ts',
    './electron/doc/localDocHost.ts', './electron/doc/docPreload.ts',
    '--target', 'node', '--format', 'cjs', '--outdir', out, '-e', 'electron']);
  const { WindowManager } = require(path.join(out, 'windows/windowManager.js'));
  const { CapsuleHealth } = require(path.join(out, 'capsules/capsuleHealth.js'));
  const { LocalDocHost } = require(path.join(out, 'doc/localDocHost.js'));
  const host = new LocalDocHost({ capsuleOnly: true, upstreamUrl: new URL(process.argv.at(-1)).origin });
  const { origin } = await host.start();
  const isolated = session.fromPartition('doc-boot-test');
  let pauseNavigation;
  isolated.webRequest.onBeforeRequest(({ url, resourceType }, done) => {
    if (pauseNavigation && resourceType === 'mainFrame' && url === origin + '/wiki/D0cPage002') {
      pauseNavigation(done);
      return;
    }
    done({ cancel: /^(https?|wss?):/.test(url) && new URL(url).origin !== origin });
  });
  const win = new BrowserWindow({ width: 720, height: 520, show: true });
  await win.loadURL('about:blank');
  const bounds = { x: 20, y: 20, width: 560, height: 360 };
  const boot = { attemptId: 'attempt-1', mountId: 'mount-1', artifactId: 'doc', stage: 'H0' };
  const stages = [];
  // 本地固定壳不需要联网。打包验收可改用 bundle:doc:seed 下载的真实签名种子，API 仍指向测试服务。
  let reader;
  if (process.env.ORBIT_E2E_DOC_SEED === '1') {
    const { loadCapsuleSeed, lecDocChannelConfig } = require(path.join(out, 'capsules/capsuleSeed.js'));
    const { capsuleKeys } = require(path.join(out, 'capsules/capsuleKeys.js'));
    const scope = { environment: 'production', channel: 'lec-doc' };
    const seed = await loadCapsuleSeed(path.resolve('resources'), true, {
      config: lecDocChannelConfig, scope, keys: capsuleKeys(scope.environment, scope.channel),
    });
    boot.artifactId = seed.verified.policy.target.artifactId;
    reader = seed.reader;
  } else {
    const html = readFileSync(path.join(__dirname, 'index.html'));
    reader = { read: async name => {
      if (name !== 'index.html') throw Error('资源未列入清单');
      return html;
    } };
  }
  const manager = {
    getState: () => ({ channel: {} }), onProgress() {}, retainRequest: () => () => {},
    prepareMount: async () => ({ kind: 'local', mount: {
      mountId: boot.mountId, artifactId: boot.artifactId, boot, activeRequests: 0, draining: false, reader,
    } }),
    advance: async (attempt, stage) => { assert.equal(attempt, boot); stages.push(stage); },
    recordFailure: async (_, reason) => { throw Error(`文档启动失败：${reason}`); },
  };
  const health = new CapsuleHealth(manager);
  const recents = new Map();
  const wm = new WindowManager({ get: () => ({ docHibernateMinutes: 15 }) },
    { recordDocVisit(_scope, url, title) { recents.set(url, title); } }, () => 'fixture', () => false,
    '', path.join(out, 'doc/docPreload.js'), host, { htmlPath: '' }, undefined,
    { getSharedSession: () => isolated, canAutoBridgeDocSignIn: () => false }, undefined, manager, health);
  wm.mainWindow = win;
  wm.onDocStateChanged(state => { if (state.capsuleRecovery) console.error(state); });
  const ready = once(ipcMain, 'orbit:doc-bridge:ready', { signal: AbortSignal.timeout(23000) });
  wm.activateDoc(bounds, origin);
  const [event, report, identity] = await ready;
  const view = wm.docView;
  assert.ok(view instanceof WebContentsView);
  assert.equal(wm.acceptsDocBridge(event, identity, report), true);
  assert.equal(await event.sender.executeJavaScript('document.visibilityState'), 'hidden');
  assert.deepEqual(stages, ['H1']);
  assert.equal(wm.getDocState().capsulePreparing, true);
  assert.equal(win.contentView.children.includes(view), false);
  assert.equal(view.getVisible(), false);

  wm.reportDocBoot(report.attemptId, true);
  assert.deepEqual(stages, ['H1', 'H2']);
  assert.equal(wm.getDocState().capsulePreparing, false);
  assert.equal(win.contentView.children.includes(view), true);
  assert.equal(view.getVisible(), true);
  assert.deepEqual(view.getBounds(), bounds);
  const visibility = await view.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    setTimeout(() => reject(Error('挂载后未收到动画帧')), 5000);
    requestAnimationFrame(() => resolve(document.visibilityState));
  })`);
  assert.equal(visibility, 'visible');
  console.log('文档胶囊：H1 → 隐藏态 ready → H2 → 视图挂入窗口并收到可见帧', boot.artifactId);
  if (process.env.ORBIT_E2E_DOC_SEED !== '1') {
    // 模拟 LecDoc 的同页路由：地址先变，页面数据和标题稍后才到。
    const wc = view.webContents;
    const upstream = new URL(process.argv.at(-1)).origin;
    const first = '/wiki/AbC123xYz9?tab=1#heading', second = '/wiki/D0cPage002';
    for (const [route, title] of [[first, '开发手册'], [second, '会议记录']]) {
      const context = once(ipcMain, 'orbit:doc-bridge:pageContext', { signal: AbortSignal.timeout(5000) });
      await wc.executeJavaScript(`history.pushState(null, '', ${JSON.stringify(route)})`);
      await wc.executeJavaScript(`document.title = ${JSON.stringify(title)};
        window.orbitDocBridge.notifyPageContext({ pageSlug: location.pathname.split('/').at(-1), pageTitle: document.title })`);
      const [sender, payload, bootId] = await context;
      assert.ok(wm.acceptsDocBridge(sender, bootId, payload));
      wm.updateDocPageContext(payload);
    }
    assert.deepEqual([...recents], [[upstream + first, '开发手册'], [upstream + second, '会议记录']]);
    const anchored = once(wc, 'did-navigate-in-page', { signal: AbortSignal.timeout(5000) });
    await wc.executeJavaScript(`location.hash = 'results'`);
    await anchored;
    assert.equal(recents.get(upstream + second + '#results'), '会议记录');
    console.log('最近文档：只变更锚点、未再次上报标题时也保存新链接');
    const target = [...recents].find(([, title]) => title === '开发手册')[0];
    wm.deactivateDoc();
    async function waitForDocReady() {
      const [sender, payload, bootId] = await once(ipcMain, 'orbit:doc-bridge:ready', { signal: AbortSignal.timeout(5000) });
      assert.ok(wm.acceptsDocBridge(sender, bootId, payload));
      wm.reportDocBoot(payload.attemptId, true);
      assert.ok(view.getVisible());
      assert.equal(wm.getDocState().capsulePreparing, false);
    }
    const loaded = waitForDocReady();
    wm.navigateDoc(host.toLocalUrl(target));
    wm.activateDoc(bounds);
    await loaded;
    assert.equal(wc.getURL(), origin + first);
    console.log('最近文档：连续切页后，按标题重新打开第一篇文档，保留查询参数和锚点');
    // 第二篇尚未提交时回选第一篇，不能因为已提交地址相同就忽略用户最后一次选择。
    for (const destination of [first, first.replace('#heading', '#other')]) {
      const pending = Promise.withResolvers();
      pauseNavigation = pending.resolve;
      wm.navigateDoc(origin + second);
      const release = await Promise.race([pending.promise, new Promise((_, reject) => {
        AbortSignal.timeout(5000).onabort = () => reject(Error('未收到第二篇文档的加载请求'));
      })]);
      pauseNavigation = undefined;
      assert.equal(wc.getURL(), origin + first);
      const settled = once(wc, destination === first ? 'did-stop-loading' : 'did-navigate-in-page', { signal: AbortSignal.timeout(5000) });
      wm.navigateDoc(origin + destination);
      release({ cancel: false });
      await settled;
      assert.equal(wc.getURL(), origin + destination);
      assert.ok(view.getVisible());
      assert.equal(wm.getDocState().capsulePreparing, false);
    }
    const reopened = waitForDocReady();
    wm.navigateDoc(origin + second);
    await reopened;
    assert.equal(wc.getURL(), origin + second);
    console.log('最近文档：第二篇尚在加载时回选第一篇，最后一次选择生效');
  }
  health.dispose();
  host.stop();
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
