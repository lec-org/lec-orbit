import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const electron = process.env.ORBIT_ELECTRON_PATH || (await import('electron')).default;
const python = process.platform === 'win32' ? Bun.which('python') : Bun.which('python3') || Bun.which('python');
if (!python) throw new Error('需要 Python 3 来构建官方桌宠包');
const packageBuild = Bun.spawn([python, 'official-apps/build.py', 'desktop-pet'], { stdout: 'inherit', stderr: 'inherit' });
if (await packageBuild.exited !== 0) throw new Error('官方桌宠打包失败');

const dir = await mkdtemp(join(tmpdir(), 'orbit-official-pet-wallet-'));
try {
  const bundle = await Bun.build({
    entrypoints: ['./test/e2e/official-pet-wallet.ts', './electron/miniapp/miniAppPreload.ts'],
    external: ['electron'], target: 'node', format: 'cjs', outdir: dir, naming: '[name].cjs',
  });
  if (!bundle.success) throw new AggregateError(bundle.logs, 'Electron 测试编译失败');
  const headless = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
  const child = Bun.spawn([
    electron, ...(headless ? ['--ozone-platform=headless', '--disable-gpu'] : []),
    join(dir, 'official-pet-wallet.cjs'),
  ], {
    env: { ...process.env, ORBIT_OVERLAY_TEST_DIR: dir, ORBIT_TEST_ROOT: process.cwd(),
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
