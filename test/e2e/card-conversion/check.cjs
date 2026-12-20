const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

if (process.env.LIBGL_ALWAYS_SOFTWARE === '1') app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false, offscreen: true } });
  const js = code => win.webContents.executeJavaScript(code);
  async function wait(condition) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (await js(`Boolean(${condition})`)) return;
      await delay(25);
    }
    throw new Error(`融拆卡状态未就绪: ${condition}`);
  }

  const draft = { action: 'split', cardId: 'r-card', boost: true };
  const submit = `cardConversion.recovery.submit(${JSON.stringify(draft)})`;
  await win.loadURL(process.argv.at(-1));
  await wait('window.cardConversion?.recovery?.ready');

  // 响应丢失后先查原编号，查不到回执时也要保留待确认记录。
  const beforeSubmit = Date.now();
  await js(`${submit}; ${submit}`);
  await wait('cardConversion.requests.length === 1');
  const first = await js('cardConversion.requests[0]');
  assert.equal(first.method, 'POST');
  const requestKey = first.input.requestKey;
  assert.equal(first.pendingAtSend?.request.requestKey, requestKey);
  const day = 24 * 60 * 60 * 1000;
  assert.ok(first.pendingAtSend.expiresAt >= beforeSubmit + day);
  assert.ok(first.pendingAtSend.expiresAt <= Date.now() + day);
  await js('cardConversion.reject(0)');
  await wait('cardConversion.requests.length === 2');
  const lookup = await js('cardConversion.requests[1]');
  assert.equal(lookup.method, 'GET');
  assert.equal(lookup.scope, 'alice');
  assert.equal(lookup.requestKey, requestKey);
  assert.deepEqual(lookup.pendingAtSend, first.pendingAtSend);
  await js('cardConversion.reject(1, 404)');
  await wait('cardConversion.recovery.missing && !cardConversion.recovery.busy');
  assert.deepEqual(await js("cardConversion.readPending('alice')"), first.pendingAtSend);
  await js(submit);
  assert.equal(await js('cardConversion.requests.length'), 2);

  await js('cardConversion.recovery.retry(); cardConversion.recovery.retry()');
  await wait('cardConversion.requests.length === 3');
  const retry = await js('cardConversion.requests[2]');
  assert.deepEqual(retry, first);
  assert.deepEqual(await js("cardConversion.readPending('alice')"), first.pendingAtSend);
  await js("cardConversion.resolve(2, '补发回执')");
  await wait('cardConversion.settled.length === 1 && !cardConversion.recovery.busy');
  assert.equal(await js("cardConversion.readPending('alice')"), null);
  assert.equal(await js('cardConversion.requests.length'), 3);

  // 查询期间切换账号，旧回执不能覆盖新账号的操作或清除任何本地记录。
  const oldRecord = {
    request: { ...draft, requestKey: 'c75c8bba-62ff-4850-8261-7d94efc69ddd' },
    expiresAt: Date.now() + 60_000,
  };
  await js(`cardConversion.seedPending('bob', ${JSON.stringify(oldRecord)}); cardConversion.switchAccount('bob')`);
  await wait('cardConversion.requests.length === 4');
  assert.equal(await js('cardConversion.requests[3].requestKey'), oldRecord.request.requestKey);
  await js("cardConversion.switchAccount('carol')");
  await wait("cardConversion.scope === 'carol' && cardConversion.recovery.ready");
  await js(submit);
  await wait('cardConversion.requests.length === 5');
  const newRecord = await js("cardConversion.readPending('carol')");
  await js("cardConversion.resolve(3, '旧账号回执')");
  assert.deepEqual(await js('cardConversion.settled'), ['补发回执']);
  assert.deepEqual(await js("cardConversion.readPending('bob')"), oldRecord);
  assert.deepEqual(await js("cardConversion.readPending('carol')"), newRecord);
  await js("cardConversion.resolve(4, '新账号回执')");
  await wait('cardConversion.settled.length === 2 && !cardConversion.recovery.busy');
  assert.deepEqual(await js('cardConversion.settled'), ['补发回执', '新账号回执']);
  assert.equal(await js("cardConversion.readPending('carol')"), null);

  // 过期记录可以继续查回执，但即便直接调用重试也不能发出 POST。
  const expired = {
    request: { ...draft, requestKey: '9cccbd24-8eba-4bff-9c3b-e3726be11c8f' },
    expiresAt: Date.now() - 1,
  };
  await js(`cardConversion.seedPending('dora', ${JSON.stringify(expired)}); cardConversion.switchAccount('dora')`);
  await wait('cardConversion.requests.length === 6');
  assert.equal(await js('cardConversion.requests[5].requestKey'), expired.request.requestKey);
  await js('cardConversion.reject(5, 404)');
  await wait('cardConversion.recovery.expired && cardConversion.recovery.missing && !cardConversion.recovery.busy');
  await js('cardConversion.recovery.retry()');
  assert.equal(await js('cardConversion.requests.length'), 6);
  assert.deepEqual(await js("cardConversion.readPending('dora')"), expired);
  await js('cardConversion.recovery.check()');
  await wait('cardConversion.requests.length === 7');
  const expiredLookup = await js('cardConversion.requests[6]');
  assert.equal(expiredLookup.method, 'GET');
  assert.equal(expiredLookup.requestKey, expired.request.requestKey);
  await js("cardConversion.resolve(6, '过期记录的回执')");
  await wait('cardConversion.settled.length === 3 && !cardConversion.recovery.busy');
  assert.equal(await js("cardConversion.readPending('dora')"), null);

  await js("cardConversion.corruptPending('corrupt'); cardConversion.switchAccount('corrupt')");
  await wait("cardConversion.scope === 'corrupt' && cardConversion.recovery.ready");
  assert.equal(await js("cardConversion.hasPendingData('corrupt')"), false);
  assert.equal(await js('cardConversion.requests.length'), 7);
  await js("cardConversion.blockPendingRead('blocked'); cardConversion.switchAccount('blocked')");
  await wait("cardConversion.scope === 'blocked' && cardConversion.recovery.error.includes('无法读取')");
  await js('cardConversion.recovery.clearError()');
  assert.equal(await js('cardConversion.recovery.ready'), false);
  assert.match(await js('cardConversion.recovery.error'), /无法读取/);
  await js("cardConversion.restoreStorage(); cardConversion.switchAccount('feedback')");
  await wait("cardConversion.scope === 'feedback' && cardConversion.recovery.ready");

  await js(submit);
  for (const [index, status, message] of [[7, 503, '服务暂不可用'], [9, 408, '请求超时']]) {
    await wait(`cardConversion.requests.length === ${index + 1}`);
    await js(`cardConversion.reject(${index}, ${status}, ${JSON.stringify(message)})`);
    await wait(`cardConversion.requests.length === ${index + 2}`);
    await js(`cardConversion.reject(${index + 1}, 404)`);
    await wait('cardConversion.recovery.missing && !cardConversion.recovery.busy');
    assert.equal(await js('cardConversion.recovery.error'), message);
    assert.ok(await js("cardConversion.readPending('feedback')"));
    await js('cardConversion.recovery.retry()');
  }
  await wait('cardConversion.requests.length === 12');
  await js("cardConversion.reject(11, 400, '并发请求期间的错误')");
  await wait('cardConversion.requests.length === 13');
  await js("cardConversion.resolve(12, '回查找回回执')");
  await wait('cardConversion.settled.length === 4 && !cardConversion.recovery.busy');
  assert.equal(await js('cardConversion.recovery.error'), '');
  assert.equal(await js("cardConversion.readPending('feedback')"), null);

  await js(`cardConversion.mountWorkshop();
    window.workshopButton = (label, exact = true) => [...document.querySelectorAll('button')]
      .find(button => exact ? button.textContent.trim() === label : button.textContent.includes(label));
    void 0;`);
  await wait("workshopButton('第一张卡', false)");
  assert.equal(await js("Boolean(workshopButton('批量融卡'))"), false);
  await js("workshopButton('第一张卡', false).click()");
  await wait("workshopButton('拆卡')");
  await js("workshopButton('拆卡').click()");
  await wait("workshopButton('确认拆卡')");
  await js("workshopButton('确认拆卡').click()");
  await wait('cardConversion.requests.length === 14');
  await js("cardConversion.reject(13, 400, '第一张卡拆卡失败')");
  await wait("document.querySelector('[role=dialog][data-open]')?.textContent.includes('第一张卡拆卡失败')");
  await js("workshopButton('使用卡牌').click();");
  await wait("workshopButton('发动卡牌')");
  await js("workshopButton('拆卡').click()");
  await wait("workshopButton('确认拆卡')");
  assert.equal(await js("document.body.textContent.includes('第一张卡拆卡失败')"), false);

  await js("workshopButton('确认拆卡').click()");
  await wait('cardConversion.requests.length === 15');
  await js("cardConversion.reject(14, 400, '关闭后不应显示的报错')");
  await wait("document.querySelector('[role=dialog][data-open]')?.textContent.includes('关闭后不应显示的报错')");
  await js("document.querySelector('[role=dialog][data-open] button[aria-label=关闭]').click()");
  await wait("!document.querySelector('[role=dialog][data-open]')");
  assert.equal(await js("document.body.textContent.includes('关闭后不应显示的报错')"), false);
  await js("workshopButton('第二张卡', false).click()");
  await wait("workshopButton('发动卡牌')");
  await js("workshopButton('发动卡牌').click()");
  await wait('cardConversion.requests.length === 16');
  assert.equal(await js("Boolean(workshopButton('关闭'))"), false);
  assert.equal(await js("document.querySelector('[role=dialog][data-open] button[aria-label=关闭]').disabled"), true);
  assert.equal(await js("Boolean(document.querySelector('[role=dialog][data-open] button[aria-label=关闭]:not(:disabled)'))"), false);
  await js("document.querySelector('[role=dialog][data-open] button[aria-label=关闭]').click()");
  assert.equal(await js("Boolean(document.querySelector('[role=dialog][data-open]'))"), true);
  await js("cardConversion.reject(15, 400)");
  await wait("!document.querySelector('[role=dialog][data-open] button[aria-label=关闭]').disabled");
  await js("workshopButton('拆卡').click()");
  await wait("workshopButton('确认拆卡')");
  assert.equal(await js("document.querySelector('[role=dialog][data-open]').textContent.includes('关闭后不应显示的报错')"), false);

  // 付费档选择、余额不足禁用与二档提交校验
  await js(`window.tierRadio = label => [...document.querySelectorAll('[role=dialog][data-open] [role="radio"]')]
    .find(button => button.textContent.includes(label));
    cardConversion.setWorkshopBalance(4);
    void 0;`);
  await wait("tierRadio('三档')?.disabled === true");
  assert.equal(await js("tierRadio('免费').getAttribute('aria-checked')"), 'true');
  assert.equal(await js("tierRadio('一档').disabled"), false);
  assert.equal(await js("tierRadio('二档').disabled"), false);
  assert.equal(await js("tierRadio('三档').disabled"), true);

  await js("tierRadio('二档').click()");
  await wait("workshopButton('确认拆卡 · 4 乐币')");
  assert.equal(await js("tierRadio('二档').getAttribute('aria-checked')"), 'true');
  assert.equal(await js("document.querySelector('[role=dialog][data-open]').textContent.includes('97%')"), true);

  // 已选二档后余额回落至不足时禁用提交并提示，恢复余额后正常携带 boostTier=2 提交
  await js('cardConversion.setWorkshopBalance(3)');
  await wait("workshopButton('确认拆卡 · 4 乐币')?.disabled === true");
  assert.equal(await js("document.querySelector('[role=dialog][data-open]').textContent.includes('二档加成需要 4 乐币，当前可用 3 乐币')"), true);
  assert.equal(await js("tierRadio('二档').disabled"), false);
  await js('cardConversion.setWorkshopBalance(4)');
  await wait("!workshopButton('确认拆卡 · 4 乐币')?.disabled");
  await js("workshopButton('确认拆卡 · 4 乐币').click()");
  await wait('cardConversion.requests.length === 17');
  const tier2Submit = await js('cardConversion.requests[16]');
  assert.equal(tier2Submit.method, 'POST');
  assert.equal(tier2Submit.input.action, 'split');
  assert.equal(tier2Submit.input.cardId, 'r-1');
  assert.equal(tier2Submit.input.boost, true);
  assert.equal(tier2Submit.input.boostTier, 2);
  assert.equal(tier2Submit.pendingAtSend?.request.boost, true);
  assert.equal(tier2Submit.pendingAtSend?.request.boostTier, 2);
  assert.equal(tier2Submit.pendingAtSend?.request.requestKey, tier2Submit.input.requestKey);
  await js("cardConversion.resolve(16, '二档拆卡成功')");
  await wait("cardConversion.readPending('workshop') === null && document.body.textContent.includes('二档拆卡成功') && workshopButton('太棒了')");
  await js("workshopButton('太棒了').click()");
  await wait("!document.querySelector('[role=dialog][data-open]')");

  // 三档提交后模拟断网与重新挂载页面，确认恢复后仍保留原档位与原请求编号
  await js("cardConversion.setWorkshopBalance(12); workshopButton('第一张卡', false).click()");
  await wait("workshopButton('拆卡')");
  await js("workshopButton('拆卡').click()");
  await wait("tierRadio('三档') && !tierRadio('三档').disabled");
  await js("tierRadio('三档').click()");
  await wait("workshopButton('确认拆卡 · 5 乐币')");
  assert.equal(await js("tierRadio('三档').getAttribute('aria-checked')"), 'true');
  await js("workshopButton('确认拆卡 · 5 乐币').click()");
  await wait('cardConversion.requests.length === 18');
  const tier3First = await js('cardConversion.requests[17]');
  assert.equal(tier3First.method, 'POST');
  assert.equal(tier3First.input.action, 'split');
  assert.equal(tier3First.input.cardId, 'r-0');
  assert.equal(tier3First.input.boost, true);
  assert.equal(tier3First.input.boostTier, 3);
  assert.equal(tier3First.pendingAtSend?.request.boost, true);
  assert.equal(tier3First.pendingAtSend?.request.boostTier, 3);
  assert.equal(tier3First.pendingAtSend?.request.requestKey, tier3First.input.requestKey);

  await js('cardConversion.reject(17)');
  await wait('cardConversion.requests.length === 19');
  const tier3Lookup1 = await js('cardConversion.requests[18]');
  assert.equal(tier3Lookup1.method, 'GET');
  assert.equal(tier3Lookup1.requestKey, tier3First.input.requestKey);
  await js('cardConversion.reject(18, 404)');
  await wait("workshopButton('重试结算') && !workshopButton('重试结算').disabled");

  await js('cardConversion.mountWorkshop(12)');
  await wait('cardConversion.requests.length === 20');
  const tier3ReloadLookup = await js('cardConversion.requests[19]');
  assert.equal(tier3ReloadLookup.method, 'GET');
  assert.equal(tier3ReloadLookup.requestKey, tier3First.input.requestKey);
  assert.equal(tier3ReloadLookup.pendingAtSend?.request.boost, true);
  assert.equal(tier3ReloadLookup.pendingAtSend?.request.boostTier, 3);
  assert.equal(tier3ReloadLookup.pendingAtSend?.request.requestKey, tier3First.input.requestKey);
  await js('cardConversion.reject(19, 404)');
  await wait("workshopButton('重试结算') && !workshopButton('重试结算').disabled");
  await js("workshopButton('重试结算').click()");
  await wait('cardConversion.requests.length === 21');
  const tier3Retry = await js('cardConversion.requests[20]');
  assert.equal(tier3Retry.method, 'POST');
  assert.deepEqual(tier3Retry.input, tier3First.input);
  await js("cardConversion.resolve(20, '三档拆卡重试成功')");
  await wait("cardConversion.readPending('workshop') === null && document.body.textContent.includes('三档拆卡重试成功')");

  // 窄窗中的批量自动选材、余额反馈，以及重挂载后查询原回执。
  win.setContentSize(400, 700);
  await js('cardConversion.mountWorkshop(24, true)');
  await wait("workshopButton('批量融卡') && !workshopButton('批量融卡').disabled");
  await js("workshopButton('批量融卡').click()");
  await wait("workshopButton('最大') && !workshopButton('最大').disabled");
  await js("workshopButton('最大').click()");
  await wait("document.querySelector('[role=dialog][data-open] output')?.textContent.includes('3 / 3 组')");
  assert.equal(await js("tierRadio('一档').disabled"), true);
  assert.equal(await js("workshopButton('确认批量融卡').disabled"), false);
  const preview = await js("document.querySelector('[role=dialog][data-open]').textContent");
  assert.match(preview, /第一张卡 ×5/);
  assert.match(preview, /第二张卡 ×1/);
  assert.match(preview, /12 乐币\/组 · 共 36 乐币/);
  await js('cardConversion.setWorkshopBalance(36)');
  await wait("!tierRadio('一档').disabled");
  await js("tierRadio('一档').click();");
  await wait("tierRadio('一档').getAttribute('aria-checked') === 'true'");
  await js("workshopButton('确认批量融卡').click()");
  await wait('cardConversion.requests.length === 22');
  const batch = await js('cardConversion.requests[21]');
  const { conversionScope, requestKey: batchKey, ...batchInput } = batch.input;
  assert.equal(conversionScope, 'workshop');
  assert.deepEqual(batchInput, {
    action: 'fuse-batch', rarity: 'R', boostTier: 1,
    pairs: [
      { cardId: 'r-0', secondCardId: 'r-0' },
      { cardId: 'r-0', secondCardId: 'r-0' },
      { cardId: 'r-0', secondCardId: 'r-1' },
    ],
  });
  assert.deepEqual(batch.pendingAtSend?.request, { ...batchInput, requestKey: batchKey });
  // 已明确拒绝的请求不应重置用户选择的组数和档位。
  await js("cardConversion.reject(21, 400, '余额不足')");
  await wait("document.querySelector('[role=dialog][data-open]')?.textContent.includes('余额不足') && !workshopButton('确认批量融卡').disabled");
  assert.match(await js("document.querySelector('[role=dialog][data-open] output').textContent"), /3 \/ 3 组/);
  assert.equal(await js("tierRadio('一档').getAttribute('aria-checked')"), 'true');
  await js("workshopButton('确认批量融卡').click()");
  await wait('cardConversion.requests.length === 23');
  const nextKey = await js('cardConversion.requests[22].input.requestKey');
  assert.notEqual(nextKey, batchKey);
  await js('cardConversion.mountWorkshop(36, true)');
  await wait('cardConversion.requests.length === 24');
  const batchLookup = await js('cardConversion.requests[23]');
  assert.equal(batchLookup.method, 'GET');
  assert.equal(batchLookup.requestKey, nextKey);
  assert.equal(await js("workshopButton('批量融卡').disabled"), true);
  const material = { id: 'r-0', name: '第一张卡', rarity: 'R' };
  const gainedCard = { id: 'sr-1', name: '融合产物', rarity: 'SR' };
  const success = { success: true, successRate: 45, gainedCard, consumedCards: [material, material] };
  await js(`cardConversion.resolve(23, ${JSON.stringify({
    action: 'fuse-batch', message: '批量融卡成功 2 组，失败 1 组', gainedCardIds: ['sr-1', 'sr-1'], spentCoins: 36,
    batchConversion: { rarity: 'R', outputRarity: 'SR', successCount: 2, failCount: 1,
      groups: [success, success, { success: false, successRate: 45, consumedCards: [material] }] },
  })})`);
  await wait("document.querySelector('[role=dialog][data-open]')?.textContent.includes('批量融卡结果')");
  const result = await js("document.querySelector('[role=dialog][data-open]').textContent");
  assert.match(result, /成功 2 组，失败 1 组/);
  assert.match(result, /第一张卡 ×5/);
  assert.match(result, /消耗乐币\s*36/);
  const rewardNames = await js(`Array.from(document.querySelectorAll(
    '[role=dialog][data-open] [role="list"][aria-label="获得的卡牌"] > [role="listitem"]'
  ), card => card.getAttribute('aria-label'))`);
  assert.deepEqual(rewardNames, ['融合产物', '融合产物']);
  assert.equal(await js("cardConversion.readPending('workshop')"), null);

  console.log('PASS Electron card conversion: receipts, account isolation, expiry, storage recovery, boost tiers, error feedback and dialog');
  await checkCardActions(win, js, wait).catch(async error => {
    console.error(await js(`({ focus: document.activeElement?.getAttribute('aria-label'),
      popups: [...document.querySelectorAll('[role=listbox], [role=combobox], [role=alertdialog]')]
        .map(el => [el.role, el.getAttribute('aria-label'), el.ariaExpanded, el.children.length]),
      panel: document.querySelector('[role=dialog]')?.innerText })`));
    throw error;
  });
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});

async function checkCardActions(win, js, wait) {
  const capture = async name => {
    const dir = process.env.ORBIT_UI_CAPTURE_DIR;
    if (!dir) return;
    await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const image = await win.webContents.capturePage();
    await require('node:fs/promises').writeFile(require('node:path').join(dir, name + '.png'), image.toPNG());
  };
  const key = keyCode => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
  };
  // 使用窗口坐标而非 element.click()，裁切、遮挡、选项失焦都必须让测试失败。
  async function click(expression) {
    await wait(`(${expression})?.getBoundingClientRect().width > 0`);
    const { x, y, hit } = await js(`(() => {
      const element = ${expression};
      const rect = element.getBoundingClientRect();
      const x = Math.round(rect.x + rect.width / 2), y = Math.round(rect.y + rect.height / 2);
      return { x, y, hit: element.contains(document.elementFromPoint(x, y)) };
    })()`);
    assert.ok(hit, `${expression} 在 (${x}, ${y}) 无法点击`);
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
      win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
    }
  }
  async function resize(width, height) {
    win.setContentSize(width, height);
    await wait(`innerWidth === ${width} && innerHeight === ${height}`);
    await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  }
  await resize(1160, 760);
  await js(`cardConversion.mountCardActions(false);
    window.panel = () => document.querySelector('[role=dialog][data-open]');
    window.alertBox = () => document.querySelector('[role=alertdialog]');
    window.field = label => panel().querySelector('[aria-label="' + label + '"]:not([role=listbox])');
    window.list = () => panel().querySelector('[role=listbox]:has(button[role=option])');
    window.handles = () => [...list().querySelectorAll('span')].map(el => el.textContent).filter(text => text.startsWith('@'));
    window.selectedName = text => [...panel().querySelectorAll('span')].find(el => el.textContent === text);
    window.option = text => [...document.querySelectorAll('[role=option]')]
      .find(el => el.getBoundingClientRect().width && el.textContent.includes(text));
    void 0;`);
  await wait("workshopButton('复制卡', false) && !panel()");
  await js("workshopButton('复制卡', false).focus(); document.activeElement.click()");
  await wait("panel()?.contains(document.activeElement) && workshopButton('赠送给队友')");
  await js("workshopButton('赠送给队友').click()");
  await wait("field('选择受赠队友')");
  await delay(400);
  await click("field('选择受赠队友')");
  await wait('list()?.children.length === 15');
  assert.equal(await js("handles().includes('@member0')"), false, '本人不能是赠送目标');
  assert.ok(await js("handles().includes('@member1')"), '仍可向其他年级的队友赠送卡牌');
  assert.equal(await js("workshopButton('确认赠送').disabled"), true);
  for (const [width, height] of [[1160, 760], [860, 420], [390, 650], [360, 500]]) {
    await resize(width, height);
    await capture(`gift-${width}x${height}`);
    const geometry = await js(`(() => {
      const rect = list().getBoundingClientRect(), button = workshopButton('确认赠送').getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      return {
        visible: list().contains(document.elementFromPoint(x, rect.top + 4)) &&
          list().contains(document.elementFromPoint(x, rect.bottom - 4)),
        height: rect.height, gap: button.top - rect.bottom, buttonBottom: button.bottom,
        drawerTop: panel().getBoundingClientRect().top,
        overflow: [...panel().querySelectorAll('*')].some(el =>
          getComputedStyle(el).overflowX === 'auto' && el.scrollWidth > el.clientWidth),
      };
    })()`);
    console.log(`赠卡候选 ${width}×${height}`, geometry);
    assert.ok(geometry.visible && geometry.height >= 80 && geometry.gap >= 0 &&
      geometry.buttonBottom <= height && geometry.drawerTop >= 36 && !geometry.overflow,
    '避开原生标题栏后，候选和提交按钮仍应在窗口内完整可见');
  }
  win.webContents.sendInputEvent({ type: 'char', keyCode: 'x' });
  await wait("panel()?.textContent.includes('未找到匹配的队友')");
  key('Escape');
  await wait("panel() && field('选择受赠队友').ariaExpanded === 'false' && !field('选择受赠队友').value");
  key('Escape');
  await wait("!panel() && document.activeElement === workshopButton('复制卡', false)");

  await js("document.activeElement.click()");
  await wait("workshopButton('赠送给队友') && panel()");
  await js("workshopButton('赠送给队友').click()");
  await delay(400);
  await click("field('选择受赠队友')");
  await wait('list()?.children.length === 15');
  await click('list().children[0]');
  await wait("!list() && selectedName('队友1')");

  // 点击已选姓名立即输入；Esc 仅退出重选；清除后仍可直接键入并重新选择。
  await click("selectedName('队友1')");
  await wait("list() && document.activeElement === field('选择受赠队友')");
  win.webContents.sendInputEvent({ type: 'char', keyCode: '9' });
  await wait("list()?.children.length === 1 && option('@member9')");
  key('Escape');
  await wait("panel() && !list() && selectedName('队友1')");
  await click("field('清除已选成员')");
  await wait("list() && document.activeElement === field('选择受赠队友') && workshopButton('确认赠送').disabled");
  win.webContents.sendInputEvent({ type: 'char', keyCode: '8' });
  await wait("list()?.children.length === 1 && option('@member8')");
  key('Enter');
  await wait("!list() && selectedName('队友8')");
  await click("selectedName('队友8')");
  await wait("list()?.children.length === 15 && document.activeElement === field('选择受赠队友')");
  await click('list().children[0]');
  await wait("!list() && panel().textContent.includes('@member1') && !workshopButton('确认赠送').disabled");
  await click("workshopButton('确认赠送')");
  await wait("alertBox()?.textContent.includes('队友1')");
  await delay(220);
  await capture('gift-confirm');
  key('Escape');
  await wait("!alertBox() && panel()?.textContent.includes('@member1')");
  await wait("document.activeElement === workshopButton('确认赠送')");
  const giftIndex = await js('cardConversion.requests.length');
  await js("workshopButton('确认赠送').click()");
  await wait('alertBox()');
  await js("[...alertBox().querySelectorAll('button')].find(el => el.textContent === '确认赠送').click()");
  await wait(`cardConversion.requests.length === ${giftIndex + 1}`);
  const gift = await js(`cardConversion.requests[${giftIndex}].input`);
  assert.deepEqual([gift.action, gift.cardId, gift.targetId, gift.secondTargetId, gift.copyCardId],
    ['gift', 'r-0', 'player-1', undefined, undefined]);
  key('Escape');
  await wait("alertBox() && panel().querySelector('button[aria-label=关闭]').disabled");
  await js(`cardConversion.resolve(${giftIndex}, '复制卡已送出')`);
  await wait("!alertBox() && panel()?.textContent.includes('复制卡已送出')");
  await js("workshopButton('太棒了').click()");
  await wait('!panel()');

  await resize(860, 600);
  await js('cardConversion.mountCardActions(true)');
  await wait("workshopButton('复制卡', false) && workshopButton('批量融卡')");
  await js("workshopButton('复制卡', false).click()");
  await wait("panel() && field('选择复刻卡牌')");
  await delay(400);
  await click("field('选择复刻卡牌')");
  await wait("option('双人卡')");
  await delay(180);
  await click("option('双人卡')");
  await wait("field('第二目标成员') && !option('双人卡') && document.activeElement === field('选择复刻卡牌')");
  await click("field('选择目标成员')");
  await wait('list()?.children.length === 6');
  assert.deepEqual(await js('handles()'), ['@member0', '@member3', '@member6', '@member9', '@member12', '@member15']);
  await click('list().children[0]');
  await wait("!list() && panel().textContent.includes('@member0')");
  await click("field('第二目标成员')");
  await wait("list()?.children.length === 5 && !option('@member0')");
  await resize(390, 640);
  key('Up');
  await wait('list()?.scrollTop > 0');
  assert.ok(await js(`(() => {
    const rect = list().lastElementChild.getBoundingClientRect();
    return list().lastElementChild.contains(document.elementFromPoint(rect.left + 18, rect.bottom - 8));
  })()`), '键盘移动到最后一名时须自动滚动并显示该候选');
  await capture('copy-two-targets');
  key('Enter');
  await wait("!list() && panel().textContent.includes('@member15') && !workshopButton('发动卡牌').disabled");
  await js("workshopButton('赠送给队友').click()");
  await wait("workshopButton('确认赠送')?.disabled");
  await js("workshopButton('使用卡牌').click()");
  await wait("panel().textContent.includes('@member0') && panel().textContent.includes('@member15')");
  const useIndex = await js('cardConversion.requests.length');
  await js("workshopButton('发动卡牌').click()");
  await wait(`cardConversion.requests.length === ${useIndex + 1}`);
  const use = await js(`cardConversion.requests[${useIndex}].input`);
  assert.deepEqual([use.action, use.cardId, use.copyCardId, use.targetId, use.secondTargetId],
    ['use', 'r-0', 'pair', 'player-0', 'player-15']);
  await js(`cardConversion.reject(${useIndex}, 400)`);
  await wait("!workshopButton('发动卡牌').disabled && panel().textContent.includes('@member15')");

  await resize(1080, 700);
  await js("workshopButton('融卡').click()");
  await wait("field('第二张材料')");
  await delay(180);
  await click("field('第二张材料')");
  await wait("option('第二张卡')");
  await delay(180);
  await click("option('第二张卡')");
  await wait("!option('第二张卡') && !workshopButton('确认融卡').disabled");
  await js("tierRadio('一档').click()");
  await wait("workshopButton('确认融卡 · 12 乐币')");
  const fuseIndex = await js('cardConversion.requests.length');
  await js("workshopButton('确认融卡 · 12 乐币').click()");
  await wait(`cardConversion.requests[${fuseIndex}]?.input.secondCardId === 'r-1'`);
  await js(`cardConversion.reject(${fuseIndex}, 400, '材料暂不可用')`);
  await wait("panel()?.textContent.includes('材料暂不可用')");
  assert.equal(await js("tierRadio('一档').getAttribute('aria-checked')"), 'true');
  assert.equal(await js("workshopButton('确认融卡 · 12 乐币').disabled"), false);
  await capture('fuse-retry');

  // 切换账号后旧用卡响应不能关闭或覆盖新账号的操作区。
  await js("workshopButton('使用卡牌').click()");
  await wait("workshopButton('发动卡牌')?.disabled === false");
  const staleIndex = await js('cardConversion.requests.length');
  await js("workshopButton('发动卡牌').click()");
  await wait(`cardConversion.requests.length === ${staleIndex + 1}`);
  await js("cardConversion.switchAccount('another')");
  await wait("!panel() && !document.querySelector('[role=dialog]')");
  await js("workshopButton('第二张卡', false).click()");
  await wait("panel()?.textContent.includes('第二张卡') && !field('选择目标成员')?.disabled");
  await js(`cardConversion.resolve(${staleIndex}, '旧账号用卡结果')`);
  await delay(400);
  assert.ok(await js("panel()?.textContent.includes('第二张卡') && !document.body.textContent.includes('旧账号用卡结果')"));
  await click("field('选择目标成员')");
  await wait('list()?.children.length === 5');
  assert.deepEqual(await js('handles()'), ['@member3', '@member6', '@member9', '@member12', '@member15']);

  // 老服务端没有可靠的玩家编号；名单更新时，不能再向现已失效的已选对象提交。
  await js('cardConversion.setRoster(undefined)');
  await wait('list()?.children.length === 16');
  await click("workshopButton('赠送给队友')");
  await wait("field('选择受赠队友')");
  await click("field('选择受赠队友')");
  await wait('list()?.children.length === 16');
  await js('list().children[0].click()');
  await wait("!list() && !workshopButton('确认赠送').disabled");
  await js("cardConversion.setRoster('player-0')");
  await wait("field('选择受赠队友') && workshopButton('确认赠送').disabled");
  await js("cardConversion.setRoster('player-0', 1)");
  await wait("panel().textContent.includes('当前没有可受赠的队友') && workshopButton('确认赠送').disabled");

  // 同年级的 3 号仍是已选接收者，但移除 6 号后没有其他供给方；原卡和复刻规则一致。
  for (const card of ['神偷奶爸', '复制卡']) {
    await js("cardConversion.mountCardActions(true); cardConversion.setRoster('player-0', 7)");
    await wait("!document.querySelector('[role=dialog]') && workshopButton('神偷奶爸', false)");
    await js(`workshopButton('${card}', false).click()`);
    await wait('panel()');
    await delay(400);
    if (card === '复制卡') {
      await click("field('选择复刻卡牌')");
      await wait("option('神偷奶爸')");
      await delay(180);
      await click("option('神偷奶爸')");
      await wait("!option('神偷奶爸') && document.activeElement === field('选择复刻卡牌')");
    }
    await click("field('选择目标成员')");
    await wait('list()?.children.length === 2');
    assert.deepEqual(await js('handles()'), ['@member3', '@member6']);
    await click('list().children[0]');
    await wait("selectedName('队友3') && !workshopButton('发动卡牌').disabled");
    await js("cardConversion.setRoster('player-0', 4)");
    await wait("panel().textContent.includes('另一名同年级队友提供时长') && !field('选择目标成员') && workshopButton('发动卡牌').disabled");
    await js("cardConversion.setRoster('player-0', 2); workshopButton('赠送给队友').click()");
    await click("field('选择受赠队友')");
    await wait('list()?.children.length === 1');
    await click('list().children[0]');
    await wait("selectedName('队友1') && !workshopButton('确认赠送').disabled");
    await js("cardConversion.setRoster(undefined, 1); workshopButton('使用卡牌').click()");
    await wait("field('选择目标成员') && !panel().textContent.includes('另一名同年级队友提供时长')");
  }
  console.log('PASS Electron card actions: recipient visibility, refocus, cross-grade gift, same-grade copy, distinct targets, donor availability, legacy roster, fuse retry and account change');
}
