// bun run test:e2e:example-extensions
import { app, BrowserWindow, dialog, nativeTheme, session } from 'electron';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { overlayPartition, MiniAppContainerManager, registerMiniAppProtocolScheme } from '../../electron/miniapp/containerManager';
import { OrbitAppManifestSchema } from '../../src/shared/miniapp';

const dir = process.env.ORBIT_OVERLAY_TEST_DIR;
if (!dir || !process.env.ORBIT_TEST_ROOT || !process.env.ORBIT_TEST_PRELOAD) throw new Error('Missing isolated test paths');
const dist = join(process.env.ORBIT_TEST_ROOT, 'example-extensions', 'dist');
app.setPath('userData', dir);
registerMiniAppProtocolScheme();
const log: string[] = [];
const finish = (message: string, code: number) => {
  writeFileSync(join(dir, 'result.txt'), [...log, message].join('\n'));
  app.exit(code);
};
setTimeout(() => finish('Timeout', 1), 12000);
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const floating = process.env.ORBIT_TEST_APP === 'floating-ball';
  const appId = floating ? 'orbit-floating-ball' : 'orbit-desktop-pet';
  const installDir = join(dist, appId.slice(6));
  const manifest = OrbitAppManifestSchema.parse(JSON.parse(readFileSync(join(installDir, 'orbit.manifest.json'), 'utf8')));
  const sha256 = createHash('sha256').update(readFileSync(join(dist, appId + '.lecapp'))).digest('hex');
  const record = { appId, installDir, manifest, sha256 };
  let checkedIn = false;
  let networkAllowed = true;
  let studioNetwork = true;
  let refreshes = 0;
  let walletUpdates = 0;
  let subject = 'test';
  const manager = new MiniAppContainerManager({
    getLegacyConfig: () => ({
      desktopPetPackId: 'orbit-default', hydrationDailyGoalMl: 2200, hydrationCupMl: 250,
      hydrationReminderMinutes: 45, sedentaryReminderMinutes: 60,
    }),
    notifyPetWalletChanged: () => { walletUpdates++; },
    getFloatingState: () => ({ checkedIn, elapsedSeconds: 120, weekSeconds: 120, weekTargetSeconds: 3600,
      authenticated: true, networkAllowed, statusLabel: checkedIn ? '专注中' : '未打卡' }),
    submitPunch: (action: string) => {
      if (action === 'refresh') {
        refreshes++;
        networkAllowed = studioNetwork;
        return { ok: true };
      }
      assert.equal(action, checkedIn ? 'checkOut' : 'checkIn');
      checkedIn = !checkedIn;
      return { ok: true, message: checkedIn ? 'OK' : '已按最后有效时间结算' };
    },
    getMainWindow: () => null,
    getAuthState: () => ({ authenticated: true, profile: { subject } }),
    getScopeKey: () => 'test',
    getOrbitApiToken: async () => 'mock-token',
    packageManager: {
      getInstalled: () => record, findBuiltin: () => null,
      mountInstalledDir() {}, releaseInstalledDir: async () => {},
    },
    localDb: {
      getAppPref: () => ({ grantedScopes: [...manifest.permissions.scopes] }),
      setAppPref() {},
    },
    miniAppPreloadPath: process.env.ORBIT_TEST_PRELOAD,
  } as any);
  manager.registerSdkIpcHandlers();
  assert.notEqual(overlayPartition(appId, 'test'), overlayPartition(appId, 'other'));
  session.fromPartition(overlayPartition(appId, 'test')).webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] }, (_, cb) => cb({ cancel: true }));
  let confirmation = '';
  dialog.showMessageBox = async (...args) => {
    const options = args.at(-1) as Electron.MessageBoxOptions;
    confirmation = options.message;
    if (confirmation === '选择要复制的旧版皮肤') {
      assert(options.buttons?.some(item => item.includes('(another)')));
      const response = options.buttons!.findIndex(item => item.includes('(legacy)'));
      assert(response > 0);
      return { response, checkboxChecked: false };
    }
    return { response: 1, checkboxChecked: false };
  };
  let feeds = 0;
  let balance = 2;
  let lostKey = '';
  let rejectFeed = false;
  let action = 'nibble';
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/overlay-release')) return Response.json({ sha256 });
    let alreadyProcessed = false;
    if (path.endsWith('/feed/confirmed')) {
      const { foodId, requestKey, expectedCostCoins } = JSON.parse(String(init?.body));
      assert.equal(foodId, 'snack');
      assert.equal(expectedCostCoins, 1);
      if (rejectFeed) {
        balance = 0;
        return Response.json({ message: '当前可用乐币不足' }, { status: 400 });
      }
      if (lostKey) {
        assert.equal(requestKey, lostKey);
        alreadyProcessed = true;
      } else {
        feeds++;
        balance--;
        if (feeds === 2) {
          lostKey = requestKey;
          throw new Error('模拟已扣款但响应丢失');
        }
      }
    }
    return Response.json({ profile: { userId: 'test', level: 2, satiety: 12 + feeds }, coinBalance: balance, alreadyProcessed,
      foods: [{ id: 'snack', name: '能量小饼干', costCoins: 1 }, { id: 'bento', name: '便当', costCoins: 5 },
        { id: 'feast', name: '豪华大餐', costCoins: 10 }], reaction: { speech: 'Yum', foodId: 'snack', action } });
  };
  await manager.launch({ appId });
  const win = BrowserWindow.getAllWindows()[0];
  const wc = (win.contentView.children[0] as Electron.WebContentsView).webContents;
  wc.on('console-message', e => log.push(e.message));
  wc.on('preload-error', (_, __, error) => log.push(error.message));
  const run = (script: string) => wc.executeJavaScript(script);
  async function until(condition: string) {
    for (let i = 0; i < 60; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      if (await run(condition)) return;
    }
    throw new Error(condition + ' failed: ' + await run('document.body?.innerText'));
  }
  if (floating) assert(await run('window.orbitSDK.events.enableBotMessages(true).then(() => false, () => true)'));
  const forbidden = floating ? 'window.orbitSDK.pet.getPetProfile()' : 'window.orbitSDK.floating.getState()';
  await until('document.readyState === "complete"');
  assert.equal(await run('window.orbitSDK.sdkVersion'), '1.4.0');
  assert.equal(await run(forbidden + '.then(() => false, () => true)'), true);
  // 身份已替换但主进程尚未发出登录完成事件时，旧实例不能访问新账号。
  subject = 'other';
  const ownRead = floating ? 'window.orbitSDK.floating.getState()' : 'window.orbitSDK.pet.getPetProfile()';
  assert(await run(ownRead + '.then(() => false, () => true)'));
  if (floating) assert(await run('window.orbitSDK.reminders.cancel("water").then(() => false, () => true)'));
  subject = 'test';
  if (floating) {
    await until('!document.getElementById("primary").disabled');
    assert.equal(await run('document.getElementById("water").textContent'), '喝水 45 分钟');
    assert.equal(await run('document.getElementById("sit").textContent'), '活动 60 分钟');
    await run('document.getElementById("primary").click()');
    await until('document.getElementById("primary").textContent === "签退"');
    assert(checkedIn);
    // 模拟休眠后无宿主推送，下一次计时应补齐经过的时间。
    await run('window.realNow = Date.now; Date.now = () => window.realNow() + 185000; void 0');
    await until('document.getElementById("elapsed").textContent === "00:05"');
    assert.equal(await run('document.getElementById("summary").textContent'), '本周 00:05 · 专注中');
    await run('Date.now = window.realNow; void 0');
    assert.equal(refreshes, 0);
    studioNetwork = false;
    await run('document.getElementById("refresh").click()');
    await until('!document.getElementById("refresh").disabled && !document.getElementById("primary").disabled');
    assert.equal(await run('document.getElementById("elapsed").textContent'), '00:02');
    await run('document.getElementById("primary").click()');
    await until('document.getElementById("primary").textContent === "签到" && document.getElementById("primary").disabled');
    assert(!checkedIn);
    assert.match(confirmation, /确认现在签退.*最后一次确认有效/);
    for (const [id, title] of [['water', '该喝水啦'], ['sit', '该活动啦'], ['water', '该喝水啦']]) {
      wc.send('orbit:sdk:event:reminder', { id, title });
    }
    await until('document.getElementById("due").innerText === "该喝水啦 · 该活动啦"');
    assert.equal(await run('document.getElementById("status").textContent'), '已按最后有效时间结算');
    assert.equal(refreshes, 1);
    studioNetwork = true;
    await run('document.getElementById("refresh").click()');
    await until('!document.getElementById("refresh").disabled && !document.getElementById("primary").disabled');
    assert.equal(refreshes, 2);
    assert(!checkedIn);
    for (const theme of ['dark', 'light'] as const) {
      nativeTheme.themeSource = theme;
      await until(`matchMedia('(prefers-color-scheme: ${theme})').matches`);
      assert(await run('document.getElementById("status").getBoundingClientRect().bottom <= innerHeight'));
      assert(await run('document.documentElement.scrollWidth <= innerWidth'));
    }
    await run('document.getElementById("water").click()');
    await until('document.getElementById("status").textContent.includes("45")');
    await run('document.getElementById("action").value="cancel";document.getElementById("water").click()');
    await until('document.getElementById("status").textContent.includes("取消")');
    assert.equal(await run('document.getElementById("due").innerText'), '该喝水啦 · 该活动啦');
  } else {
    await until('document.getElementById("left").getAttribute("d") && document.getElementById("right").getAttribute("d")');
    await until('document.querySelector("#foods button") !== null');
    const note = { title: '新消息', bubbleText: '<b>第一条</b>', url: 'https://example.org/' };
    assert(!manager.deliverBotMessage(note));
    await run('document.querySelector("#bot").click()');
    await until('document.querySelector("#bot").ariaPressed === "true"');
    assert(!manager.deliverBotMessage({ ...note, silent: true }));
    await run('document.querySelector("#toggle").click()');
    await until('document.querySelector("#toggle").ariaLabel === "展开"');
    assert(manager.deliverBotMessage(note));
    assert(manager.deliverBotMessage({ title: '第二条' }));
    await until('document.querySelector("#toggle").ariaLabel === "展开，有未读消息"');
    assert(await run('document.querySelector("#bubble").hidden'));
    await run('document.querySelector("#toggle").click()');
    await until('document.querySelector("#bubble").textContent === "<b>第一条</b>"');
    assert.equal(await run('document.querySelector("#bubble").children.length'), 0);
    await run('document.querySelector("#bubble").click()');
    await until('document.querySelector("#bubble").textContent === "第二条"');
    await run('document.querySelector("#bubble").click()');
    await run('document.querySelector("#toggle").click()');
    await until('document.querySelector("#toggle").ariaLabel === "展开"');
    await run('document.querySelector("#toggle").click()');
    await until('document.querySelector("#toggle").ariaLabel === "收起"');
    await run('document.querySelector("#foods button").click()');
    await until('document.getElementById("status").textContent === "Yum"');
    assert.equal(feeds, 1);
    assert.equal(walletUpdates, 1);
    await run('document.querySelector("#foods button").click()');
    await until('document.querySelector("#foods button").textContent.includes("核对")');
    assert.equal(await run('document.getElementById("status").textContent'), '还不确定是否投喂成功，请核对上次投喂');
    manager.notifyPetWalletChanged();
    await until('document.querySelector("#balance").textContent.includes("余额 0")');
    assert.equal(await run('document.querySelectorAll("#foods button:enabled").length'), 1);
    await run('document.querySelector("#foods button").click()');
    await until('document.querySelector("#status").textContent.includes("未重复扣款")');
    assert.match(confirmation, /核对上次投喂/);
    assert.equal(feeds, 2);
    assert.equal(await run('document.querySelectorAll("#foods button:enabled").length'), 0);
    for (const theme of ['dark', 'light'] as const) {
      nativeTheme.themeSource = theme;
      await until(`matchMedia('(prefers-color-scheme: ${theme})').matches`);
      assert(await run('document.querySelector("#status").getBoundingClientRect().bottom <= innerHeight'));
      assert(await run('document.documentElement.scrollWidth <= innerWidth'));
    }
    balance = 1;
    rejectFeed = true;
    manager.notifyPetWalletChanged();
    await until('document.querySelector("#foods button:enabled") !== null');
    await run('document.querySelector("#foods button").click()');
    await until('document.querySelector("#status").textContent.includes("乐币不足") && !document.querySelector("#refresh").disabled');
    assert.equal(await run('document.querySelectorAll("#foods button:enabled").length'), 0);
    assert.equal(walletUpdates, 3);
    const other = join(dir, 'pet-packs', 'another');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'pet.json'), JSON.stringify({
      manifestVersion: 1, id: 'another', name: '另一个', states: { idle: 'idle.png' },
    }));
    const folder = join(dir, 'pet-packs', 'legacy');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'pet.json'), JSON.stringify({
      manifestVersion: 1, id: 'legacy', name: '旧版', type: 'sandbox', entry: 'pet.html', states: { idle: 'idle.png' },
    }));
    const png = await run('document.createElement("canvas").toDataURL().split(",")[1]');
    writeFileSync(join(folder, 'pet.html'), '<script src="motion.js"></script>');
    writeFileSync(join(folder, 'motion.js'), `addEventListener('message', e => {
      if (e.data.type === 'orbit:pet:frame' && !window.orbitSDK && !window.require && self.origin === 'null') {
        parent.postMessage('isolated-animation', '*');
        parent.postMessage({ gazeX: e.data.gazeX, speaking: e.data.speaking }, '*');
      }
    });`);
    writeFileSync(join(other, 'idle.png'), Buffer.from(png, 'base64'));
    writeFileSync(join(folder, 'idle.png'), Buffer.from(png, 'base64'));
    await run('document.getElementById("pet-skins").click()');
    await until('!document.querySelector("#pet-packs fieldset").disabled');
    await run('document.querySelector("#legacy").click()');
    await until('document.querySelector("#pet-packs select").value === "legacy"');
    let runtimeChanges = 0;
    const unsubscribeRuntime = manager.onRuntimeChanged(() => { runtimeChanges++; });
    await run(`window.addEventListener('message', e => {
      if (e.source === document.querySelector('#pet-script-frame')?.contentWindow && e.data === 'isolated-animation') window.isolated = true;
    });document.querySelector('#pet-script').click()`);
    await until('window.isolated === true');
    await run(`window.addEventListener('message', e => {
      if (e.source === document.querySelector('#pet-script-frame')?.contentWindow && typeof e.data.speaking === 'boolean') window.frameState = e.data;
    });
    document.dispatchEvent(new PointerEvent('pointermove', {clientX: 290, clientY: 10}));`);
    await until('window.frameState?.gazeX > 0');
    unsubscribeRuntime();
    assert.equal(runtimeChanges, 0, '脚本子帧加载不应触发宿主窗口重新同步');
    assert(manager.deliverBotMessage({ title: '脚本运行期间仍可接收消息' }));
    await until('!document.querySelector("#bubble").hidden');
    await until('window.frameState?.speaking === true');
    await run('document.querySelector("#bubble").click()');
    await until('window.frameState?.speaking === false');
    await run('document.querySelector("#pet-script").click()');
    await until('!document.querySelector("#pet-script-frame")');
    await run('document.querySelector("#legacy").click()');
    await until('document.querySelector("#pet-packs output").textContent.includes("未覆盖")');
    await run('document.querySelector("#remove").click(); document.querySelector("#remove").click()');
    await until('document.querySelector("#pet-packs select").length === 1');
    assert.deepEqual(readFileSync(join(folder, 'idle.png')), Buffer.from(png, 'base64'));
    await run('document.querySelector("#pet-packs").close()');
    await run('document.getElementById("pet-skins").click()');
    await until('!document.querySelector("#pet-packs fieldset").disabled');
    await run(`(() => {
      const input = document.querySelector('#pet-packs input');
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 16;
      const files = new DataTransfer();
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
      files.items.add(new File([bytes], 'test.png', {type:'image/png'}));
      input.files = files.files;
      input.dispatchEvent(new Event('change'));
    })()`);
    await until('document.querySelector(".pet-stage img")?.naturalWidth === 16');
    assert.equal(await run('document.querySelector("#pet-packs output").textContent'), '已切换皮肤');
    await run('document.getElementById("pet-packs").close()');
    const loaded = new Promise(resolve => wc.once('did-finish-load', resolve));
    wc.reload();
    await loaded;
    assert(!manager.deliverBotMessage({ title: '刷新后需重新授权' }));
    await until('document.querySelector(".pet-stage img")?.naturalWidth === 16');
    await run('document.getElementById("pet-skins").click()');
    await until('!document.querySelector("#pet-packs fieldset").disabled');
    await run('document.querySelector("#remove").click(); document.querySelector("#remove").click()');
    await until('document.querySelector("#pet-packs output").textContent === "已删除"');
    assert(await run('!!document.querySelector(".pet-stage svg #left") && document.querySelector("#pet-packs select").length === 1'));
    await run('document.getElementById("pet-packs").close()');
    rejectFeed = false;
    lostKey = '';
    balance = 4;
    manager.notifyPetWalletChanged();
    await until('!!document.querySelector("#foods button:enabled")');
    wc.debugger.attach();
    const reduceMotion = async (value: string) => {
      await wc.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value }],
      });
      await until(`matchMedia('(prefers-reduced-motion: ${value})').matches`);
    };
    await reduceMotion('no-preference');
    await until('!document.querySelector("#play").disabled');
    await run('document.querySelector("#play").focus()');
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Right' });
    await until('document.querySelector("#play").getBoundingClientRect().left > innerWidth / 2 - 30');
    assert(await run('document.querySelector("#play").getBoundingClientRect().right < document.querySelector("#pet-skins").getBoundingClientRect().left'));
    await until('document.querySelector("#play").dataset.mode !== "walking"');
    const center = await run(`(() => {
      const bounds = document.querySelector('#play').getBoundingClientRect();
      return { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) };
    })()`);
    // Watch the stage only: the face can keep blinking independently.
    const stageWrites = () => run(`new Promise(resolve => {
      let writes = 0;
      const observer = new MutationObserver(rows => { writes += rows.length });
      observer.observe(document.querySelector('#play'), { attributeFilter: ['style', 'data-mode'] });
      setTimeout(() => { observer.disconnect(); resolve(writes) }, 500);
    })`);
    wc.sendInputEvent({ type: 'mouseDown', ...center, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseMove', x: center.x - 40, y: center.y - 6, modifiers: ['leftButtonDown'] });
    await until('document.querySelector("#play").dataset.mode === "dragging"');
    const heldX = await run('document.querySelector("#play").getBoundingClientRect().left');
    const heldWrites = await stageWrites();
    wc.sendInputEvent({ type: 'mouseUp', x: center.x - 40, y: center.y - 6, button: 'left', clickCount: 1 });
    await until('document.querySelector("#play").dataset.mode === "idle"');
    assert(heldX < await run('innerWidth / 2 - 42'));
    assert(Math.abs(await run('document.querySelector("#play").getBoundingClientRect().left') - heldX) < 1);
    // A quick flick still has inertia and recovers after a hard landing.
    wc.sendInputEvent({ type: 'mouseDown', x: center.x - 40, y: center.y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseMove', x: center.x - 4, y: center.y - 6, modifiers: ['leftButtonDown'] });
    wc.sendInputEvent({ type: 'mouseUp', x: center.x - 4, y: center.y - 6, button: 'left', clickCount: 1 });
    await until('document.querySelector("#play").dataset.mode === "dizzy"');
    assert.deepEqual({ heldWrites, dizzyWrites: await stageWrites() }, { heldWrites: 0, dizzyWrites: 0 });
    await until('document.querySelector("#play").dataset.mode === "idle"');
    await run('document.querySelector("#play").click()');
    await until('document.querySelector("#play").dataset.mode === "jumping"');
    await until('document.querySelector("#play").dataset.mode === "idle"');
    // Keep real Web Animations alive so slow CI cannot miss a 420 ms reaction.
    await run(`window.reactions = [];
      window.originalAnimate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        const animation = window.originalAnimate.apply(this, args);
        animation.playbackRate = 0.01;
        window.reactions.push(animation);
        return animation;
      }; void 0`);
    for (const [name, transform] of [['nibble', 'scale'], ['jump', 'translateY'], ['spin', 'rotate']]) {
      action = name;
      await run('document.querySelector("#foods button").click()');
      await until('document.querySelector("#status").textContent === "Yum"');
      const frames: string[] = await run('window.reactions.at(-1).effect.getKeyframes().map(f => f.transform)');
      assert(frames[1].startsWith(transform + '('), `${name}: ${frames}`);
    }
    assert.equal(await run('window.reactions.length'), 3);
    assert.equal(await run('window.reactions.at(-1).playState'), 'running');
    await reduceMotion('reduce');
    await until('document.querySelector("#play").disabled && !document.querySelector("#play").style.translate');
    await until('window.reactions.at(-1).playState === "idle"');
    await run('document.querySelector("#foods button").click()');
    await until('document.querySelector("#balance").textContent.includes("余额 0")');
    assert.equal(await run('window.reactions.length'), 3);
    await run('Element.prototype.animate = window.originalAnimate; void 0');
    wc.debugger.detach();
    await run(`(() => {
      document.querySelector('#pet-skins').click();
      const input = document.querySelector('#pet-packs input[webkitdirectory]');
      const canvas = document.createElement('canvas');
      const files = new DataTransfer();
      files.items.add(new File([JSON.stringify({ manifestVersion: 1, id: 'momo', name: '桃桃', type: 'sandbox', entry: 'index.html',
        states: { idle: 'a.png' }, dialogues: { feed: { snack: ['谢谢饼干'] } } })], 'pet.json'));
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
      files.items.add(new File(['<script>window.petScriptExecuted = true</script>'], 'index.html'));
      files.items.add(new File([bytes], 'a.png'));
      input.files = files.files;
      input.dispatchEvent(new Event('change'));
    })()`);
    await until('document.querySelector("#pet-packs select").value === "momo"');
    assert(await run('document.querySelector("#pet-packs output").textContent.includes("脚本不会运行")'));
    assert(await run('!window.petScriptExecuted && !document.querySelector("iframe")'));
    await run('document.querySelector("#pet-packs").close()');
    balance = 1;
    manager.notifyPetWalletChanged();
    await until('!!document.querySelector("#foods button:enabled")');
    await run('document.querySelector("#foods button").click()');
    await until('document.querySelector("#status").textContent === "谢谢饼干"');
  }
  if (floating) {
    await run(`document.querySelector('#healthToggle').click();
      document.querySelector('#editHealth').click(); document.querySelector('#importHealth').click();`);
    await until('document.querySelector("input[name=goal]").value === "2200"');
    assert.equal(await run('localStorage.getItem("orbit.health.v1")'), null);
    await run('document.querySelector("#healthSettings").requestSubmit()');
    assert.equal(await run('document.querySelector("#hydration").max'), 2200);
    await run(`document.querySelector('#drink').click(); document.querySelector('#stand').click();`);
    assert.equal(await run('document.querySelector("#hydration").value'), 250);
    assert.match(await run('document.querySelector("#healthCount").textContent'), /起身 1 次/);
    await run('document.querySelector("#undo").click()');
    assert.match(await run('document.querySelector("#healthCount").textContent'), /起身 0 次/);
    await run('document.querySelector("#healthToggle").click()');
    await run(`document.querySelector('#dock-settings').click();
      const select = document.querySelector('.dock-options select');
      select.value = 'dark'; select.dispatchEvent(new Event('change'));
      document.querySelector('.dock-options').close();
      document.querySelector('#dock').click();`);
    await until('document.documentElement.dataset.theme === "dark" && !!document.body.dataset.edge');
  }
  await run('document.getElementById("toggle").click()');
  await until('document.body.classList.contains("compact")');
  assert.deepEqual(win.getContentSize(), [80, 80]);
  if (floating) {
    await run(`document.getElementById('toggle').blur();
      document.body.dispatchEvent(new PointerEvent('pointerleave'))`);
    await until('document.body.classList.contains("tucked") && Math.min(innerWidth, innerHeight) === 24');
    await run('document.body.dispatchEvent(new PointerEvent("pointerenter"))');
    await until('innerWidth === 80 && innerHeight === 80');
  }
  await run('document.getElementById("toggle").click()');
  await until('!document.body.classList.contains("compact")');
  assert.deepEqual(win.getContentSize(), [296, 300]);
  if (floating) {
    const removed = new Promise<void>(resolve => {
      const off = manager.onRuntimeChanged(({ apps }) => {
        if (apps.some(item => item.appId === appId)) return;
        off();
        resolve();
      });
    });
    wc.forcefullyCrashRenderer();
    await removed;
    assert(win.isDestroyed());
    await manager.launch({ appId });
    const replacement = BrowserWindow.getAllWindows()[0];
    const next = (replacement.contentView.children[0] as Electron.WebContentsView).webContents;
    assert.notEqual(next, wc);
    assert.equal(await next.executeJavaScript('typeof window.orbitSDK.floating.getState'), 'function');
    assert(!next.isCrashed());
    assert.equal(await next.executeJavaScript('document.querySelector("#hydration").value'), 250);
    // UTC-12 and UTC+14 always have different local dates, regardless of test time.
    next.debugger.attach();
    const zone = (timezoneId: string) => next.debugger.sendCommand('Emulation.setTimezoneOverride', { timezoneId });
    await zone('Etc/GMT+12');
    const saved = await next.executeJavaScript(`document.querySelector('#healthToggle').click();
      document.querySelector('#stand').click(); localStorage.getItem('orbit.health.v1')`);
    await zone('Pacific/Kiritimati');
    await next.executeJavaScript('document.querySelector("#undo").click()');
    assert.equal(await next.executeJavaScript('document.querySelector("#status").textContent'), '今天暂无可撤销记录');
    assert.equal(await next.executeJavaScript('localStorage.getItem("orbit.health.v1")'), saved);
    await next.executeJavaScript('document.querySelector("#drink").click()');
    assert.equal(await next.executeJavaScript('document.querySelector("#hydration").value'), 250);
    await zone('Etc/GMT+12');
    await next.executeJavaScript('window.dispatchEvent(new Event("focus"))');
    assert.equal(await next.executeJavaScript('document.querySelector("#hydration").value'), 0);
    assert(await next.executeJavaScript('document.querySelector("#undo").disabled'));
    next.debugger.detach();
  }
  manager.closeOverlays();
  assert(win.isDestroyed());
  if (!floating) {
    // Older packages can feed the pet but never declared the message capability.
    manifest.permissions.scopes = manifest.permissions.scopes.filter(scope => scope !== 'events.bot');
    await manager.launch({ appId });
    const legacy = (BrowserWindow.getAllWindows()[0].contentView.children[0] as Electron.WebContentsView).webContents;
    if (legacy.isLoading()) await new Promise(resolve => legacy.once('did-stop-loading', resolve));
    assert.equal(manager.getRuntimeSnapshot().apps[0].loading, false);
    assert(!manager.deliverBotMessage({ title: '桌宠未订阅' }));
    manager.closeOverlays();
  }
  finish('PASS Electron ' + process.versions.electron + ' ' + appId, 0);
}).catch(error => finish(String(error.stack), 1));
