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
  async function sendKey(type, name, number, modifiers = 0, code = name) {
    const input = { type, key: name, code, windowsVirtualKeyCode: number, modifiers };
    if (name === ' ' && type === 'keyDown') input.text = ' ';
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', input);
  }
  async function key(...args) {
    for (const type of ['keyDown', 'keyUp']) await sendKey(type, ...args);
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
  async function checkShortcuts() {
    const ctrl = 2; // CDP: Alt=1, Ctrl=2, Meta=4, Shift=8
    await js(`window.shortcutRow = panel().querySelector('[aria-labelledby="shortcut-toggleMainWindow"]');
      window.recorder = () => shortcutRow.querySelector('button');
      window.shortcutValue = () => shortcutRow.querySelector('[role="status"]').textContent;
      window.shortcutIssue = () => shortcutRow.querySelector('[role="alert"]')?.textContent;
      recorder().focus()`);
    await key(' ', 32, 0, 'Space');
    await wait(`fixture.recording.at(-1) && document.activeElement === recorder()`);
    await key(' ', 32, 0, 'Space');
    await wait(`fixture.recording.at(-1) && shortcutIssue()?.includes('请搭配')`);
    await key('Escape', 27);
    await wait(`!fixture.recording.at(-1) && shortcutValue() === '未设置' && !shortcutIssue()`);

    await js('recorder().click()');
    await sendKey('keyDown', 'Control', 17, ctrl, 'ControlLeft');
    await sendKey('keyDown', ' ', 32, ctrl, 'Space');
    await wait(`shortcutValue() === 'Ctrl+Space' && fixture.recording.at(-1)`);
    await sendKey('keyUp', 'Control', 17, 0, 'ControlLeft');
    await wait(`!fixture.recording.at(-1) && shortcutValue() === 'Ctrl+Space'`);
    await sendKey('keyUp', ' ', 32, 0, 'Space');
    assert.equal(await js('fixture.recording.at(-1)'), false, 'Space keyup restarted recording');
    await js('recorder().click()');
    await key('F8', 119);
    await wait(`!fixture.recording.at(-1) && shortcutValue() === 'F8'`);
    await js('recorder().click()');
    await sendKey('keyDown', 'Control', 17, ctrl, 'ControlLeft');
    await sendKey('keyDown', 'k', 75, ctrl, 'KeyK');
    await wait(`shortcutValue() === 'Ctrl+K' && !shortcutIssue() && !fixture.paletteOpen`);
    await sendKey('keyUp', 'k', 75, ctrl, 'KeyK');
    await wait(`shortcutIssue()?.includes('快捷命令') && !fixture.paletteOpen`);
    await sendKey('keyDown', 'k', 75, ctrl, 'KeyK');
    await sendKey('keyDown', 'v', 86, ctrl, 'KeyV');
    await wait(`shortcutValue() === 'Ctrl+K+V' && !shortcutIssue() && !fixture.paletteOpen`);
    assert.deepEqual(await js('fixture.shortcuts'), [['toggleMainWindow', 'Ctrl+Space'], ['toggleMainWindow', 'F8']]);
    await capture('480-dark-ctrl-k-v');
    await sendKey('keyUp', 'k', 75, ctrl, 'KeyK');
    await wait(`!fixture.recording.at(-1) && shortcutValue() === 'Ctrl+K+V'`);
    await sendKey('keyUp', 'v', 86, ctrl, 'KeyV');
    await sendKey('keyUp', 'Control', 17, 0, 'ControlLeft');

    await js(`fixture.shortcutError = '快捷键已被占用'; recorder().click()`);
    const longest = [['W', 87, 15, 'KeyW'], ['M', 77, 15, 'KeyM'], ['8', 56, 15, 'Digit8']];
    for (const args of longest) await sendKey('keyDown', ...args);
    await wait(`shortcutValue() === 'Ctrl+Alt+Shift+Super+W+M+8'`);
    assert.equal(await js(`panel().scrollWidth <= panel().clientWidth + 1 &&
      [...shortcutRow.querySelectorAll('button, [role="status"], kbd')].every(el => {
        const rect = el.getBoundingClientRect(), row = shortcutRow.getBoundingClientRect();
        return el.scrollWidth <= el.clientWidth + 1 && rect.left >= row.left - 1 && rect.right <= row.right + 1;
      })`), true, '480px shortcut preview or controls clipped');
    for (const args of longest) await sendKey('keyUp', ...args);
    await wait(`shortcutIssue() === '快捷键已被占用' && shortcutValue() === 'Ctrl+K+V'`);
    assert.deepEqual(await js('fixture.shortcuts'), [
      ['toggleMainWindow', 'Ctrl+Space'], ['toggleMainWindow', 'F8'],
      ['toggleMainWindow', 'Ctrl+K+V'], ['toggleMainWindow', 'Ctrl+Alt+Shift+Super+W+M+8'],
    ]);
    assert.deepEqual(await js('fixture.recording'), Array(5).fill([true, false]).flat());
    await js(`fixture.shortcutError = ''; shortcutRow.querySelector('[aria-label^="清除"]').click()`);
    await wait(`shortcutValue() === '未设置' && !shortcutIssue()`);
    console.log('PASS 480px shortcuts: Space/Esc, Ctrl+Space, F8, Ctrl+K conflict → Ctrl+K+V on release, no palette, long chord fits, failed save preserves value');
  }
  await win.loadURL(process.argv.at(-1));
  await wait(`document.querySelector('[role="tablist"][aria-label="设置分类"]') && typeof window.fixture?.navigate === 'function'`);
  await js(`window.tabs = () => [...document.querySelectorAll('[aria-label="设置分类"] [role="tab"]')];
    window.panel = () => document.querySelector('main [role="tabpanel"]:not([hidden])');
    window.shown = id => panel()?.id === 'settings-panel-' + id;
    window.choose = id => document.getElementById('settings-tab-' + id).click();
    window.btn = label => [...document.querySelectorAll('button')].find(b => b.offsetWidth && b.textContent === label);
    window.bot = () => document.querySelector('input[aria-label="Bot 名称"]');
    window.fill = (input, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }; void 0`);
  const groups = [
    ['account', '账号与安全', ['更换头像', '修改密码', '第三方账号绑定', '账户安全中心']],
    ['appearance', '外观与桌面', ['界面主题', '跟随系统', '窗口底板', '底板流动效果', '程序坞（Dock）', '图标大小', '悬停放大', '狂热打卡符文火焰', '开机自动启动', '最小化到托盘']],
    ['reminders', '悬浮球与提醒', ['专注日程提醒']],
    ['extensions', '扩展管理', ['测试扩展', '打开', '权限', '卸载']],
    ['pet', '桌宠与推送 Bot', ['桌宠成长档案', '小饼干暂不可用', '新建 Bot', '推送 Bot']],
    ['storage', '快捷键与存储', ['全局快捷键', '清理缓存', '更新日志', '检查更新']],
  ];
  await wait(`shown('account') && !!btn('账户安全中心')`);
  assert.equal(await js('fixture.botReads'), 0);
  assert.deepEqual(await js(`tabs().map(t => t.ariaLabel)`), groups.map(g => g[1]));
  await js(`tabs()[0].focus()`);
  for (const [name, num, index] of [['ArrowLeft', 37, 5], ['ArrowRight', 39, 0], ['End', 35, 5], ['Home', 36, 0]]) {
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
      if (id === 'pet') assert.equal(await js(`btn('小饼干暂不可用').disabled`), true);
      assert.equal(await js(`tabs().filter(t => t.tabIndex === 0 && t.ariaSelected === 'true' &&
        t.getAttribute('aria-controls') === panel().id && panel().getAttribute('aria-labelledby') === t.id).length`), 1);
      assert.equal(await js(`document.querySelectorAll('main [role="tabpanel"]:not([hidden])').length`), 1);
      assert.equal(await js(`document.body.textContent.includes('工作室邀请码')`), false);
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
    if (width === 480) await checkShortcuts();
    console.log(`PASS ${width}px ${theme}: six reachable categories without horizontal overflow`);
  }
  assert.deepEqual(await js('fixture.invites'), []);
  for (const target of ['pet', 'account']) {
    await js(`btn('更新日志').click()`);
    await wait(`!!document.querySelector('[title*="点击查看工作室名片"]')`);
    await js(`document.querySelector('[title*="点击查看工作室名片"]').click()`);
    await wait(`!!btn('管理账号绑定')`);
    assert.equal(await js(`!!document.querySelector('[role="dialog"]')`), true);
    if (target === 'pet') {
      await capture('contributor');
      await js(`fixture.navigate('pet')`);
    } else {
      await js(`btn('管理账号绑定').click()`);
    }
    await wait(`shown('${target}') && !document.querySelector('[role="dialog"]')`);
    await js(`choose('storage')`);
    await wait(`shown('storage') && !!btn('更新日志')`);
    assert.equal(await js(`!!document.querySelector('[role="dialog"]')`), false, `changelog reopened after ${target}`);
  }
  console.log('PASS nested contributor profile → pet / account → storage without lingering or reopened dialogs');
  await js(`panel().querySelector('[aria-label="设置呼出/隐藏主界面快捷键"]').click()`);
  await wait(`fixture.recording.at(-1) === true`);
  await js(`fixture.navigate('pet')`);
  await wait(`shown('pet') && fixture.recording.at(-1) === false`);
  await js(`(async () => {
    const { orbitServerApi: api } = await import('/src/services/orbitServerApi.ts');
    const { OrbitHttpError } = await import('/src/services/dutySync.ts');
    const profile = await api.getPetProfile();
    fixture.feeds = [];
    fixture.price = 121;
    api.getPetProfile = async () => ({ ...profile, foods: [{ id: 'snack', costCoins: fixture.price }] });
    api.feedPet = async (...args) => {
      fixture.feeds.push(args);
      if (args[2] !== fixture.price) throw new OrbitHttpError('price changed', 412);
      return { reaction: { mood: 'happy', speech: '谢谢' } };
    };
    window.dispatchEvent(new Event('orbit:wallet-changed'));
  })()`);
  await wait(`btn('投喂小饼干（121 乐币）')?.disabled`);
  await js(`fixture.price = 7; window.dispatchEvent(new Event('orbit:wallet-changed'))`);
  await wait(`btn('投喂小饼干（7 乐币）')?.disabled === false`);
  await js(`fixture.price = 9; btn('投喂小饼干（7 乐币）').click()`);
  await wait(`btn('投喂小饼干（9 乐币）')?.disabled === false`);
  assert.equal(await js('fixture.feeds.length'), 1);
  await js(`btn('投喂小饼干（9 乐币）').click()`);
  await wait('fixture.feeds.length === 2');
  const feeds = await js('fixture.feeds');
  assert.deepEqual(feeds.map(([food, , price]) => [food, price]), [['snack', 7], ['snack', 9]]);
  assert.notEqual(feeds[0][1], feeds[1][1]);
  await js(`fill(bot(), '待完成的助手'); choose('appearance')`);
  await wait(`shown('appearance')`);
  await js(`fixture.navigate('pet')`);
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
  await js(`Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { writeText: async text => { fixture.copied = text; } } }); void 0`);
  for (const [button, feedback] of [
    ['复制令牌', '令牌已复制'],
    ['复制 PowerShell 测试命令', 'PowerShell 测试命令已复制'],
    ['复制 Bash 测试命令', 'Bash 测试命令已复制'],
  ]) {
    await js(`fixture.copied = ''; btn('${button}').click()`);
    await wait(`document.querySelector('[role="dialog"] [role="status"]')?.textContent === '${feedback}'`);
    assert.equal(await js(`fixture.copied.includes('fixture-once-only')`), true);
  }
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
  await js(`fixture.navigate('pet')`);
  await wait(`shown('pet')`);
  assert.deepEqual(errors, []);
  console.log('PASS settings → members: role guard, actual refusal, authorized disclosure, subject isolation and loss of permission');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
