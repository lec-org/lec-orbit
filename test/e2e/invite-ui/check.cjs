const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 800, height: 900, show: false, webPreferences: {backgroundThrottling: false, offscreen: true} });
  const js = code => win.webContents.executeJavaScript(code);
  async function wait(code) {
    for (let i = 0; i < 150; i++) {
      if (await js(code)) return;
      await new Promise(r => setTimeout(r, 50));
    }
    throw Error(`UI assertion timed out: ${code}; ${await js('document.body.innerText')}`);
  }
  await win.loadURL(process.argv.at(-1));
  async function expand() {
    await wait(`document.querySelector('summary')?.textContent === '工作室邀请码'`);
    await js(`document.querySelector('summary').click()`);
    await wait(`document.body.innerText.includes('生效中')`);
  }
  const hidden = `!document.querySelector('form,input,textarea,button,code') && !document.body.innerText.trim()`;
  await wait(`typeof window.fixture?.releaseList === 'function'`);
  assert.equal(await js(hidden), true, 'form visible before list authorization');
  await js(`fixture.holdList=false; fixture.denied='list'; fixture.releaseList();
    new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))`);
  assert.equal(await js(hidden), true, 'card visible after initial denial');
  await js(`window.btn = text => [...document.querySelectorAll('button')].find(b => b.textContent === text);
    window.fill = (i, v) => { const el = document.querySelectorAll('input,textarea')[i];
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,v);
      el.dispatchEvent(new Event('input',{bubbles:true})); }; void 0`);
  await js(`fixture.denied=''; fixture.failList=true; fixture.remount()`);
  await wait(`document.body.innerText.includes('HTTP 503') && !!btn('重试')`);
  assert.equal(await js(`document.body.innerText.includes('Error invoking remote method')`), false, 'Electron IPC prefix visible');
  assert.equal(await js(`!!document.querySelector('form,code')`), false, 'failed list exposed invite data');
  await js(`fixture.failList=false; btn('重试').click()`);
  await expand();
  assert.deepEqual(await js(`[...document.querySelectorAll('input')].map(e=>e.value)`), ['', '25', '14']);
  for (const width of [800, 360]) {
    win.setContentSize(width, 900);
    // Windows 1.5x 等非整数 DPI 下 offscreen 窗口内容宽度可能有 1px 舍入偏差。
    await wait(`Math.abs(window.innerWidth - ${width}) <= 2`);
    await js(`fixture.theme('${width === 800 ? 'light' : 'dark'}'); new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))`);
    await wait(`(() => { const p=document.body.appendChild(document.createElement('span')); p.style.color='var(--lg-fg)'; const expected=getComputedStyle(p).color; p.remove(); return getComputedStyle(btn('刷新列表')).color === expected; })()`);
    await new Promise(r => setTimeout(r, 300)); // allow the compositor to finish the theme transition before capture
    assert.equal(await js(`[...document.querySelectorAll('button,input,textarea,strong')].every(el=>el.getBoundingClientRect().right<=innerWidth+1)`), true, `overflow at ${width}px`);
    if (process.env.ORBIT_UI_CAPTURE_DIR) {
      const image = await win.webContents.capturePage();
      await require('node:fs/promises').writeFile(require('node:path').join(process.env.ORBIT_UI_CAPTURE_DIR, `invite-${width}.png`), image.toPNG());
    }
  }
  await js(`fill(0,'录取批次'); fill(1,'501'); document.querySelector('form').requestSubmit()`);
  assert.equal(await js('fixture.requests.length'), 0);
  await js(`fixture.failCreate=true; fill(1,''); document.querySelector('form').requestSubmit()`);
  await wait(`document.body.innerText.includes('邀请码请求参数无效') &&
    !btn('生成邀请码并复制注册链接').disabled && btn('复制注册链接')`);
  await js(`fixture.failCreate=false; fixture.requests.length=0`);
  await js(`fill(1,''); fill(2,''); fill(3,'202631061101\\n202631061102'); const f=document.querySelector('form'); f.requestSubmit(); f.requestSubmit();`);
  await wait(`fixture.requests.length === 1 && btn('刷新列表').disabled`);
  assert.deepEqual(await js('fixture.requests[0]'), {label:'录取批次', maxUses:null, expiresInDays:null, allowedStudentNumbers:'202631061101\n202631061102'});
  await js('fixture.release()');
  await wait(`fixture.clipboard[0] === 'https://sso.lecspace.top/join?invite=LEC-NEW' && !btn('刷新列表').disabled`);
  await js(`fixture.failCopy=true; btn('复制注册链接').click()`);
  await wait(`document.body.innerText.includes('请手动复制注册链接')`);
  await js(`btn('作废').click()`);
  await wait(`document.body.innerText.includes('已作废') && [...document.querySelectorAll('button')].filter(b => b.textContent === '作废').length === 1`);
  await js(`fixture.denied='revoke'; btn('作废').click()`);
  await wait(hidden);
  await js(`fixture.denied=''; fixture.remount()`);
  await expand();
  await js(`fixture.denied='create'; fill(0,'拒绝创建'); document.querySelector('form').requestSubmit()`);
  await wait(hidden);
  assert.equal(await js('fixture.clipboard.length'), 1, 'denied create copied a link');
  await js(`fixture.denied=''; fixture.remount()`);
  await expand();
  await js(`fixture.denied='list'; btn('刷新列表').click()`);
  await wait(hidden);
  await js(`fixture.denied=''; fixture.remount()`);
  await expand();
  await js(`fixture.empty=true; btn('刷新列表').click()`);
  await wait(`document.body.innerText.includes('暂无已创建的邀请码')`);
  await js(`fixture.failCopy=false; fill(0,'切换账号'); document.querySelector('form').requestSubmit()`);
  await wait(`fixture.requests.length === 3`);
  await js(`fixture.unmount(); fixture.release()`);
  assert.equal(await js('fixture.clipboard.length'), 1, 'stale create copied after account switch');
  console.log('PASS Electron invite UI: authorization, denial, retry, responsive layout, limits, clipboard, duplicate submit, revoke, account switch');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
