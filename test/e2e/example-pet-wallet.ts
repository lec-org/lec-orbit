// Run from the repository root: bun test/e2e/run-example-pet-wallet.mjs
import { app, BrowserWindow, dialog, type WebContents } from 'electron';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { MiniAppContainerManager, registerMiniAppProtocolScheme } from '../../electron/miniapp/containerManager';
import { OrbitAppManifestSchema } from '../../src/shared/miniapp';

const dir = process.env.ORBIT_OVERLAY_TEST_DIR!;
const root = process.env.ORBIT_TEST_ROOT!;
const appId = 'orbit-desktop-pet';
app.setPath('userData', dir);
registerMiniAppProtocolScheme();
app.on('window-all-closed', () => {});
const finish = (text: string, code: number) => {
  writeFileSync(join(dir, 'result.txt'), text);
  app.exit(code);
};
setTimeout(() => finish('Timeout', 1), 15_000);

app.whenReady().then(async () => {
  const installDir = join(root, 'example-extensions/dist/desktop-pet');
  const manifest = OrbitAppManifestSchema.parse(JSON.parse(readFileSync(join(installDir, 'orbit.manifest.json'), 'utf8')));
  const sha256 = createHash('sha256').update(readFileSync(join(installDir, '..', appId + '.lecapp'))).digest('hex');

  let userId = 'test-a';
  let walletUpdates = 0;
  const record = { appId, installDir, manifest, sha256 };
  const manager = new MiniAppContainerManager({
    notifyPetWalletChanged: () => { walletUpdates++; },
    getMainWindow: () => null,
    getAuthState: () => ({ authenticated: true, profile: { subject: userId } }),
    getScopeKey: () => 'test',
    getOrbitApiToken: async () => 'mock-token',
    packageManager: {
      getInstalled: () => record, findBuiltin: () => null,
      mountInstalledDir() {}, releaseInstalledDir: async () => {},
    },
    localDb: {
      getAppPref: () => ({ grantedScopes: [...manifest.permissions.scopes] }),
      setAppPref() {},
    },
    miniAppPreloadPath: process.env.ORBIT_TEST_PRELOAD!,
  } as any);
  manager.registerSdkIpcHandlers();

  let failureBeforePost = false;
  let confirmation = '';
  let confirmCount = 0;
  let onConfirm: (() => void) | undefined;
  let price = 2;
  let balance = 20;
  let awaitsReceipt = false;
  let sendReceipt: (() => void) | undefined;
  const posts: Array<{ foodId: string; requestKey: string; expectedCostCoins: number }> = [];
  const profile = () => ({
    profile: { userId, level: 1, satiety: 60 },
    coinBalance: balance,
    foods: [{ id: 'snack', name: '饼干', costCoins: price }],
  });
  dialog.showMessageBox = async (...args) => {
    confirmation = (args.at(-1) as Electron.MessageBoxOptions).message;
    confirmCount++;
    onConfirm?.();
    return { response: 1, checkboxChecked: false };
  };
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/overlay-release')) return Response.json({ sha256 });
    if (path === '/api/v1/bot/pet/profile') {
      if (failureBeforePost) throw new Error('fixture offline');
      return Response.json(profile());
    }
    assert.equal(path, '/api/v1/bot/pet/feed/confirmed');
    const body = JSON.parse(String(init?.body));
    posts.push(body);
    if (body.expectedCostCoins !== price) return Response.json({ error: '食物价格已变' }, { status: 412 });
    if (awaitsReceipt) await new Promise<void>(resolve => { sendReceipt = resolve; });
    balance -= price;
    return Response.json({ ...profile(), alreadyProcessed: false, reaction: { speech: 'Yum' } });
  };

  async function until(check: () => boolean | Promise<boolean>) {
    for (let i = 0; i < 150; i++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Timed out: ' + check.toString());
  }
  async function launch(): Promise<WebContents> {
    await manager.launch({ appId });
    const win = BrowserWindow.getAllWindows()[0];
    const wc = (win.contentView.children[0] as Electron.WebContentsView).webContents;
    await until(() => wc.executeJavaScript('Boolean(document.querySelector("#foods button:enabled"))'));
    return wc;
  }
  const click = (wc: WebContents) => wc.executeJavaScript('document.querySelector("#foods button").click()');
  const waitText = (wc: WebContents, selector: string, value: string) => until(() =>
    wc.executeJavaScript(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(value)})`));

  let wc = await launch();
  failureBeforePost = true;
  await click(wc);
  await waitText(wc, '#status', '投喂未提交，未扣款');
  assert.equal(confirmCount, 0);
  assert.equal(posts.length, 0);
  assert.equal(await wc.executeJavaScript('localStorage.length'), 0);

  failureBeforePost = false;
  onConfirm = () => { price = 3; };
  await click(wc);
  await waitText(wc, '#status', '食物价格已变，本次未扣款');
  await waitText(wc, '#foods button', '饼干 · 3');
  assert.match(confirmation, /花费 2 乐币/);
  assert.equal(posts[0].expectedCostCoins, 2);
  assert.equal(balance, 20);
  assert.equal(walletUpdates, 0);

  onConfirm = undefined;
  awaitsReceipt = true;
  await click(wc);
  await until(() => Boolean(sendReceipt));
  assert.match(confirmation, /花费 3 乐币/);
  await wc.executeJavaScript('window.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape"}))');
  await until(() => wc.isDestroyed());
  const updated = await launch();
  await waitText(updated, '#balance', '余额 20');
  sendReceipt!();
  await waitText(updated, '#balance', '余额 17');
  assert.equal(walletUpdates, 1);
  assert.equal(posts[1].expectedCostCoins, 3);

  sendReceipt = undefined;
  await click(updated);
  await until(() => Boolean(sendReceipt));
  userId = 'test-b';
  manager.closeOverlays();
  sendReceipt!();
  await until(() => balance === 14);
  await new Promise(resolve => setTimeout(resolve, 75));
  assert.equal(walletUpdates, 1);
  finish('PASS example pet UI, price and closed-window wallet invalidation with mock server', 0);
}).catch(error => finish(String(error.stack), 1));
