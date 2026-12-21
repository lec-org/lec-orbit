const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  const url = process.argv.at(-1);
  win.webContents.session.webRequest.onBeforeRequest(({ url: target }, done) =>
    done({ cancel: /^https?:/.test(target) && new URL(target).origin !== new URL(url).origin }));
  const js = code => win.webContents.executeJavaScript(code);
  await win.loadURL(url);
  async function wait(code) {
    for (let i = 0; i < 120; i++) {
      if (await js(code)) return;
      await delay(50);
    }
    throw Error('等待失败 ' + code + '；当前弹窗 ' + await js("document.querySelector('[role=dialog]')?.innerText"));
  }
  async function click(name, selector = 'button') {
    const target = `[...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.textContent.trim() === ${JSON.stringify(name)})`;
    await wait('Boolean(' + target + ')');
    await js(target + '.click()');
  }
  async function fill(label, value) {
    await js(`(() => {
      const field = document.querySelector('[aria-label="${label}"]');
      const prototype = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  }
  await click('钱包账单 / 打赏');
  await wait("walletFixture.counts().join() === '1,0'");
  await click('打赏成员', '[role=tab]');
  const recipient = `document.querySelector('[role=dialog] input[role=combobox][aria-label="收款成员"]')`;
  await wait(`${recipient}?.placeholder === '搜索姓名、用户名或入学年份'`);
  await js(`${recipient}.click()`);
  await wait("!!document.querySelector('[role=option]')");
  await js("document.querySelector('[role=option]').click()");
  await fill('乐币数额', '111');
  await fill('打赏留言', '活动支持');
  const submit = "[...document.querySelectorAll('[role=dialog] button:not([role=tab])')].find(el => el.textContent === '打赏成员')";
  assert.equal(await js(submit + '.disabled'), true);
  await fill('乐币数额', '100');
  await wait('!' + submit + '.disabled');
  await js(submit + '.click()');
  await wait("walletFixture.counts().join() === '2,0'");
  assert.match(await js("document.querySelector('[role=alertdialog]').textContent"), /测试成员.*100 乐币/);
  await click('确认打赏成员', '[role=alertdialog] button');
  await wait("document.querySelector('[role=alertdialog] [role=alert]')?.textContent === '模拟响应丢失'");
  await click('确认打赏成员', '[role=alertdialog] button');
  await wait("walletFixture.transfers.length === 2 && walletFixture.counts().join() === '1,0'");
  const [first, retry] = await js('walletFixture.transfers');
  assert.deepEqual(first, retry);
  assert.equal(first.amount, 100);
  assert.equal(first.toUserId, 'member');
  assert.equal(first.note, '活动支持');
  assert.match(first.idempotencyKey, /^[0-9a-f-]{36}$/);
  await click('关闭', '[role=dialog] button');
  await wait("walletFixture.counts().join() === '0,0'");
  await click('问题反馈');
  await wait("walletFixture.counts().join() === '1,0'");
  await fill('反馈正文', '回归验证');
  await click('提交反馈');
  await wait("walletFixture.counts().join() === '0,0' && walletFixture.reports.length === 1");
  assert.equal(await js('walletFixture.reports[0].description'), '回归验证');
  console.log('钱包额度校验、失败重试复用幂等键、反馈提交与嵌套弹窗遮挡计数通过。');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
