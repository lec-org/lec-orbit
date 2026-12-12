const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { backgroundThrottling: false } });
  const js = source => win.webContents.executeJavaScript(source);
  const url = process.argv.at(-1);
  win.webContents.session.webRequest.onBeforeRequest(({ url: target }, done) => done({ cancel: /^https?:/.test(target) && new URL(target).origin !== new URL(url).origin }));
  await win.loadURL(url);
  async function wait(source) {
    for (let count = 0; count < 120; count++) {
      if (await js(`Boolean(${source})`)) return;
      await delay(50);
    }
    throw Error(`等待超时：${source}`);
  }
  async function click(label) {
    const source = `[...document.querySelectorAll('button')].find(button => button.innerText.trim() === ${JSON.stringify(label)})`;
    await wait(source);
    await js(`${source}.click()`);
  }
  await wait('window.fixture?.member && document.querySelector("button")');
  await js('fixture.member()');
  await wait('document.querySelector("[data-presence-chip]")');
  await js('document.querySelector("[data-presence-chip]").click()');
  await wait('document.querySelector("[aria-label=成员在岗详情]") && fixture.overlays() === 1');
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await wait('!document.querySelector("[aria-label=成员在岗详情]") && fixture.overlays() === 0');
  // 符文火焰已改为纯 Canvas 2D，不再挂起共享液态玻璃引擎，也不新增 WebGL2 上下文；无 GPU 环境自动降级为 CSS 玻璃。
  await wait('document.querySelector("[class*=heroFooter] :is([data-glass-ready], [data-glass-off])")');
  const initialGL = await js('fixture.liveGL()');
  assert(initialGL <= 1, `初始 WebGL2 上下文数不应超过 1，实际为 ${initialGL}`);
  const glassAttr = initialGL > 0 ? '[data-glass-ready]' : '[data-glass-host]';
  await js('fixture.fever(true)');
  await wait(`document.querySelector(".glyph-ember canvas") && fixture.liveGL() === ${initialGL}`);
  assert.equal(await js(`Boolean(document.querySelector("[class*=heroFooter] ${glassAttr}"))`), true);
  await click('自定义看板');
  await wait(`document.querySelector("[aria-label=自定义布局工具]${glassAttr}")`);
  await js('fixture.fever(false)');
  await wait(`!document.querySelector(".glyph-ember") && document.querySelector("[aria-label=自定义布局工具]${glassAttr}")`);
  assert.equal(await js('fixture.peakGL()'), initialGL);
  const remove = 'button[aria-label^="移除"]';
  const count = await js(`document.querySelectorAll('${remove}').length`);
  await js(`document.querySelector('${remove}').click()`);
  await wait(`document.querySelectorAll('${remove}').length === ${count - 1}`);
  await click('撤销');
  await wait(`document.querySelectorAll('${remove}').length === ${count}`);
  assert.deepEqual(await js('JSON.parse(localStorage.getItem(fixture.key))'), await js('fixture.original'));
  const applyPreset = async () => {
    await click('小组件库');
    const preset = `[...document.querySelectorAll('button')].find(button => button.innerText.startsWith('课表学习流'))`;
    await wait(preset);
    await js(`${preset}.click()`);
    await wait('!document.querySelector("[role=dialog]")');
  };
  await applyPreset();
  await click('撤销');
  assert.deepEqual(await js('JSON.parse(localStorage.getItem(fixture.key))'), await js('fixture.original'));
  await applyPreset();
  await click('完成布局');
  const savedPreset = await js('JSON.parse(localStorage.getItem(fixture.key))');
  assert.notDeepEqual(savedPreset, await js('fixture.original'));
  await click('自定义看板');
  await click('重置');
  await click('撤销');
  assert.deepEqual(await js('JSON.parse(localStorage.getItem(fixture.key))'), savedPreset);
  await js('fixture.showGrowth()');
  await wait('document.body.innerText.includes("测试网络不可用")');
  await js("fixture.result = 'empty'");
  await click('重试');
  await wait('document.body.innerText.includes("暂无记录")');
  await win.webContents.reload();
  await wait('window.fixture?.showGrowth');
  await js("fixture.result = 'zero'; fixture.showGrowth()");
  await wait('document.querySelector("[aria-label*=各周实际]")');
  await wait('document.querySelector("td[aria-current=date] [data-growth-day]")');
  await js('document.querySelector("td[aria-current=date] [data-growth-day]").click()');
  await wait('document.querySelector("aside[aria-label=成长详情侧栏]")');
  win.setContentSize(760, 800);
  await wait('document.querySelector("[role=dialog]")');
  console.log('通过：成员浮层避让与恢复、火焰独占图形画布、移除/预设/重置撤销与持久化、请求失败重试/空/零趋势、日历下钻和窄屏抽屉。');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
