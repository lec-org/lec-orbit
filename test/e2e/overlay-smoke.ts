// Bundle with bun build --target=node --format=cjs --external electron.
// Launch with ORBIT_OVERLAY_TEST_DIR set to a fresh temp folder.
import { app, WebContentsView, screen } from 'electron';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { createOverlay } from '../../electron/miniapp/overlay';

const dir = process.env.ORBIT_OVERLAY_TEST_DIR;
if (!dir) throw new Error('Missing isolated test directory');
app.setPath('userData', dir);
const report = (message: string, code: number) => {
  writeFileSync(join(dir, 'result.txt'), message);
  app.exit(code);
};
setTimeout(() => report('Timeout', 1), 10000);
app.whenReady().then(async () => {
  const view = new WebContentsView({ webPreferences: { sandbox: true, partition: 'overlay-smoke' } });
  view.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, cb) => cb({ cancel: true }));
  const { win, dispatch } = createOverlay(view, 120, 120);
  await view.webContents.loadURL('data:text/html,<body style="background:transparent"></body>');
  assert(win.isVisible());
  assert(!win.isFocused());
  assert(win.isAlwaysOnTop());
  dispatch({ action: 'setClickThrough', ignore: true });
  dispatch({ action: 'setClickThrough', ignore: false });
  dispatch({ action: 'resize', width: 192, height: 160 });
  assert.deepEqual(win.getContentSize(), [192, 160]);
  assert.deepEqual(view.getBounds(), { x: 0, y: 0, width: 192, height: 160 });
  assert.throws(() => dispatch({ action: 'resize', width: 900, height: 100 }));
  const edge = dispatch({ action: 'snapToEdge' });
  const bounds = win.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const offset = { left: bounds.x - area.x, top: bounds.y - area.y,
    right: area.x + area.width - bounds.x - bounds.width,
    bottom: area.y + area.height - bounds.y - bounds.height };
  assert(edge && Math.abs(offset[edge]) <= 1);
  dispatch({ action: 'startDrag' });
  await new Promise(resolve => setTimeout(resolve, 50));
  dispatch({ action: 'endDrag' });
  win.destroy();
  assert(win.isDestroyed());
  view.webContents.close();
  report('PASS Electron ' + process.versions.electron + ' ' + edge, 0);
}).catch(error => report(String(error.stack), 1));
