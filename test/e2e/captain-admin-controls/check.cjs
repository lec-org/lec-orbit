const assert = require('node:assert/strict');
const { mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const { app, BrowserWindow } = require('electron');

app.whenReady().then(async () => {
  const dir = process.env.ORBIT_ADMIN_SCREENSHOTS;
  const win = new BrowserWindow({ width: 1240, height: 820, titleBarStyle: 'hiddenInset', show: Boolean(dir),
    webPreferences: { backgroundThrottling: false } });
  const wc = win.webContents;
  const js = code => wc.executeJavaScript(code);
  const errors = [];
  wc.on('console-message', (details) => {
    if (details.level === 'error') errors.push(details.message);
  });
  wc.on('render-process-gone', (_, details) => errors.push(details.reason));
  wc.debugger.attach('1.3');
  const key = async (name, num) => {
    for (const type of ['keyDown', 'keyUp']) await wc.debugger.sendCommand('Input.dispatchKeyEvent',
      { type, key: name, code: name, windowsVirtualKeyCode: num });
  };
  const wait = async (code) => {
    for (let i = 0; i < 140; i++) {
      if (await js(code)) return;
      await pause(50);
    }
    throw Error(code + '\n' + await js('document.body.innerText'));
  };
  const find = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const click = async (label) => {
    const code = "[...document.querySelectorAll('button')].find(el => el.innerText.trim() === " + JSON.stringify(label) + ')';
    await wait(code + ' != null');
    await js(code + '.click()');
  };
  const shot = async (name, detail, last = detail) => {
    if (!dir) return;
    await pause(550);
    const img = await wc.capturePage();
    assert.deepEqual(await js("[innerWidth, innerHeight]"), [1240, 820]);
    const scale = img.getSize().width / 1240;
    await writeFile(path.join(dir, name + '.png'), img.resize({ width: 1240, height: 820 }).toPNG());
    const box = await js(`(() => {
      const start = (${detail}).getBoundingClientRect();
      const end = (${last}).getBoundingClientRect();
      const x = Math.max(0, Math.floor(Math.min(start.left, end.left)) - 8);
      const y = Math.max(0, Math.floor(Math.min(start.top, end.top)) - 8);
      return { x, y, width: Math.ceil(Math.max(start.right, end.right)) - x + 8,
        height: Math.ceil(Math.max(start.bottom, end.bottom)) - y + 8 };
    })()`);
    box.width = Math.min(1240 - box.x, box.width);
    box.height = Math.min(820 - box.y, box.height);
    for (const prop of Object.keys(box)) box[prop] = Math.round(box[prop] * scale);
    await writeFile(path.join(dir, 'details', name + '.png'), img.crop(box).toPNG());
  };
  const input = async (selector, value) => {
    await js('(() => { const el = ' + find(selector) + '; el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ' +
      JSON.stringify(value) + '); el.dispatchEvent(new Event("input", { bubbles: true })); })()');
  };
  if (dir) await mkdir(path.join(dir, 'details'), { recursive: true });
  await win.loadURL(process.argv.at(-1));
  const attendance = 'table[aria-label="成员时长明细"]';
  await wait(find(attendance) + ' != null');
  const filters = find('[aria-label="搜索时长统计成员"]') + '.parentElement.closest(\'[class*="attendanceFilters"]\')';
  const rects = await js('[...(' + filters + ').children].map(el => {const r=el.getBoundingClientRect();return [el.textContent,r.x,r.y,r.width,r.height]})');
  console.log('考勤第二行控件位置', JSON.stringify(rects));
  assert(Math.max(...rects.map(r => r[2] + r[4]/2)) - Math.min(...rects.map(r => r[2] + r[4]/2)) < 3);
  await shot('01-admin-attendance', find('[class*="attendanceHeader"]'), filters);
  const weekTrigger = find('button[aria-label="时长统计周次"]');
  const oldWeek = await js('adminChecks.weeks.at(-1)');
  const oldWeekLabel = await js(weekTrigger + '.innerText.trim()');
  await click('上一周');
  await wait('adminChecks.weeks.at(-1) !== ' + JSON.stringify(oldWeek) + ' && ' + weekTrigger + '.innerText.trim() !== ' + JSON.stringify(oldWeekLabel));
  await click('本周');
  // 切回已访问过的「本周」会命中分域查询缓存不再重发请求，直接校验界面周次文案已恢复。
  await wait(weekTrigger + '.innerText.trim() === ' + JSON.stringify(oldWeekLabel));
  await js(weekTrigger + '.click()');
  await wait(`!!document.querySelector('td[data-value*="-"]')`);
  await js('[...document.querySelectorAll("td[data-value]:not([data-outside])")].find(b => Math.abs(Date.parse(b.dataset.value) - Date.parse(document.querySelector("td[data-selected]").dataset.value)) >= 7 * 86400000).click()');
  await wait(weekTrigger + '.innerText.trim() !== ' + JSON.stringify(oldWeekLabel));

  await click('成员与准入');
  const memberTable = find('table[aria-label="正式成员"]');
  await wait(memberTable + ' != null');
  assert.deepEqual(await js('[...'+memberTable+'.querySelectorAll("th")].map(el=>el.innerText)'), ['成员','学号','年级','角色','状态','操作']);
  await shot('02-admin-members', memberTable+'.tHead', memberTable+'.tBodies[0].rows[2]');
  for (const query of ['唐韵梅', '202501001', 'tangyunmei']) {
    await input('[aria-label="搜索正式成员"]', query);
    await wait(memberTable + '.tBodies[0].rows.length === 1 && ' + memberTable + '.innerText.includes("唐韵梅")');
  }
  await click('唐韵梅');
  await wait('!!document.querySelector("[role=dialog]")');
  await key('Escape', 27);

  await click('值日排班');
  const selector = 'input[aria-label="向第 1 组添加成员"]';
  await wait(find(selector) + ' != null');
  const chips = '[...document.querySelectorAll(\'[class*="memberChip"]\')]';
  const checkChips = async () => {
    const measureCode = chips + '.map(chip => {const c=chip.getBoundingClientRect();const a=chip.querySelector(\'[class*="chipAvatar"]\').getBoundingClientRect();return [c.top,c.bottom,a.top,a.bottom]})';
    // 等待胶囊进场缩放动画完成后再校验几何边界，避免无头环境下 250ms 内仍处于 scale(0.92)。
    await wait(`(() => { const m = ${measureCode}; return m.length >= 6 && m.every(([ct,cb,at,ab]) => at >= ct && ab <= cb && Math.abs((ab-at)-20) < 1); })()`);
    const measured = await js(measureCode);
    console.log("排班胶囊与头像边界", JSON.stringify(measured));
    return measured.length;
  };
  const light = await checkChips();
  await js('adminChecks.theme("dark")');
  await wait('document.documentElement.dataset.theme === "dark"');
  const dark = await checkChips();
  await js('adminChecks.theme("light")');
  await wait('document.documentElement.dataset.theme === "light"');
  await input(selector, '林');
  await wait('document.querySelector("[role=option]")?.innerText.includes("林知夏")');
  assert.equal(await js('document.querySelectorAll("[role=option]").length'), 2);
  await shot('03-admin-duty-picker', find(selector)+'.closest("section")', find('[role="listbox"]'));
  await js('document.querySelector("[role=option]").click()');
  await wait(find(selector)+'.closest("section").querySelector(\'button[aria-label*="移除 林知夏"]\') != null');
  await input(selector, 'tym');
  await wait('document.querySelector("[role=option]")?.innerText.includes("唐韵梅")');
  await key('ArrowDown',40);
  await key('Enter',13);
  await wait(find(selector)+'.closest("section").querySelector(\'button[aria-label*="移除 唐韵梅"]\') != null');
  await input(selector, '甲、乙,丙，丁');
  await key('Enter',13);
  assert.equal(await js(find(selector)+'.closest("section").querySelectorAll(\'[class*="memberChip"]\').length'), 8);

  await click('网络策略');
  await click('打卡白名单');
  const list = find('ul[aria-label="白名单成员"]');
  await wait(list + '?.querySelector("button[title]") != null');
  await shot('04-admin-allowlist-mention', list);
  for (const index of [0, 2]) {
    await js(list + '.children[' + index + '].querySelector("button[title]").click()');
    await wait('!!document.querySelector("[role=dialog]")');
    await key('Escape', 27);
    await wait('!document.querySelector("[role=dialog]")');
  }
  await click('反馈处理');
  const reports = find('table[aria-label="反馈与举报"]');
  await wait(reports + ' != null');
  for (const label of ['提交人','处理人']) {
    const sel='td[data-label="'+label+'"] button[title]';
    await js(reports + '.querySelector(' + JSON.stringify(sel) + ').click()');
    await wait('!!document.querySelector("[role=dialog]")');
    await key('Escape', 27);
    await wait('!document.querySelector("[role=dialog]")');
  }
  assert.equal(await js(reports + '.tBodies[0].rows[2].cells[0].firstChild.textContent'), '往届成员');
  await shot('05-admin-reports-mention', reports);
  await click('查看反馈');
  await wait('document.querySelector("[role=dialog]")?.innerText.includes("反馈 · 唐韵梅")');
  await key('Escape', 27);
  await click('队内账本');
  const trigger = find('button[aria-label="打开日历面板"]');
  await wait(trigger + ' != null');
  await js(trigger + '.click()');
  await wait('!!document.querySelector(\'button[aria-label="上一个月"]\')');
  await shot('06-admin-ledger-datepicker', find('button[aria-label="上一个月"]') + '.parentElement.parentElement');
  await click('今天');
  await wait(find('input[aria-label="开始日期"]') + '.value.length > 0');
  await js(find('button[aria-label="清除日期"]') + '.click()');
  await wait(find('input[aria-label="开始日期"]') + '.value === ""');
  await js(find('button[aria-label="展开侧栏"]') + '?.click()');
  const sidebar = find('aside[data-nav-mode="sidebar"]');
  await wait(sidebar + ' != null');
  for (const [role, label, count, mail] of [
    ['economy-admin', '财务专员', 2, 0], ['maintainer', '维护者', 1, 0], ['release-ops', '发布运维', 1, 0],
    ['captain', '队长', 7, 1], ['studio-admin', '超管', 10, 2], ['member', '正式成员', 0, 2],
  ]) {
    await js('adminChecks.switchRole(' + JSON.stringify(role) + ')');
    await wait(sidebar + '.innerText.includes(' + JSON.stringify(label) + ')');
    assert.equal(await js(sidebar + '.innerText.includes("管理中心")'), count > 0);
    const cards = '[aria-label="核心管理模块"] h3';
    await wait('document.querySelectorAll(' + JSON.stringify(cards) + ').length === ' + count);
    await wait('adminChecks.mailReads === ' + mail);
    await shot('角色-' + role, sidebar, find('main'));
  }
  console.log('六种角色的主导航、身份标签、管理卡片数量和邮件请求次数均符合预期。');
  const peak = await js('adminChecks.peak');
  assert(peak <= 1, '主窗存活 WebGL2 峰值不应超过 1，实际为 ' + peak);
  assert.deepEqual(errors, []);
  console.log('通过：考勤双行和选周、成员表头和名片、排班两主题各 ' + light + '/' + dark +
    ' 个头像零溢出、点击和键盘选人及三种分隔符批量加入、白名单名片、反馈真名、选择和清除日期。主窗存活 WebGL2 峰值 ' + peak + '，控制台错误 0。');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
