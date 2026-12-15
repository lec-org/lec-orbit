const assert = require('node:assert/strict');
const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1080, height: 900, show: false,
    webPreferences: { backgroundThrottling: false, offscreen: true },
  });
  const js = code => win.webContents.executeJavaScript(code);
  async function wait(code) {
    for (let i = 0; i < 100; i++) {
      if (await js(code)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error(`卡牌动态渲染超时：${code}；${await js('document.body.innerText')}`);
  }

  await win.loadURL(process.argv.at(-1));
  await wait(`!!document.querySelector('ol[aria-label="近期卡牌动态"]')`);
  const rows = await js(`Array.from(document.querySelectorAll('ol > li'), row => ({
    label: row.querySelector('strong').textContent,
    at: row.querySelector('time')?.dateTime ?? null,
    text: row.textContent,
    cards: Array.from(row.querySelectorAll('ul[aria-label="抽到的卡牌"] > li'), card => card.textContent),
  }))`);
  assert.deepEqual(rows.map(row => row.label), [
    '单抽', '十连抽卡', '使用卡牌', '赠送', '批量融卡', '融卡', '拆卡', '防御', '互动', '抽卡', '卡牌动态', '卡牌动态',
  ]);
  assert.equal(rows[0].at, '2026-12-15T17:22:00');
  assert.deepEqual(rows[0].cards, ['R时间胶囊']);
  assert.doesNotMatch(rows[0].text, /抽卡获得|保底|捕获明光|×1/);
  assert.match(rows[1].text, /共 10 张/);
  assert.doesNotMatch(rows[0].text, /当前图鉴/);
  assert.match(rows[1].text, /稀有度按当前图鉴显示/);
  assert.match(rows[1].text, /SSR 保底/);
  assert.match(rows[1].text, /捕获明光 1 次/);
  assert.doesNotMatch(rows[1].text, /十连抽卡成功|额外|11 张/);
  assert.deepEqual(rows[1].cards, ['SSR五谷丰登', 'N加速×3', 'SR天使卡', 'N仁王盾×2', 'SSR无懈可击', 'R时间胶囊', 'N减时长']);
  assert.match(rows[2].text, /铁索连环生效，增加 30 分钟。/);
  assert.match(rows.at(-3).text, /抽卡成功/);
  assert.match(rows.at(-2).text, /已使用「再来亿次」，获得 2 次额外抽卡机会。/);
  assert.equal(rows.at(-1).at, null);
  assert.match(rows.at(-1).text, /时间未知.*已领取本周奖励。/);
  assert.ok(rows.slice(2).every(row => row.cards.length === 0), '没有抽卡明细时应保留原文，不推测卡牌');

  const inks = [];
  for (const [theme, width, height] of [['light', 1080, 900], ['dark', 360, 1100]]) {
    win.setContentSize(width, height);
    await wait(`Math.abs(innerWidth - ${width}) <= 2`);
    await js(`window.renderActivity('${theme}'); new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
    const layout = await js(`(() => {
      const list = document.querySelector('ol');
      const colors = Array.from(list.querySelectorAll('ul > li'), card => getComputedStyle(card.firstElementChild).color);
      return {
        width: list.clientWidth,
        colors,
        overflow: [...document.querySelectorAll('main, ol, li, p, time')].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.innerText),
      };
    })()`);
    assert.deepEqual(layout.overflow, [], `${width}px 下动态区不应横向溢出`);
    assert.ok(layout.width <= 800, '宽屏下动态不应铺满整个页面');
    assert.equal(new Set(layout.colors).size, 4, '四种稀有度应能按颜色区分');
    inks.push(layout.colors[1]);
    if (process.env.ORBIT_UI_CAPTURE_DIR) {
      await new Promise(resolve => setTimeout(resolve, 300));
      const image = await win.webContents.capturePage();
      await writeFile(path.join(process.env.ORBIT_UI_CAPTURE_DIR, `card-activity-${theme}-${width}.png`), image.toPNG());
    }
  }
  assert.notEqual(inks[0], inks[1], '明暗主题应切换 SSR 标签文字色');
  await js(`window.renderActivity('dark', true)`);
  await wait(`document.body.innerText.includes('暂无卡牌动态') && !document.querySelector('ol')`);
  console.log('PASS 卡牌动态：单抽、十连、重复牌、保底和捕获明光、旧记录、空态、宽窄屏与明暗主题');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
