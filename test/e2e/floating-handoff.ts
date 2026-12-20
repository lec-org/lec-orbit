// bun run test:e2e:official-apps
import { app, BrowserWindow } from 'electron';
import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { FloatingBallController } from '../../electron/windows/floatingBallController';
import type { MiniAppContainerManager } from '../../electron/miniapp/containerManager';

export async function checkFloatingHandoff(manager: MiniAppContainerManager, dir: string) {
  const appId = 'orbit-floating-ball';
  const htmlPath = join(dir, 'index.html');
  const preload = join(dir, 'preload.js');
  writeFileSync(htmlPath, '<html><body style="background:transparent"></body></html>');
  writeFileSync(preload, '');
  const config = { floatingBallEnabled: true };
  const ball = new FloatingBallController(
    { get: () => config } as never, preload, { htmlPath }, () => null, () => true, () => 'system',
  );
  manager.onRuntimeChanged(({ apps }) => ball.syncOfficialBall(apps));
  async function launch() {
    await manager.launch({ appId });
    const overlay = BrowserWindow.getAllWindows().find(win => win.contentView.children.length)!;
    const wc = (overlay.contentView.children[0] as Electron.WebContentsView).webContents;
    if (manager.getRuntimeSnapshot().apps[0].loading) await once(wc, 'did-stop-loading');
    assert(!manager.getRuntimeSnapshot().apps[0].error);
    assert.equal(await wc.executeJavaScript('typeof window.orbitSDK.overlay.close'), 'function');
    return { overlay, wc };
  }
  ball.syncFloatingBallVisibility();
  const [original] = BrowserWindow.getAllWindows();
  await once(original, 'ready-to-show');
  assert(original.isVisible());
  const { overlay, wc } = await launch();
  assert(original.isDestroyed());
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  let createdDuringReload = 0;
  const countWindows = () => { createdDuringReload++; };
  app.on('browser-window-created', countWindows);
  const reloaded = once(wc, 'did-stop-loading');
  manager.reload(appId);
  await reloaded;
  app.off('browser-window-created', countWindows);
  assert.equal(createdDuringReload, 0, 'Reload must keep the official ball in control');
  assert(!manager.getRuntimeSnapshot().apps[0].error);

  const created = once(app, 'browser-window-created');
  const closed = once(overlay, 'closed');
  await wc.executeJavaScript('setTimeout(() => window.orbitSDK.overlay.close(), 0); void 0');
  const [, restored] = await created;
  await closed;
  if (!restored.isVisible()) await once(restored, 'ready-to-show');
  assert(restored.isVisible());
  assert.equal(BrowserWindow.getAllWindows().length, 1);

  // Keep a main window for the intentionally disabled case, where no replacement is expected.
  const main = new BrowserWindow({ show: false });
  await launch();
  config.floatingBallEnabled = false;
  manager.close(appId);
  assert(restored.isDestroyed());
  assert.deepEqual(BrowserWindow.getAllWindows().map(win => win.id), [main.id]);
  ball.markQuitting();
}
