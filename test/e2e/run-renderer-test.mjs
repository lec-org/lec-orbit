// Renderer tests run in Electron with a disposable profile per fixture.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const FIXTURE_NAME_RE = /^[a-z0-9-]+$/;

export async function discoverFixtures(e2eRoot = path.resolve('test/e2e')) {
  const entries = await readdir(e2eRoot, { withFileTypes: true });
  return entries
    .filter(
      (entry) =>
        entry.isDirectory() &&
        FIXTURE_NAME_RE.test(entry.name) &&
        existsSync(path.join(e2eRoot, entry.name, 'index.html')) &&
        existsSync(path.join(e2eRoot, entry.name, 'check.cjs')),
    )
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function resolveFixtures(requestedArgs, availableFixtures) {
  if (availableFixtures.length === 0) {
    throw new Error('No Electron renderer fixtures found under test/e2e');
  }
  const requested =
    requestedArgs.length === 1 && requestedArgs[0] === '--all' ? [] : requestedArgs;
  if (requested.length === 0) {
    return [...availableFixtures];
  }
  const availableSet = new Set(availableFixtures);
  const selected = [];
  for (const name of requested) {
    if (!FIXTURE_NAME_RE.test(name) || !availableSet.has(name)) {
      throw new Error(`Unknown Electron fixture: ${name} (available: ${availableFixtures.join(', ')})`);
    }
    if (!selected.includes(name)) selected.push(name);
  }
  return selected;
}

async function runSingleFixture(electronBin, port, fixture) {
  const profile = await mkdtemp(path.join(tmpdir(), `orbit-${fixture}-`));
  try {
    const url = `http://127.0.0.1:${port}/test/e2e/${fixture}/index.html`;
    const args = [`--user-data-dir=${profile}`, `test/e2e/${fixture}/check.cjs`, url];
    if (process.env.ORBIT_E2E_NO_SANDBOX === '1') {
      args.unshift('--no-sandbox', '--enable-unsafe-swiftshader');
    }
    const child = spawn(electronBin, args, { stdio: 'inherit' });
    // Electron 收到终止信号后可能以 0 退出，不能把卡住的启动握手当作通过。
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      console.error(`Electron fixture timed out: ${fixture}`);
      child.kill();
    }, 60000);
    try {
      return await new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('exit', (code) => resolve(timedOut ? 1 : code ?? 1));
      });
    } finally {
      clearTimeout(timer);
    }
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function main() {
  const available = await discoverFixtures();
  const fixtures = resolveFixtures(process.argv.slice(2), available);
  const [{ createServer }, { default: react }, { default: electron }] = await Promise.all([
    import('vite'),
    import('@vitejs/plugin-react'),
    import('electron'),
  ]);
  const server = await createServer({
    configFile: false,
    plugins: [react()],
    resolve: {
      alias: { '@': path.resolve('src'), '@shared': path.resolve('src/shared') },
      dedupe: ['react', 'react-dom'],
    },
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'error',
  });
  try {
    await server.listen();
    const { port } = server.httpServer.address();
    for (const fixture of fixtures) {
      const code = await runSingleFixture(electron, port, fixture);
      if (code !== 0) {
        process.exitCode = code;
        return;
      }
    }
  } finally {
    await server.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
