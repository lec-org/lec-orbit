const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow } = require('electron');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1100, height: 820, webPreferences: { backgroundThrottling: false } });
  const url = process.argv.at(-1);
  win.webContents.session.webRequest.onBeforeRequest(({ url: target }, done) =>
    done({ cancel: /^https?:/.test(target) && new URL(target).origin !== new URL(url).origin }));
  const js = expression => win.webContents.executeJavaScript(expression);
  async function wait(expression) {
    for (let i = 0; i < 160; i++) {
      if (await js(expression)) return;
      await delay(50);
    }
    throw Error('等待超时：' + expression);
  }
  async function click(label) {
    const button = `[...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(${JSON.stringify(label)}))`;
    await wait(`Boolean(${button})`);
    await js(`${button}.click()`);
  }
  const code = `document.querySelector('pre code')`;
  const view = `${code}.closest('[role=region]')`;
  const dialog = `document.querySelector('[role=dialog]')`;
  const colors = `new Set([...${code}.querySelectorAll('span')].map(span => getComputedStyle(span).color))`;
  async function checkSource(path) {
    await wait(`${code}?.textContent === fixture.sources[${JSON.stringify(path)}] && ${colors}.size >= 2`);
    assert.equal(await js(`${code}.isContentEditable || !!${code}.querySelector('img')`), false);
    assert.equal(await js(`${view}.scrollTop + ${view}.scrollLeft`), 0);
    const lines = await js(`${view}.querySelector('[aria-hidden=true]').textContent`);
    const count = await js(`${code}.textContent.split(/\\r\\n?|\\n/).length`);
    assert.equal(lines, Array.from({ length: count }, (_, i) => i + 1).join('\n'));
  }
  async function checkScroll() {
    assert.ok(await js(`${view}.clientHeight > 0 && ${view}.scrollWidth > ${view}.clientWidth`));
    assert.ok(await js(`${dialog}.scrollWidth <= ${dialog}.clientWidth && ${dialog}.offsetWidth < innerWidth`));
    await js(`${view}.scrollTo(${view}.scrollWidth, ${view}.scrollHeight)`);
    await wait(`${view}.scrollLeft > 0 && ${view}.scrollTop > 0`);
    assert.ok(await js(`${code}.parentElement.getBoundingClientRect().right <= ${view}.getBoundingClientRect().right + 1`));
  }

  await win.loadURL(url);
  await checkSource('lobby.ts');
  assert.ok(await js(`${view}.clientWidth > 600`), '宽屏应给源码留足阅读空间');
  assert.ok(await js(`document.body.innerText.includes('8000ms') && document.body.innerText.includes('已启用')`));
  const tokenColor = `getComputedStyle(${code}.querySelector('span')).color`;
  const light = await js(tokenColor);
  await js(`fixture.render('dark')`);
  await wait(`${tokenColor} !== ${JSON.stringify(light)}`);
  await checkScroll();
  await click('format.js');
  await checkSource('format.js');
  await click('config.json');
  await checkSource('config.json');
  await js(`fixture.sources['config.json'] = '{"updated": true}'`);
  await click('刷新');
  await checkSource('config.json');
  await click('engine.wasm');
  await wait(`!${code} && document.body.innerText.includes('WebAssembly')`);
  await click('加密密钥');
  await wait(`document.body.innerText.includes('尚未配置加密环境变量')`);
  await click('调用日志');
  await wait(`document.body.innerText.includes('暂无云函数调用记录')`);
  await click('源码审查');
  await click('lobby.ts');
  await checkSource('lobby.ts');
  win.setContentSize(600, 820);
  await wait('innerWidth <= 600');
  await checkScroll();
  console.log('云函数源码高亮、原文与行号、亮暗主题、长行滚动、文件切换、刷新及标签页通过。');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
