const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow } = require('electron');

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
      [{ stage: 'available' }, ['下载', '改了啥']],
      [{ stage: 'downloading', progressPercent: 42 }, ['已下载 42%']],
      [{ stage: 'downloading', progressPercent: 98, canAutoInstall: true }, ['正在准备更新包…']],
      [{ stage: 'downloaded', canAutoInstall: false }, ['打开安装包', '改了啥']],
      [{ stage: 'downloaded', canAutoInstall: true }, ['重启以更新', '改了啥']],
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
  await wait(`document.querySelector('aside[data-nav-mode="dock"] button[title*="已就绪"]')`);
  assert.equal(await js('fixture.actions()'), null);
  assert.deepEqual(overflow, [], '侧栏更新卡片、操作区和按钮文案均不应溢出');
  console.log('通过：侧栏更新按钮与进度提示在三种宽度下均未溢出，收起后显示更新入口。');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
