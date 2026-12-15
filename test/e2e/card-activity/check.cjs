const assert = require('node:assert/strict');
const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

if (process.env.LIBGL_ALWAYS_SOFTWARE === '1') app.disableHardwareAcceleration();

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

  async function capture(name) {
    if (!process.env.ORBIT_UI_CAPTURE_DIR) return;
    await new Promise(resolve => setTimeout(resolve, 300));
    const image = await win.webContents.capturePage();
    assert.ok(!image.isEmpty(), `未能截取 ${name}`);
    await writeFile(path.join(process.env.ORBIT_UI_CAPTURE_DIR, `card-activity-${name}.png`), image.toPNG());
  }
  async function render(theme, view) {
    await js(`window.renderActivity('${theme}', '${view}'); new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
  }
  const overflow = `Array.from(document.querySelectorAll('main, ol, li, p, time, p button, p > span, p strong'))
    .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.innerText)`;
  const messages = `Array.from(document.querySelectorAll('ol > li > p'), p => ({
    text: p.textContent,
    mentions: Array.from(p.querySelectorAll('button'), button => button.textContent),
    changes: Array.from(p.querySelectorAll('strong'), el => el.textContent),
    cards: Array.from(p.querySelectorAll('span[title]'), el => el.title),
  }))`;

  await win.loadURL(process.argv.at(-1));
  await wait(`!!document.querySelector('ol[aria-label="近期卡牌动态"]')`);
  const pending = await js(messages);
  assert.ok(pending.every(p => !p.mentions.length), '目录未到达前不应可点击');
  assert.equal(pending[0].text, '已使用「顺手牵羊」；顾清（guqing）：扣除 30 分钟；周予安（zhouyuan）：增加 30 分钟');
  assert.match(pending[1].text, /林清扬（linqingyang.researchanddevelopment）/);
  await js('window.setActivityDirectory(true)');
  await wait(`!!document.querySelector('ol p button')`);
  const rows = await js(`Array.from(document.querySelectorAll('ol > li'), row => ({
    label: row.querySelector('strong').textContent,
    at: row.querySelector('time')?.dateTime ?? null,
    text: row.textContent,
    cards: Array.from(row.querySelectorAll('ul[aria-label="抽到的卡牌"] > li'), card => card.textContent),
  }))`);
  assert.deepEqual(rows.map(row => row.label), [
    '单抽', '十连抽卡', '使用卡牌', '使用卡牌', '赠送', '批量融卡', '融卡', '拆卡', '防御', '互动', '抽卡', '卡牌动态', '卡牌动态',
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
  assert.match(rows[3].text, /铁索连环生效，增加 30 分钟。/);
  assert.match(rows.at(-3).text, /抽卡成功/);
  assert.match(rows.at(-2).text, /已使用「再来亿次」，获得 2 次额外抽卡机会。/);
  assert.equal(rows.at(-1).at, null);
  assert.match(rows.at(-1).text, /时间未知.*已领取本周奖励。/);
  assert.ok(rows.slice(2).every(row => row.cards.length === 0), '没有抽卡明细时应保留原文，不推测卡牌');

  const rich = await js(messages);
  assert.deepEqual(rich[0].changes, ['扣除 30 分钟', '增加 30 分钟']);
  assert.deepEqual(rich[0].cards, ['R · 顺手牵羊']);
  assert.doesNotMatch(rich[0].text, /旧客户端|guqing|zhouyuan/);
  assert.deepEqual(rich[1].changes, ['增加 30 分钟', '增加 30 分钟']);
  assert.deepEqual(rich[5].cards, ['N · 仁王盾', 'N · 加速']);
  assert.deepEqual(rich[6].cards, ['R · 顺手牵羊', 'SSR · 无懈可击']);
  assert.deepEqual(rich.slice(0, 8).map(p => p.mentions.length), [2, 2, 1, 0, 0, 0, 1, 1]);
  await wait(`document.querySelectorAll('ol p button img').length === 7 && Array.from(document.querySelectorAll('ol p button img')).every(img => img.naturalWidth > 0)`);

  const inks = [];
  for (const [theme, width, height] of [['light', 1080, 940], ['dark', 360, 1200], ['dark', 1080, 940], ['light', 360, 1200]]) {
    win.setContentSize(width, height);
    await wait(`Math.abs(innerWidth - ${width}) <= 2`);
    await render(theme, 'events');
    const layout = await js(`(() => {
      const list = document.querySelector('ol');
      const color = el => getComputedStyle(el).color;
      const palette = Object.fromEntries(Array.from(list.querySelectorAll('ul > li > span:first-child'), chip => [chip.textContent, color(chip)]));
      const labels = Array.from(list.querySelectorAll('p > span[title]'));
      const effects = list.querySelectorAll('p strong');
      return {
        width: list.clientWidth,
        palette,
        rarities: labels.map(label => label.title.split(' · ')[0]),
        matches: labels.every(label => color(label) === palette[label.title.split(' · ')[0]]),
        inks: [color(list.querySelector('p')), ...Array.from(effects, color)],
        overflow: ${overflow},
      };
    })()`);
    assert.deepEqual(layout.overflow, [], `${width}px 下动态区不应横向溢出`);
    assert.ok(layout.width <= 800, '宽屏下动态不应铺满整个页面');
    assert.equal(new Set(Object.values(layout.palette)).size, 4, '四种稀有度应能按颜色区分');
    assert.equal(new Set(layout.rarities).size, 4);
    assert.ok(layout.matches, '正文卡名与抽卡明细的稀有度配色应一致');
    assert.equal(new Set(layout.inks.slice(0, 3)).size, 3, '正文及正、负数值应互相可辨');
    assert.equal(layout.inks[2], layout.inks[3], '新旧回执的加时颜色应一致');
    inks.push(layout.palette.SSR);
    await capture(`${theme}-${width}`);

    if (inks.length <= 2) {
      // 同名的另一位成员排在目录第一项；验证新、旧记录点开的是相应 handle 的真实名片。
      const position = width === 1080 ? 0 : 2;
      await js('window.setActivityAttendance(false)');
      await js(`document.querySelectorAll('ol p')[${position}].querySelector('button').click()`);
      await wait(`document.querySelector('[role=dialog][data-open]')?.innerText.includes('@guqing')`);
      const offline = await js(`document.querySelector('[role=dialog]').innerText`);
      assert.match(offline, /成员名片/);
      assert.match(offline, /暂未打卡/, '@guqing 不能借用同名 @another.gu 的在岗状态');
      assert.match(offline, /暂无记录/, '@guqing 不能借用同名 @another.gu 的周榜记录');
      assert.doesNotMatch(offline, /工作室专注中|本周第/);
      await capture(`profile-${theme}-${width}`);
      await js('window.setActivityAttendance(true)');
      await wait(`document.querySelector('[role=dialog][data-open]')?.innerText.includes('工作室专注中')`);
      const online = await js(`document.querySelector('[role=dialog]').innerText`);
      assert.match(online, /@guqing/);
      assert.match(online, /已专注 12 分钟/);
      assert.match(online, /2 小时 30 分/);
      assert.match(online, /本周第 2 名/);
      await js(`document.querySelector('[role=dialog] button[aria-label=关闭]').click()`);
      await wait(`!document.querySelector('[role=dialog]')`);
    }

    await render(theme, 'edgeCases');
    assert.deepEqual(await js(overflow), [], `${width}px 下长名、长卡名或未知成员不能撑开列表`);
    if (width === 360) await capture(`edge-${theme}-${width}`);
  }
  assert.notEqual(inks[0], inks[1], '明暗主题应切换 SSR 标签文字色');
  const edge = await js(messages);
  assert.deepEqual(edge.map(p => p.mentions.length), [1, 2, 2, 0, 0, 0, 0, 1, 0]);
  assert.deepEqual(edge[0].changes, ['扣除 30 分钟']);
  assert.deepEqual(edge[1].changes, ['获得 30 分钟', '增加 30 分钟']);
  assert.deepEqual(edge[3].cards, [], '近似卡名不是图鉴中的卡');
  assert.deepEqual(edge[3].changes, ['扣除 3 分钟']);
  assert.deepEqual(edge[4].changes, []);
  assert.equal(edge[5].text, '<img src=x onerror="alert(1)">顾清（guqing）：<b>原文</b>');
  assert.equal(edge[6].text, '顾清（guqing）：<b>文字</b>；顾清（gone）；顾清（guqing）（unlisted）；顾清');
  assert.equal(await js(`document.querySelectorAll('ol p > img, ol p > b').length`), 0);
  assert.deepEqual(edge[7].changes, ['增加 1 分 1 秒', '扣除 25 秒']);
  assert.match(edge[7].text, /时长不变/);
  await render('dark', 'empty');
  await wait(`document.body.innerText.includes('暂无卡牌动态') && !document.querySelector('ol')`);
  console.log('PASS 卡牌动态：抽卡明细、结构化结算与旧文案、稀有度、正负时长、成员名片、同名与伪装、未知成员、长名、空态、明暗 × 宽窄屏');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
