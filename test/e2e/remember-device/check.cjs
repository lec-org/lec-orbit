const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false, offscreen: true } });
  const url = process.argv.at(-1);
  const origin = new URL(url).origin;
  win.webContents.session.webRequest.onBeforeRequest(({ url: requestUrl }, callback) => {
    callback({ cancel: new URL(requestUrl).origin !== origin });
  });
  const js = code => win.webContents.executeJavaScript(code);
  const login = "[...document.querySelectorAll('[role=dialog]:not([hidden])')].find(node => node.textContent.includes('登录 Orbit'))";
  const checkbox = `(${login})?.querySelector('[role=checkbox]')`;
  const password = `(${login})?.querySelector('input[type=password]')`;
  const content = `(${login})?.textContent`;
  async function wait(condition) {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (await js(`Boolean(${condition})`)) return;
      await delay(25);
    }
    throw new Error(`设备登录状态未就绪: ${condition}`);
  }
  async function click(label, scope = login) {
    const target = `[...(${scope}).querySelectorAll('button,[role=menuitem]')].find(button => (button.textContent.trim() === ${JSON.stringify(label)} || button.getAttribute("aria-label") === ${JSON.stringify(label)}))`;
    await wait(`(${scope}) && (${target}) && !(${target}).disabled`);
    await js(`(${target}).click()`);
  }
  /** 普通输入框按提示定位，TOTP 分格共用一项原生验证码输入。 */
  async function fill(placeholder, value) {
    const selector = placeholder === '6 位 TOTP 验证码'
      ? 'input[autocomplete=one-time-code]'
      : `input[placeholder=${JSON.stringify(placeholder)}]`;
    await js(`{
      const field = (${login}).querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }`);
  }

  await win.loadURL(url);
  await wait('window.fixture?.finishConfig');
  assert.equal(await js(`Boolean(${password})`), false);
  await js('fixture.finishConfig()');
  await wait(`${content}?.includes('正在恢复登录…')`);
  assert.equal(await js(`Boolean(${password})`), false);

  await js("fixture.emit({ restoreStatus: 'unavailable' })");
  await wait(`${content}?.includes('已保存的登录仍会保留')`);
  await click('重新登录');
  await wait(password);
  assert.equal(await js('fixture.state().restoreStatus'), 'unavailable');
  assert.equal(await js('fixture.restore.length'), 0);
  await click('关闭');
  await wait(`!(${login})`);
  await click('登录 LecSSO', 'document.querySelector("aside")');
  await click('重试');
  await wait('fixture.restore.length === 1');
  await wait(`${content}?.includes('正在恢复登录…')`);
  await js("fixture.restore[0]({ restoreStatus: 'unavailable' })");
  await wait(`${content}?.includes('已保存的登录仍会保留')`);
  await js("window.dispatchEvent(new Event('online'))");
  await wait('fixture.restore.length === 2');
  await js("fixture.restore[1]({ restoreStatus: 'ended' })");
  await wait(`${content}?.includes('此设备的登录已失效，请重新登录。') && ${password}`);
  await js("fixture.emit({ restoreStatus: 'invalid' })");
  await wait(`${content}?.includes('此设备的登录已失效，请重新登录。') && ${password}`);

  await js("fixture.emit({ restoreStatus: 'legacy-unreadable' })");
  await wait(`${content}?.includes('暂时无法读取之前保存的登录。')`);
  assert.equal(await js(`Boolean(${password})`), false);
  await click('重新登录');
  await wait(checkbox);
  assert.equal(await js(`(${checkbox}).getAttribute('aria-label') || (${checkbox}).closest('label')?.textContent.trim()`), '记住这台设备');
  assert.equal(await js(`(${checkbox}).getAttribute('aria-checked') === 'true'`), false);
  await js(`(${checkbox}).click()`);
  await click('关闭');
  await wait(`!(${login})`);
  await click('登录 LecSSO', 'document.querySelector("aside")');
  await click('重新登录');
  await wait(checkbox);
  assert.equal(await js(`(${checkbox}).getAttribute('aria-checked') === 'true'`), false);
  await js('fixture.emit({ canRememberDevice: false })');
  await wait(`${password} && !(${checkbox})`);
  await js('fixture.emit()');
  await wait(checkbox);

  await fill('用户名或邮箱', 'incorrect-password');
  await fill('输入密码', 'test-password');
  await click('登录');
  await wait('fixture.password.length === 1');
  assert.equal(await js('fixture.password[0].rememberDevice'), false);

  for (const [label, target] of [
    ['GitHub', { provider: 'github' }], ['飞书', { provider: 'feishu' }],
    ['浏览器注册', { firstScreen: 'register' }],
  ]) {
    const index = await js('fixture.external.length');
    await js(`(${checkbox}).click()`);
    await click(label);
    await wait(`fixture.external.length === ${index + 1}`);
    assert.deepEqual(await js(`fixture.external[${index}]`), { ...target, rememberDevice: index % 2 === 0 });
    if (label === 'GitHub') {
      await click('复制链接');
      assert.deepEqual(await js('fixture.copies'), ['https://example.invalid/orbit-login']);
    }
    await click('取消');
  }

  await fill('用户名或邮箱', 'device-test');
  await click('登录');
  await wait(`${content}?.includes('验证并完成登录')`);
  assert.equal(await js('fixture.password[1].rememberDevice'), true);
  assert.equal(await js(`Boolean(${checkbox})`), false);
  await click('改用备用码');
  await fill('输入备用恢复码', 'RECOVERY-CODE');
  await click('改用 TOTP 动态码');
  assert.equal(await js(`(${login}).querySelector('input[autocomplete=one-time-code]').value`), '');
  await fill('6 位 TOTP 验证码', '123456');
  await click('验证并完成登录');
  await wait("!document.querySelector('[role=dialog]:not([hidden])') && document.body.textContent.includes('已记住这台设备。')");
  assert.deepEqual(await js('fixture.mfa[0]'), { method: 'totp', code: '123456' });

  await click('orbit-test 的账号菜单', 'document.querySelector("aside")');
  const profile = "document.querySelector('[aria-label=个人信息卡]')";
  await click('退出登录', profile);
  await wait(`${content}?.includes('已退出 Orbit。未能撤销此设备的登录')`);
  await click('管理设备登录');
  assert.equal(await js('fixture.opened'), 1);
  assert.equal(await js('fixture.state().authenticated'), false);

  await js("fixture.nextSignOut = 'local-clear-failed'; fixture.authenticated()");
  await wait(`!(${login})`);
  await click('orbit-test 的账号菜单', 'document.querySelector("aside")');
  await click('设置', profile);
  await click('退出登录', 'document.querySelector("main")');
  await wait(`${content}?.includes('未能清除本机保存的登录。')`);
  assert.equal(await js('fixture.state().authenticated'), false);
  assert.equal(await js(`${content}?.includes('管理设备登录')`), false);

  await js("fixture.nextSignOut = 'local-clear-and-device-revoke-failed'; fixture.authenticated()");
  await wait(`!(${login})`);
  await click('退出登录', 'document.querySelector("main")');
  await wait(`${content}?.includes('未能清除本机保存的登录。') && ${content}?.includes('已退出 Orbit。未能撤销此设备的登录')`);
  await click('管理设备登录');
  assert.equal(await js('fixture.opened'), 2);
  assert.equal(await js('fixture.state().authenticated'), false);
  assert.equal(await js("document.body.textContent.includes('已退出登录')"), false);

  await js(`(${checkbox}).click()`);
  await click('GitHub');
  await wait('fixture.external.length === 4');
  await js("fixture.authenticated({ notice: 'save-failed' })");
  await wait(`!(${login})`);
  await js("fixture.completeExternal({ notice: 'save-failed' })");
  await wait("document.body.textContent.includes('已登录。未能保存登录状态，退出 Orbit 后需要重新登录。')");
  assert.equal(await js('fixture.state().authenticated'), true);

  await js('fixture.startDelayedSignOut()');
  await js('fixture.emit(); fixture.authenticated(); fixture.finishSignOut()');
  await js('fixture.delayedSignOut');
  assert.equal(await js('fixture.state().authenticated'), true);
  assert.equal(await js("document.body.textContent.includes('已退出登录')"), false);

  // 独立重登验证备用码保留完整字符，不经六位数字输入框裁剪。
  await js('fixture.emit()');
  await wait(password);
  await fill('用户名或邮箱', 'device-test');
  await fill('输入密码', 'test-password');
  await click('登录');
  await click('改用备用码');
  await fill('输入备用恢复码', 'RECOVERY-CODE');
  await click('验证并完成登录');
  await wait('fixture.mfa.length === 2');
  assert.deepEqual(await js('fixture.mfa[1]'), { method: 'backup_code', code: 'RECOVERY-CODE' });
  console.log('设备登录、六位 TOTP 与备用码渲染层验证通过');
  await win.reload();
  await wait('window.fixture?.finishConfig && fixture.mfa.length === 0');
  await js(`fixture.pendingShortcut = 'openCommandPalette'; fixture.finishConfig()`);
  await wait(`${content}?.includes('正在恢复登录…')`);
  assert.equal(await js('!!fixture.shortcutReady'), false);
  await js('fixture.authenticated()');
  await wait(`!(${login}) && document.querySelector('[aria-label="搜索命令或文档"]')`);
  console.log('慢速恢复登录后打开启动时请求的快捷命令');
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
