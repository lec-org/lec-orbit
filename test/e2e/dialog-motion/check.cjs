const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');

// 在渲染进程内取样，避免主进程 IPC 延迟使测试错过中间帧。
async function exercise() {
  const deadline = performance.now() + 20000;
  const frame = () => {
    if (performance.now() > deadline) throw Error(`弹窗未就绪：${document.body.innerText}`);
    return new Promise(requestAnimationFrame);
  };
  const panel = () => document.querySelector('[role=dialog][data-open]');
  const rect = () => panel().getBoundingClientRect();
  async function settled() {
    await frame();
    await Promise.all(panel().getAnimations().map(a => a.finished));
    await frame();
    return rect();
  }
  function click(label) {
    const button = [...panel().querySelectorAll('button, [role=tab]')].find(el => el.textContent.trim() === label);
    if (!button) throw Error(`未找到 ${label}：${panel().innerText}`);
    button.click();
  }
  function seek(fraction) {
    const animations = panel().getAnimations();
    for (const animation of animations) {
      animation.pause();
      animation.currentTime = animation.effect.getComputedTiming().endTime * fraction;
    }
    return animations;
  }
  async function transition(label, axis) {
    const dialog = panel();
    const start = rect();
    click(label);
    await frame();
    // 主动定位动画进度，不依赖机器帧率或固定延时。
    const animations = seek(1 / 3);
    const mid = rect();
    const close = dialog.querySelector('button[aria-label=关闭]').getBoundingClientRect();
    if (close.right > mid.right || close.top < mid.top) throw Error(`${label} 关闭键被裁切`);
    for (const a of animations) a.play();
    const end = await settled();
    const sizes = [start[axis], mid[axis], end[axis]];
    if ((mid[axis] - start[axis]) * (end[axis] - mid[axis]) <= 0) {
      throw Error(`${label} 的 ${axis} 未平滑过渡：${sizes}`);
    }
    if (Math.abs(mid.x * 2 + mid.width - innerWidth) > 2 || Math.abs(mid.y * 2 + mid.height - innerHeight) > 2) {
      throw Error(`${label} 过渡中偏离中心`);
    }
    if (dialog !== panel() || dialogFixture.count() !== 1) throw Error('切换不应另开弹窗');
    return sizes.map(Math.round);
  }
  while (!panel()) await frame();
  await settled();
  const forward = await transition('公开课表与日程', 'width');
  const timeline = rect();
  dialogFixture.respond();
  while (!panel().innerText.includes('2025级')) await frame();
  if (rect().height !== timeline.height || panel().getAnimations().length) throw Error('时间轴加载不应再次调整外框');
  const back = await transition('成员名片', 'height');
  click('查看日程');
  await frame();
  seek(1 / 4);
  const interrupted = rect().width;
  click('成员名片');
  await frame();
  const reversed = rect().width;
  const restored = await settled();
  if (interrupted <= forward[0] || reversed > interrupted + 1 || reversed <= forward[0] || Math.round(restored.width) !== forward[0]) {
    throw Error(`反向切换不连续：${interrupted} → ${reversed} → ${restored.width}`);
  }
  async function open(view) {
    panel().querySelector('button[aria-label=关闭]').click();
    while (dialogFixture.count()) await frame();
    dialogFixture.show(view);
    while (!panel()) await frame();
    await settled();
  }
  await open('event');
  const title = panel().querySelector('input[aria-label="日程标题 *"]');
  title.focus();
  const split = await transition('对比大家时间', 'width');
  const collapse = await transition('收起时间对比', 'width');
  if (document.activeElement !== title) throw Error('切换日程分栏不应重建表单或丢失输入焦点');
  await open('category');
  const subscribe = await transition('订阅 URL', 'height');
  return { forward, back, split, collapse, subscribe };
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1200, height: 730, webPreferences: { offscreen: true, backgroundThrottling: false } });
  const url = process.argv.at(-1);
  const wc = win.webContents;
  wc.on('console-message', ({ level, message }) => { if (level === 'error') console.error(message); });
  wc.session.webRequest.onBeforeRequest(({ url: target }, done) => {
    done({ cancel: /^https?:/.test(target) && new URL(target).origin !== new URL(url).origin });
  });
  await win.loadURL(url);
  wc.debugger.attach('1.3');
  const motion = value => wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
  await motion('no-preference');
  const sizes = await wc.executeJavaScript(`(${exercise})()`);
  console.log('弹窗起点、中间帧与终点尺寸', sizes);
  await motion('reduce');
  const reduced = await wc.executeJavaScript(`(async () => {
    const dialog = document.querySelector('[role=dialog]');
    [...dialog.querySelectorAll('[role=tab]')].find(el => el.textContent.trim() === '本地日历').click();
    await new Promise(requestAnimationFrame);
    return [Math.round(dialog.getBoundingClientRect().height), dialog.getAnimations().length];
  })()`);
  assert.deepEqual(reduced, [sizes.subscribe[0], 0]);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
