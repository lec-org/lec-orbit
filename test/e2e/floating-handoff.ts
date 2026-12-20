// Build with bun build --target=node --format=cjs --external electron.
// Run under Electron with ORBIT_OVERLAY_TEST_DIR set to an empty temporary directory.
import { app, BrowserWindow } from 'electron';
import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { FloatingBallController } from '../../electron/windows/floatingBallController';

const dir = process.env.ORBIT_OVERLAY_TEST_DIR;
if (!dir) throw new Error('Missing test profile');
app.setPath('userData', dir);
app.on('window-all-closed', () => {});
function finish(code: number, message: string) {
  writeFileSync(join(dir!, 'result.txt'), message);
  app.exit(code);
}
setTimeout(() => finish(1, 'Timed out'), 12000);
app.whenReady().then(async () => {
  const htmlPath = join(dir, 'index.html');
  const preload = join(dir, 'preload.js');
  writeFileSync(htmlPath, '<html><body style="background:transparent"></body></html>');
  writeFileSync(preload, '');
  const config = { floatingBallEnabled: true };
  const ball = new FloatingBallController(
    { get: () => config } as never, preload, { htmlPath }, () => null, () => true, () => 'system',
  );
  ball.syncFloatingBallVisibility();
  const [original] = BrowserWindow.getAllWindows();
  await once(original, 'ready-to-show');
  assert(original.isVisible());
  ball.setOfficialBallActive(true);
  assert(original.isDestroyed());
  assert.equal(BrowserWindow.getAllWindows().length, 0);
  ball.setOfficialBallActive(false);
  const [restored] = BrowserWindow.getAllWindows();
  await once(restored, 'ready-to-show');
  assert(restored.isVisible());
  ball.setOfficialBallActive(true);
  config.floatingBallEnabled = false;
  ball.setOfficialBallActive(false);
  assert(restored.isDestroyed());
  assert.equal(BrowserWindow.getAllWindows().length, 0);
  ball.markQuitting();
  finish(0, 'PASS floating handoff Electron ' + process.versions.electron);
}).catch(error => finish(1, String(error.stack)));
