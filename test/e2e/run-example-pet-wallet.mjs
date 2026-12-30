import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildExampleExtensions } from './build-example-extensions.mjs';

const electron = process.env.ORBIT_ELECTRON_PATH || (await import('electron')).default;

const dir = await mkdtemp(join(tmpdir(), 'orbit-example-pet-wallet-'));
try {
  await buildExampleExtensions(dir, 'desktop-pet');
  const bundle = await Bun.build({
    entrypoints: ['./test/e2e/example-pet-wallet.ts', './electron/miniapp/miniAppPreload.ts'],
    external: ['electron'], target: 'node', format: 'cjs', outdir: dir, naming: '[name].cjs',
  });
  if (!bundle.success) throw new AggregateError(bundle.logs, 'Electron 测试编译失败');
  const headless = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
  const child = Bun.spawn([
    electron, ...(headless ? ['--ozone-platform=headless', '--disable-gpu'] : []),
    join(dir, 'example-pet-wallet.cjs'),
  ], {
    env: { ...process.env, ORBIT_OVERLAY_TEST_DIR: dir, ORBIT_TEST_ROOT: dir,
      ORBIT_TEST_PRELOAD: join(dir, 'miniAppPreload.cjs') },
    stdout: 'inherit', stderr: 'inherit', timeout: 25_000,
  });
  const code = await child.exited;
  const result = (await readFile(join(dir, 'result.txt'), 'utf8')).trim();
  console.log(result);
  if (code !== 0 || !result.startsWith('PASS ')) throw new Error(`桌宠钱包测试失败（退出码 ${code}）`);
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
