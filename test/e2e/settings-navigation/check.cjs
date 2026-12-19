const assert = require('node:assert/strict');
const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const { app, BrowserWindow } = require('electron');

if (process.env.LIBGL_ALWAYS_SOFTWARE === '1') app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 480, height: 850, show: false,
    webPreferences: { offscreen: true, backgroundThrottling: false } });
  const wc = win.webContents;
  const js = code => wc.executeJavaScript(code);
  const errors = [];
  wc.on('console-message', details => { if (details.level === 'error') errors.push(details.message); });
  wc.debugger.attach('1.3');
  async function key(name, number, modifiers = 0) {
    for (const type of ['keyDown', 'keyUp']) await wc.debugger.sendCommand('Input.dispatchKeyEvent',
      { type, key: name, code: name, windowsVirtualKeyCode: number, modifiers });
  }
  const clickShortcut = label => clickElement(`panel().querySelector('button[aria-label="${label}"]')`);
  async function clickElement(target) {
    const rect = await js(`(${target}).getBoundingClientRect().toJSON()`);
    for (const type of ['mousePressed', 'mouseReleased']) await wc.debugger.sendCommand('Input.dispatchMouseEvent',
      { type, button: 'left', clickCount: 1, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
  }
  async function wait(code) {
    for (let i = 0; i < 150; i++) {
      if (await js(code)) return;
      await pause(50);
    }
    throw Error(`Timed out: ${code}\n${errors.join('\n')}\n${await js('document.body.innerText')}`);
  }
  async function capture(name) {
    if (!process.env.ORBIT_UI_CAPTURE_DIR) return;
    await pause(350);
    const image = await wc.capturePage();
    await writeFile(path.join(process.env.ORBIT_UI_CAPTURE_DIR, `settings-${name}.png`), image.toPNG());
  }
  await win.loadURL(process.argv.at(-1));
  await wait(`document.querySelector('[role="tablist"][aria-label="设置分类"]') && typeof window.fixture?.navigate === 'function'`);
  await js(`window.tabs = () => [...document.querySelectorAll('[aria-label="设置分类"] [role="tab"]')];
    window.panel = () => document.querySelector('main [role="tabpanel"]:not([hidden])');
    window.shown = id => panel()?.id === 'settings-panel-' + id;
    window.choose = id => document.getElementById('settings-tab-' + id).click();
    window.btn = label => [...document.querySelectorAll('button')].find(b => b.offsetWidth && b.textContent === label);
    window.shortcut = (verb, alternate = false) => panel().querySelector(
      '[aria-label="' + verb + '呼出/隐藏主界面' + (alternate ? '备用' : '') + '快捷键"]');
    window.bot = () => document.querySelector('input[aria-label="Bot 名称"]');
    window.fill = (input, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }; void 0`);
  const groups = [
    ['account', '账号与安全', ['更换头像', '修改密码', '第三方账号绑定', '账户安全中心']],
    ['appearance', '外观与桌面', ['界面主题', '窗口底板', '底板柔缓流动', '程序坞（Dock）', '狂热打卡符文火焰', '开机自动启动', '最小化到托盘']],
    ['reminders', '悬浮球与提醒', ['桌面打卡悬浮球', '饮水提醒', '久坐提醒', '每日饮水目标', '专注日程提醒']],
    ['pet', '桌宠与推送 Bot', ['启用桌面推送桌宠', '快速投喂', '导入形象包', '新建 Bot', 'Skill 接入']],
    ['storage', '快捷键与存储', ['全局快捷键', '清理缓存', '更新日志', '检查更新']],
  ];
  await wait(`shown('account') && !!btn('账户安全中心')`);
  assert.equal(await js('fixture.botReads'), 0);
  assert.deepEqual(await js(`tabs().map(t => t.ariaLabel)`), groups.map(g => g[1]));
  await js(`tabs()[0].focus()`);
  for (const [name, num, index] of [['ArrowLeft', 37, 4], ['ArrowRight', 39, 0], ['End', 35, 4], ['Home', 36, 0]]) {
    await key(name, num);
    await wait(`document.activeElement === tabs()[${index}] && shown('${groups[index][0]}')`);
  }
  await key('Tab', 9);
  await wait('document.activeElement === panel()');
  for (const [width, theme] of [[480, 'dark'], [1200, 'light']]) {
    win.setContentSize(width, 850);
    await js(`fixture.theme('${theme}')`);
    await wait(`Math.abs(innerWidth - ${width}) <= 2 && document.documentElement.dataset.theme === '${theme}'`);
    for (const [id, label, labels] of groups) {
      await js(`choose('${id}')`);
      await wait(`shown('${id}') && ${JSON.stringify(labels)}.every(text => panel().innerText.includes(text))`);
      assert.equal(await js(`tabs().filter(t => t.tabIndex === 0 && t.ariaSelected === 'true' &&
        t.getAttribute('aria-controls') === panel().id && panel().getAttribute('aria-labelledby') === t.id).length`), 1);
      assert.equal(await js(`document.querySelectorAll('main [role="tabpanel"]:not([hidden])').length`), 1);
      assert.equal(await js(`document.body.textContent.includes('工作室邀请码')`), false);
      if (id === 'storage' && width === 480) {
        await capture('480-dark-shortcuts-empty');
        await clickShortcut('设置呼出/隐藏主界面快捷键');
        await wait(`fixture.recording.at(-1) === true`);
        await clickShortcut('设置打开快捷命令快捷键');
        assert.equal(await js(`document.activeElement?.ariaLabel`), '取消录制打开快捷命令快捷键');
        await clickShortcut('设置呼出/隐藏主界面快捷键');
        await wait(`document.activeElement === shortcut('取消录制')`);
        await key('PageDown', 34, 15); // Ctrl + Alt + Shift + Meta，覆盖窄窗中的长组合。
        await wait(`!!shortcut('设置', true)`);
        await clickShortcut('设置呼出/隐藏主界面备用快捷键');
        await wait(`fixture.recording.at(-1) === true`);
        await capture('480-dark-shortcuts-recording');
        await key('F8', 119);
        await wait(`!!shortcut('重设', true) && fixture.recording.at(-1) === false`);
        assert.deepEqual(await js('fixture.shortcuts'), [
          ['toggleMainWindow', 'Ctrl+Alt+Shift+Super+PageDown'], ['toggleMainWindow', 'F8', 'alternate'],
        ]);
      }
      await capture(`${width}-${theme}-${id}`);
      assert.equal(await js(`tabs().every(t => t.offsetWidth && t.getBoundingClientRect().right <= innerWidth &&
        t.scrollWidth <= t.clientWidth + 1) && panel().scrollWidth <= panel().clientWidth + 1`), true, `${width} ${label} overflow`);
      assert.equal(await js(`(() => {
        const p = panel(), bounds = p.getBoundingClientRect();
        const controls = [...p.querySelectorAll('button, input, summary')].filter(el => el.offsetWidth > 1);
        p.scrollTop = p.scrollHeight;
        const reachable = controls.length > 0 && controls.every(el => {
          const rect = el.getBoundingClientRect();
          return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 && rect.bottom <= bounds.bottom + 1;
        });
        p.scrollTop = 0;
        return reachable;
      })()`), true, `${width} ${label} controls are clipped`);
    }
    console.log(`PASS ${width}px ${theme}: five reachable categories without horizontal overflow`);
  }
  assert.deepEqual(await js('fixture.invites'), []);
  for (const target of ['pet', 'account']) {
    await js(`btn('更新日志').click()`);
    await wait(`!!document.querySelector('[title*="点击查看工作室名片"]')`);
    await js(`document.querySelector('[title*="点击查看工作室名片"]').click()`);
    await wait(`!!btn('去设置页管理绑定')`);
    assert.equal(await js(`!!document.querySelector('[role="dialog"]')`), true);
    if (target === 'pet') {
      await capture('contributor');
      await js(`fixture.navigate('settings')`);
    } else {
      await js(`btn('去设置页管理绑定').click()`);
    }
    await wait(`shown('${target}') && !document.querySelector('[role="dialog"]')`);
    await js(`choose('storage')`);
    await wait(`shown('storage') && !!btn('更新日志')`);
    assert.equal(await js(`!!document.querySelector('[role="dialog"]')`), false, `changelog reopened after ${target}`);
  }
  console.log('PASS nested contributor profile → pet / account → storage without lingering or reopened dialogs');
  await clickShortcut('清除呼出/隐藏主界面快捷键');
  await wait(`!!shortcut('设置') && !!shortcut('重设', true)`);
  await capture('1200-light-shortcuts-alternate');
  await clickShortcut('清除呼出/隐藏主界面备用快捷键');
  await wait(`!!shortcut('设置') && !shortcut('清除', true) && !shortcut('设置', true)`);
  assert.deepEqual(await js('fixture.shortcuts.slice(-2)'), [['toggleMainWindow', ''], ['toggleMainWindow', '', 'alternate']]);
  console.log('PASS primary and alternate shortcuts: keyboard recording, independent clearing, narrow and wide layouts');
  await js(`shortcut('设置').click()`);
  await wait(`fixture.recording.at(-1) === true`);
  await js(`fixture.navigate('settings')`);
  await wait(`shown('pet') && fixture.recording.at(-1) === false`);
  await js(`fill(bot(), '待完成的助手'); choose('appearance')`);
  await wait(`shown('appearance')`);
  await js(`fixture.navigate('settings')`);
  await wait(`shown('pet') && bot()?.value === '待完成的助手' && !btn('新建 Bot').disabled`);
  await js(`btn('新建 Bot').click()`);
  await wait(`typeof fixture.finishBot === 'function'`);
  await js(`choose('storage')`);
  await wait(`shown('storage')`);
  await js('fixture.finishBot()');
  await wait(`fixture.botReads === 2`);
  assert.equal(await js(`document.body.textContent.includes('fixture-once-only')`), false);
  await js(`choose('pet')`);
  await wait(`document.body.innerText.includes('fixture-once-only')`);
  await js(`fixture.signIn('B', 'member')`);
  await wait(`!document.body.textContent.includes('fixture-once-only') && bot()?.value === ''`);
  await js('fixture.settings()');
  await wait(`shown('account') && !!btn('账户安全中心')`);
  await js(`btn('账户安全中心').click()`);
  assert.equal(await js(`fixture.external[0].endsWith('/account/security')`), true);
  console.log('PASS keyboard navigation, shortcut release, pet deep link, draft, delayed token, switch account, general settings');

  await js(`btn('前往管理中心').click()`);
  const members = `[...document.querySelectorAll('main [role="button"], main button')]
    .find(el => el.offsetWidth && el.innerText.includes('成员与准入'))`;
  await wait(`Boolean(${members}) && !document.querySelector('[aria-label="搜索正式成员"]')`);
  await js(`${members}.click()`);
  await wait(`!!document.querySelector('[aria-label="搜索正式成员"]')`);
  const noInvite = `!document.body.textContent.includes('工作室邀请码') && !document.querySelector('main summary')`;
  assert.equal(await js(noInvite), true);
  assert.deepEqual(await js('fixture.invites'), []);
  await capture('member-no-access');
  await js(`fixture.denied = true; fixture.signIn('C', 'captain')`);
  await wait(`fixture.invites.includes('C')`);
  await capture('captain-denied');
  assert.equal(await js(noInvite), true);
  await js(`fixture.denied = false; fixture.signIn('D', 'captain')`);
  await wait(`document.querySelector('main summary')?.textContent === '工作室邀请码'`);
  await js(`document.querySelector('main summary').click()`);
  await wait(`document.body.innerText.includes('TEST-D') && !!btn('生成邀请码并复制注册链接')`);
  await capture('captain-granted');
  await js(`fixture.signIn('E', 'captain')`);
  await wait(`fixture.invites.includes('E') && !!document.querySelector('main summary')`);
  assert.equal(await js(`document.body.textContent.includes('TEST-D')`), false);
  await js(`document.querySelector('main summary').click()`);
  await wait(`document.body.innerText.includes('TEST-E')`);
  await js(`fixture.denied = true; btn('刷新列表').click()`);
  await wait(`fixture.invites.length === 4 && ${noInvite}`);
  await js(`fixture.navigate('settings')`);
  await wait(`shown('pet')`);
  assert.deepEqual(errors, []);
  console.log('PASS settings → members: role guard, actual refusal, authorized disclosure, subject isolation and loss of permission');
  const search = `document.querySelector('[aria-label="搜索命令或文档"]')`;
  for (const [index, title] of ['会议记录', '开发手册'].entries()) {
    await js(`fixture.trigger('openCommandPalette')`);
    await wait(`!!${search}`);
    await js(`fill(${search}, '${title}')`);
    const target = `[...document.querySelectorAll('[role=option]')].find(o => o.textContent === '${title}' && o.offsetWidth)`;
    await wait(`!!(${target}) && document.activeElement === ${search}`);
    if (index === 0) await key('Enter', 13);
    else await clickElement(target);
    await wait(`!${search} && fixture.navigations.length === ${index + 1}`);
  }
  assert.deepEqual(await js('fixture.navigations'), ['https://doc.lecspace.top/wiki/D0cPage002', 'https://doc.lecspace.top/wiki/AbC123xYz9']);
  await js(`fixture.trigger('openSettings')`);
  await wait(`shown('account')`);
  assert.deepEqual(errors, []);
  console.log('PASS global shortcuts open commands and settings; Enter and mouse navigate to different recent documents');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
