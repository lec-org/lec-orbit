const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1200, height: 800, webPreferences: { backgroundThrottling: false } });
  const url = process.argv.at(-1);
  win.webContents.session.webRequest.onBeforeRequest(({ url: target }, done) =>
    done({ cancel: /^https?:/.test(target) && new URL(target).origin !== new URL(url).origin }));
  await win.loadURL(url);
  const js = script => win.webContents.executeJavaScript(script);
  async function capture(name) {
    const dir = process.env.ORBIT_UI_CAPTURE_DIR;
    if (!dir) return;
    await js("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await delay(350);
    const image = await win.webContents.capturePage();
    await require('node:fs/promises').writeFile(require('node:path').join(dir, name + '.png'), image.toPNG());
  }
  async function wait(expression) {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await js(expression)) return;
      await delay(50);
    }
    throw Error('未满足预期 ' + expression);
  }
  async function click(text) {
    const button = `[...document.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(text)})`;
    await wait('Boolean(' + button + ')');
    await js(button + '.click()');
  }
  await wait("document.querySelectorAll('[data-schedule-slot]').length === 175");
  await click('日');
  await wait("document.querySelectorAll('[data-schedule-slot]').length === 25");
  await js("document.querySelector('[data-schedule-slot=\"0/8\"]').focus()");
  async function key(keyCode) {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    if (keyCode === 'Enter') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
  }
  await key('Down');
  await wait("document.activeElement.dataset.scheduleSlot === '0/9'");
  await key('Enter');
  await wait("calendarFixture.slot?.time === '09:00'");
  assert.deepEqual(await js('calendarFixture.slot'), { date: '2026-12-02', allDay: false, time: '09:00' });
  const course = "[...document.querySelectorAll('button[data-kind=timed]')].find(el => el.textContent.includes('课程'))";
  const meeting = "[...document.querySelectorAll('button[data-kind=timed]')].find(el => el.textContent.includes('组会'))";
  assert.equal(await js(course + ".style.width"), 'calc(50% - 4px)');
  assert.equal(await js(meeting + ".style.left"), 'calc(50% + 2px)');
  await js(course + '.click()');
  await wait("calendarFixture.overlays() === 1 && !!document.querySelector('[aria-label=课程]')");
  const gap = await js(`(() => {
    const source = (${course}).getBoundingClientRect();
    const detail = document.querySelector('[aria-label=课程]').getBoundingClientRect();
    return Math.max(0, detail.top - source.bottom, source.top - detail.bottom, detail.left - source.right, source.left - detail.right);
  })()`);
  assert.ok(gap <= 16, '详情气泡应贴近触发课程');
  await key('Escape');
  await wait('calendarFixture.overlays() === 0');
  await js(meeting + '.click()');
  await click('接受');
  await wait("calendarFixture.accepted === '2' && calendarFixture.overlays() === 0");
  await click('月');
  await wait("document.querySelectorAll('[data-schedule-slot]').length === 42");
  // 高窗口中最后一周应贴齐滚动视口底部，不能只按默认格高排布。
  const monthGap = await js(`(() => {
    document.querySelector('main').style.height = '780px';
    const lastCell = document.querySelector('[data-schedule-slot="41/-1"]').parentElement;
    const viewport = lastCell.closest('[data-slot=scroll-area-viewport]');
    return viewport.getBoundingClientRect().bottom - lastCell.getBoundingClientRect().bottom;
  })()`);
  assert.ok(Math.abs(monthGap) <= 1, '月历底部与视口底部应对齐');
  await click('还有 2 项');
  await wait("!![...document.querySelectorAll('button')].find(el => el.textContent.trim() === '收起')");
  await click('收起');
  await click('下一期');
  await wait("!!document.querySelector('[aria-label^=\"2027-01-15\"]')");
  await click('今天');
  await wait("!!document.querySelector('[aria-label=\"2026-12-02 全天\"]')");
  await js("document.querySelector('[aria-label=\"2026-12-02 全天\"]').click()");
  assert.deepEqual(await js('calendarFixture.slot'), { date: '2026-12-02', allDay: true });
  await js('calendarFixture.showWorkbench()');
  await wait("!!document.querySelector('[aria-label=迷你月历与当日联动面板]')");
  await click('日历');
  const taskLayer = '[role=checkbox][aria-label=显示待办任务]';
  await wait(`!!document.querySelector('${taskLayer}')`);
  await js(`document.querySelector('${taskLayer}').click()`);
  await wait(`document.querySelector('${taskLayer}').getAttribute('aria-checked') === 'false'`);
  await click('当日');
  await js("[...document.querySelectorAll('button[data-status]')].find(el => el.textContent.includes('评审会议')).click()");
  for (const [label, status] of [['接受', 'accepted'], ['待定', 'tentative'], ['谢绝', 'declined']]) {
    await click(label);
    await wait(`calendarFixture.response?.id === 'team' && calendarFixture.response.status === '${status}'`);
  }
  await click('编辑日程');
  await wait("calendarFixture.modalCount() === 1 && calendarFixture.overlays() === 0 && !!document.querySelector('[role=dialog][data-open]')");
  assert.equal(await js("document.querySelector('[aria-label=\"日程标题 *\"]').value"), '评审会议');
  await click('删除日程');
  await wait("calendarFixture.modalCount() === 2 && !!document.querySelector('[role=alertdialog]')");
  assert.equal(await js("calendarFixture.deleted ?? null"), null);
  await js("document.querySelector('[role=alertdialog] button').click()");
  await wait('calendarFixture.modalCount() === 1');
  await key('Escape');
  await wait('calendarFixture.modalCount() === 0');
  await js("document.querySelector('[data-schedule-slot=\"0/-1\"]').click()");
  await wait("!!document.querySelector('[role=dialog][data-open] [role=switch][aria-checked=true]')");
  await click('创建任务');
  await wait("!!document.querySelector('[aria-label=任务截止日期]')");
  await key('Escape');
  await wait('calendarFixture.modalCount() === 0');
  await js('calendarFixture.showMeeting()');
  const occurrence = "[...document.querySelectorAll('button[data-status]')].find(el => el.textContent.includes('开发双周会'))";
  await wait('Boolean(' + occurrence + ')');
  await js(occurrence + ".scrollIntoView({block:'center'})");
  await js(occurrence + '.click()');
  await click('编辑整个日程');
  await wait("!!document.querySelector('[aria-label=文档标题前缀]')");
  assert.ok(await js("document.body.textContent.includes('乐程双周会-2026.12.2')"));
  await js("document.querySelector('[aria-label=文档标题前缀]').scrollIntoView({block:'center'})");
  await capture('会议配置');
  await key('Escape');
  await wait('calendarFixture.modalCount() === 0');
  await js(occurrence + '.click()');
  await click('调整本次时间');
  await wait("!!document.querySelector('[aria-label=本次开始时间]')");
  await click('保存本次时间');
  await wait("calendarFixture.change?.occurrenceId === '会议场次' && calendarFixture.overlays() === 0");
  assert.equal(await js('calendarFixture.change.change.startDate'), '2026-12-02');
  await js(occurrence + '.click()');
  await click('立即生成文档');
  await wait("calendarFixture.generatedId === '会议场次' && calendarFixture.overlays() === 0");
  await js(occurrence + '.click()');
  await wait("document.body.textContent.includes('打开会议文档')");
  await capture('会议场次');
  await click('取消本次');
  await wait("!!document.querySelector('[role=alertdialog]')");
  await js("[...document.querySelectorAll('[role=alertdialog] button')].find(el => el.textContent.includes('取消本次')).click()");
  await wait("calendarFixture.change.change.cancelled === true");
  console.log('真实日程页的本人日程编辑、日程管理员配置、日期预览、场次改期、建页与取消确认通过。');
  console.log('排程器三视图、重叠布局、键盘槽位、源锚点浮层遮挡与收起展开通过。');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
