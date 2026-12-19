const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 300, height: 300, frame: false, transparent: true, skipTaskbar: true, show: false,
    webPreferences: { backgroundThrottling: false },
  });
  const js = code => win.webContents.executeJavaScript(code);
  const chip = (title, text) => js(`document.querySelector('[title="${title}"]')?.textContent === '${text}'`);
  const innerRing = () => js('Boolean(document.querySelector(\x27svg[viewBox="0 0 240 240"] > g\x27))');
  async function until(check) {
    for (let i = 0; i < 80; i++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('周进度文案未同步');
  }
  await win.loadURL(process.argv.at(-1));
  await until(() => chip('本周总时长待同步', '待同步'));
  assert.equal(await innerRing(), false);

  await js('setWeeklySnapshot({ recordedDurationSeconds: 0, manualAdjustmentSeconds: 0 })');
  await until(() => chip('本周总时长 / 18h', '0.0/18h'));
  assert.equal(await innerRing(), true);

  await js('setWeeklySnapshot({ totalDurationSeconds: 16000 }, true)');
  await until(() => chip('本周总时长待同步', '待同步'));
  assert.equal(await innerRing(), false);

  await js('setWeeklySnapshot({ recordedDurationSeconds: 7200, manualAdjustmentSeconds: 0 }, true)');
  await until(() => chip('本周总时长 / 18h', '2.5/18h'));
  assert.equal(await innerRing(), true);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
