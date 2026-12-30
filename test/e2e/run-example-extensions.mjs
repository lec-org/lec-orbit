import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildExampleExtensions } from './build-example-extensions.mjs';

const electron = process.env.ORBIT_ELECTRON_PATH || (await import('electron')).default;

const dir = await mkdtemp(join(tmpdir(), 'orbit-example-extensions-'));
try {
  const apps = ['desktop-pet', 'floating-ball'];
  await buildExampleExtensions(dir, ...apps);
  const bundle = await Bun.build({
    entrypoints: ['./test/e2e/example-extensions-smoke.ts', './electron/miniapp/miniAppPreload.ts'],
    external: ['electron'], target: 'node', format: 'cjs', outdir: dir, naming: '[name].cjs',
  });
  if (!bundle.success) throw new AggregateError(bundle.logs, 'Electron 测试编译失败');
  for (const app of apps) {
    const profile = await mkdtemp(join(dir, `${app}-`));
    const args = [electron, `--user-data-dir=${profile}`, join(dir, 'example-extensions-smoke.cjs')];
    const child = Bun.spawn(args, {
      env: { ...process.env, ORBIT_TEST_APP: app, ORBIT_OVERLAY_TEST_DIR: profile,
        ORBIT_TEST_ROOT: dir, ORBIT_TEST_PRELOAD: join(dir, 'miniAppPreload.cjs') },
      stdout: 'inherit', stderr: 'inherit', timeout: 30_000,
    });
    const code = await child.exited;
    const output = (await readFile(join(profile, 'result.txt'), 'utf8')).trim();
    console.log(output);
    if (code !== 0 || !output.split('\n').at(-1).startsWith('PASS Electron ')) {
      throw new Error(`${app} 冒烟测试失败（退出码 ${code}）`);
    }
  }
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
