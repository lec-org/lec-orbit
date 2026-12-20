import { copyFile, mkdir, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// build.py writes dist beside itself. Keep each run's packages inside its test root.
export async function buildOfficialApps(root, ...apps) {
  const python = process.platform === 'win32' ? Bun.which('python') : Bun.which('python3') || Bun.which('python');
  if (!python) throw new Error('需要 Python 3 来构建官方应用包');
  const dir = join(root, 'official-apps');
  await mkdir(dir);
  for (const file of ['build.py', 'overlay.css', 'overlay.js']) {
    await copyFile(join('official-apps', file), join(dir, file));
  }
  for (const app of apps) {
    await symlink(resolve('official-apps', app), join(dir, app), 'junction');
  }
  const build = Bun.spawn([python, join(dir, 'build.py'), ...apps], { stdout: 'inherit', stderr: 'inherit' });
  if (await build.exited !== 0) throw new Error('官方应用打包失败');
}
