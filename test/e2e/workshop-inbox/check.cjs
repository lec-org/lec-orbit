const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1120, height: 860, webPreferences: { backgroundThrottling: false, offscreen: true } });
  const url = process.argv.at(-1);
  win.webContents.session.webRequest.onBeforeRequest(({ url: target }, done) => {
    done({ cancel: /^https?:/.test(target) && new URL(target).origin !== new URL(url).origin });
  });
  const js = (code) => win.webContents.executeJavaScript(code);
  const wait = async (code) => {
    for (let i = 0; i < 140; i++) {
      if (await js(code)) return;
      await delay(50);
    }
    throw Error('等待超时 ' + code + '\n' + await js('document.body.innerText'));
  };
  const click = async (label) => {
    const button = `[...document.querySelectorAll('button')].find(el => el.innerText.trim() === ${JSON.stringify(label)})`;
    await wait(`Boolean(${button})`);
    await js(`${button}.click()`);
  };
  // 定向向隐藏窗口注入 Chromium 键盘事件，避免操作系统前台焦点切换时丢键。
  const debuggerClient = win.webContents.debugger;
  debuggerClient.attach('1.3');
  await win.loadURL(url);
  await wait("document.querySelectorAll('[data-chart-live-region]').length === 2");
  await wait("document.querySelectorAll('svg[aria-roledescription=chart]').length === 2");
  // 模态框挂载后会恢复初始焦点，等焦点进入弹窗后再操作图表。
  await wait("document.querySelector('[role=dialog]')?.contains(document.activeElement)");
  await js("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
  // 真实方向键应触发两张图的读数播报；另断言高于饱和阈值时仍展示原始局数。
  for (const index of [0, 1]) {
    await js("document.querySelectorAll('svg[aria-roledescription=chart]')[" + index + "].focus()");
    await wait("document.activeElement === document.querySelectorAll('svg[aria-roledescription=chart]')[" + index + "]");
    await debuggerClient.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    await debuggerClient.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    await wait("document.querySelectorAll('[data-chart-live-region]')[" + index + "].textContent.includes('12')");
  }
  await js("[...document.querySelectorAll('button')].filter(el => el.innerText === '数据表').forEach(el => el.click())");
  await wait("document.querySelectorAll('tbody tr').length === 49");
  assert.equal(await js("document.querySelector('tbody').innerText.includes('缺测')"), true);
  assert.equal(await js("document.querySelectorAll('[role=radio]').length >= 5"), true);
  assert.equal(await js('fixture.gl'), 0);
  await click('关闭');
  await wait("document.body.innerText.includes('工作室公告')");
  await js("[...document.querySelectorAll('button')].find(el => el.innerText.includes('工作室公告')).click()");
  await click('撤回');
  await wait("document.querySelector('[role=alertdialog]')?.innerText.includes('撤回后，所有成员都将看不到这条公告。此操作无法撤销。')");
  await click('取消');
  assert.deepEqual(await js('fixture.withdrawals'), []);
  await click('编辑');
  await wait("document.querySelector('[contenteditable]')?.innerText === '公告正文'");
  await js(`const editor = document.querySelector('[contenteditable]');
    editor.focus(); const range = document.createRange();
    range.selectNodeContents(editor.querySelector('p')); getSelection().removeAllRanges(); getSelection().addRange(range);
    document.querySelector('button[aria-label="插入链接"]').click();`);
  const input = "document.querySelector('input[placeholder^=\"https://\"]')";
  await wait(`Boolean(${input})`);
  await click('插入链接');
  await wait("document.body.innerText.includes('请输入链接地址')");
  await js(`${input}.focus()`);
  await win.webContents.insertText('https://example.com');
  await click('插入链接');
  await wait("document.querySelector('[contenteditable] a')?.textContent === '公告正文'");
  assert.equal(await js("document.querySelector('[contenteditable] a').href"), 'https://example.com/');
  await click('取消');
  await click('撤回');
  const slider = "document.querySelector('[role=slider][aria-label=滑动以撤回公告]')";
  await wait(slider + "?.offsetWidth > 0");
  const key = (type, code, vk) => debuggerClient.sendCommand('Input.dispatchKeyEvent', { type, key: code, code, windowsVirtualKeyCode: vk });
  await wait('fixture.overlays() === 1');
  await js(slider + ".focus()");
  await key('keyDown', 'ArrowRight', 39);
  assert.deepEqual(await js('fixture.withdrawals'), []);
  await key('keyDown', 'End', 35);
  await key('keyUp', 'End', 35);
  await wait(slider + "?.getAttribute('aria-valuetext') === '执行中…'");
  await key('keyDown', 'End', 35);
  await key('keyDown', 'Escape', 27);
  assert.deepEqual(await js('fixture.withdrawals'), ['ann']);
  assert.equal(await js('fixture.overlays()'), 1);
  await js('fixture.finishWithdrawal(false)');
  await wait(slider + "?.getAttribute('aria-valuenow') === '0' && document.querySelector('[role=alertdialog] [role=alert]')?.innerText === '网络暂时不可用'");
  // 错误提示先出现，待实际旋钮回到起点再发起下一次确认。
  await wait("Math.abs(parseFloat(document.querySelector('[data-glass-slide=thumb]').style.translate)) < 1");
  await js(slider + ".focus()");
  await key('keyDown', 'Enter', 13);
  await wait('fixture.withdrawals.length === 2');
  await key('keyUp', 'Enter', 13);
  await js('fixture.finishWithdrawal(true)');
  await wait(slider + "?.getAttribute('aria-valuetext') === '已完成'");
  await wait("!document.querySelector('[role=alertdialog]') && fixture.overlays() === 0");
  assert.deepEqual(await js('fixture.withdrawals'), ['ann', 'ann']);
  console.log('工坊 SVG 图表、49 行等价数据表、评分、公告选区插链接和撤回确认通过。');
  app.exit(0);
}).catch((error) => { console.error(error); app.exit(1); });
