const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, WebContentsView } = require('electron');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 960, height: 720, show: false,
    webPreferences: { offscreen: true, backgroundThrottling: false } });
  const url = process.argv.at(-1);
  const wc = win.webContents;
  wc.session.webRequest.onBeforeRequest(({ url: request }, done) => {
    done({ cancel: /^https?:/.test(request) && new URL(request).origin !== new URL(url).origin });
  });
  const js = code => wc.executeJavaScript(code);
  async function wait(condition) {
    for (let i = 0; i < 120; i++) {
      if (await js(`Boolean(${condition})`)) return;
      await delay(25);
    }
    throw Error(`侧栏未就绪：${condition}`);
  }
  await win.loadURL(url);
  const sidebar = 'document.querySelector("aside[data-nav-mode=sidebar]")';
  await wait(sidebar);
  const overflow = [];
  for (const width of [214, 180, 260]) {
    await js(`${sidebar}.parentElement.style.setProperty('--orbit-sidebar-width', '${width}px')`);
    await wait(`${sidebar}.offsetWidth === ${width}`);
    for (const [info, expected] of [
      [{ stage: 'available' }, ['下载', '详情']],
      [{ stage: 'downloading', progressPercent: 42 }, ['已下载 42%']],
      [{ stage: 'downloading', progressPercent: 98, canAutoInstall: true }, ['正在准备更新包…']],
      [{ stage: 'downloaded', canAutoInstall: false }, ['打开安装包', '详情']],
      [{ stage: 'downloaded', canAutoInstall: true }, ['重启以更新', '详情']],
    ]) {
      await js(`fixture.update(${JSON.stringify(info)})`);
      await wait(`fixture.actions()?.textContent.includes(${JSON.stringify(expected[0])})`);
      const { labels, clipped } = await js(`(() => {
        const row = fixture.actions(), card = row.parentElement;
        const bounds = card.getBoundingClientRect();
        const clipped = [card, row, ...row.children].filter(el => {
          const rect = el.getBoundingClientRect();
          return !rect.width || rect.left < bounds.left || rect.right > bounds.right || el.scrollWidth > el.clientWidth + 1;
        }).map(el => [el.innerText, el.clientWidth, el.scrollWidth]);
        return { labels: [...row.children].map(el => el.innerText.trim()), clipped };
      })()`);
      assert.deepEqual(labels, expected);
      if (clipped.length) overflow.push({ width, clipped });
    }
  }
  await js(`document.querySelector('button[aria-label="收起侧栏"]').click()`);
  await wait(`document.querySelector('aside[data-nav-mode="dock"] button[title*="已就绪，重启以更新"]')`);
  await js(`fixture.update({ stage: 'downloaded', canAutoInstall: false })`);
  await wait(`document.querySelector('aside[data-nav-mode="dock"] button[title*="已就绪，打开安装包"]')`);
  assert.equal(await js('fixture.actions()'), null);
  assert.deepEqual(overflow, [], '侧栏更新卡片、操作区和按钮文案均不应溢出');
  // 真实侧栏按钮：普通页保持可悬停的 HTML 提示；文档页使用可跨原生子视图的系统提示。
  await js('fixture.backgroundTask()');
  const command = 'button[aria-label="打开命令面板"]';
  const mode = 'button[aria-label="展开侧栏"]';
  const tray = 'button[aria-label^="测试任务"]';
  const button = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const tip = `document.querySelector('[role="tooltip"]:popover-open')`;
  wc.debugger.attach('1.3');
  async function hover(selector) {
    const point = await js(`(() => {
      const r = ${button(selector)}.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`);
    await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await wait(`${button(selector)}.matches(':hover')`);
  }
  await wait(button(tray));
  await js(`${button('[data-tab="doc"]')}.click()`);
  await wait(`${button('[data-tab="doc"]')}?.getAttribute('aria-current') === 'page'`);
  // 让真实 Electron 子视图覆盖指定入口的右侧区域，不登录也不访问远程页面。
  async function mountChild(selector) {
    const bounds = await js(`(() => {
      const { x, y, width, height } = ${button(selector)}.getBoundingClientRect();
      return { x: Math.ceil(x), y: Math.ceil(y), width: Math.floor(width), height: Math.floor(height) };
    })()`);
    const child = new WebContentsView();
    win.contentView.addChildView(child);
    child.setBounds(bounds);
    await child.webContents.loadURL('about:blank');
    return child;
  }
  function unmountChild(child) {
    win.contentView.removeChildView(child);
    child.webContents.close();
  }

  const child = await mountChild('main');
  await hover(mode);
  assert.equal(await js(`${button(mode)}.title`), '展开侧栏');
  assert.match(await js(`${button(command)}.title`), /^快捷命令 · (⌘K|Ctrl K)$/);
  assert.match(await js(`${button(tray)}.title`), /^测试任务 · 下载中/);
  assert.ok(child.getVisible(), '显示提示时不应隐藏原生内容');
  await wait(`!${tip}`);
  unmountChild(child);
  await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  await js(`${button('[data-tab="products"]')}.click()`);
  await wait(`${button('[data-tab="products"]')}?.getAttribute('aria-current') === 'page'`);
  assert.equal(await js(`${button(mode)}.title`), '');
  await hover(mode);
  await wait(`${tip}?.textContent === '展开侧栏'`);
  assert.ok(await js(`(() => {
    const r = ${tip}.getBoundingClientRect(), x = r.right - 4, y = r.top + r.height / 2;
    return x > document.querySelector('main').getBoundingClientRect().left && ${tip}.contains(document.elementFromPoint(x, y));
  })()`), '提示跨过主内容左缘的部分应在最上层');
  await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  // 隐藏的测试窗口模拟获取焦点，再从展开按钮按 Shift+Tab，走真实的键盘导航路径。
  await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  async function focusCommand() {
    await js(`${button(mode)}.focus()`);
    for (const type of ['keyDown', 'keyUp']) {
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
    }
    await wait(`document.activeElement === ${button(command)}`);
  }
  const commandTip = `${tip}?.textContent.includes('快捷命令')`;
  await focusCommand();
  await wait(commandTip);

  const hub = button('[data-tab="hub"]');
  await js(`${hub}.click()`);
  await wait(`${hub}.getAttribute('aria-current') === 'page'`);
  assert.equal(await js(`${button(command)}.title`), '', '工坊目录没有原生子视图');
  await focusCommand();
  await wait(commandTip);

  // 同一标签内挂载与卸载主区应用；切换提示模式不应让先前聚焦的按钮丢失焦点。
  await js('fixture.openWorkspace()');
  const workspace = await js('fixture.workspaceViewport');
  await wait(button(workspace));
  const workspaceView = await mountChild(workspace);
  assert.equal(await js(`document.activeElement === ${button(command)}`), true);
  assert.match(await js(`${button(command)}.title`), /^快捷命令/);
  await wait(`!${tip}`);
  assert.ok(workspaceView.getVisible());
  unmountChild(workspaceView);
  const returnToHub = `[...document.querySelectorAll('main button')].find(el => el.textContent.trim() === '返回工坊')`;
  await js(`${returnToHub}.click()`);
  await wait(`!${button(workspace)}`);
  await focusCommand();
  await wait(commandTip);

  await js('fixture.openMemberBlogs()');
  const blog = '[aria-label="博客阅读区"]';
  await wait(button(blog));
  const blogView = await mountChild(blog);
  await wait(`${button(command)}.title.startsWith('快捷命令')`);
  assert.ok(blogView.getVisible());
  const latest = `[...document.querySelectorAll('[aria-label="博客视图"] button')].find(el => el.textContent.trim() === '最新动态')`;
  await wait(latest);
  await js(`${latest}.click()`);
  await wait(`!${button(blog)}`);
  unmountChild(blogView);
  await focusCommand();
  await wait(commandTip);
  for (const [stage, title] of [['available', '发现 Orbit 新版本 v0.2.11'], ['downloaded', 'Orbit v0.2.11 已就绪']]) {
    await js(`fixture.notifyUpdate({ stage: '${stage}', available: true, checked: true, currentVersion: '0.2.9', latestVersion: 'v0.2.11', canAutoInstall: false })`);
    await wait(`document.body.textContent.includes(${JSON.stringify(title)})`);
    assert.equal(await js(`document.body.textContent.includes('vv0.2.11')`), false);
  }
  console.log('通过：折叠侧栏的提示随原生视图切换，普通页保留悬停和键盘焦点提示。');
  console.log('通过：侧栏更新按钮与进度提示在三种宽度下均未溢出，收起后显示更新入口。');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
