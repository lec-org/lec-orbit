import { expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MiniAppPackageManager } from '../electron/miniapp/packageManager';
import { LocalDB } from '../electron/storage/localDb';
import type { MiniAppInstallProgress } from '../src/shared/miniapp';
import { buildTestZip, VALID_MANIFEST } from './helpers/miniappZip';

const request = {
  appId: 'demo-game',
  version: '1.0.0',
  bundleUrl: 'https://example.com/demo-game.zip',
};
const zip = new Uint8Array(buildTestZip([
  { name: 'orbit.manifest.json', content: VALID_MANIFEST },
  { name: 'index.html', content: '<h1>ok</h1>', deflate: true },
]));

async function withPackageManager(
  run: (manager: MiniAppPackageManager, db: LocalDB, appsDir: string) => Promise<void>,
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-install-race-'));
  const db = new LocalDB(dir, ':memory:');
  const manager = new MiniAppPackageManager(dir, db, []);
  try {
    await run(manager, db, path.join(dir, 'mini-apps'));
  } finally {
    db.close();
    fs.rmSync(dir, { force: true, recursive: true });
  }
}

test('clearAllCache cancels active and queued installs and holds retries until cleanup', async () => {
  await withPackageManager(async (manager, db, appsDir) => {
    const tempZip = path.join(appsDir, request.appId, `${request.version}.download.tmp`);
    const zipOpened = Promise.withResolvers<void>();
    const removeStarted = Promise.withResolvers<void>();
    const finishRemoving = Promise.withResolvers<void>();
    const originalCreateWriteStream = fs.createWriteStream.bind(fs);
    const originalRm = fs.promises.rm.bind(fs.promises);
    const writes = spyOn(fs, 'createWriteStream').mockImplementation((file, options) => {
      const stream = originalCreateWriteStream(file, options);
      if (file === tempZip) stream.once('open', zipOpened.resolve);
      return stream;
    });
    const removes = spyOn(fs.promises, 'rm').mockImplementation(async (file, options) => {
      if (file === tempZip) {
        removeStarted.resolve();
        await finishRemoving.promise;
      }
      return originalRm(file, options);
    });
    const signals: AbortSignal[] = [];
    const download = spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      signals.push(init!.signal!);
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(zip);
        },
      }));
    });
    const upsert = spyOn(db, 'upsertInstalledApp');
    const terminalEvents: MiniAppInstallProgress[] = [];
    const reportProgress = (event: MiniAppInstallProgress) => {
      if (event.stage === 'error' || event.stage === 'done') terminalEvents.push(event);
    };
    const otherAppStarted = Promise.withResolvers<void>();
    try {
      const installs = Promise.allSettled([
        manager.ensureRemoteInstalled(request, reportProgress),
        manager.ensureRemoteInstalled(request, reportProgress),
        manager.ensureRemoteInstalled(
          { ...request, appId: 'other-game' },
          (event) => {
            if (event.stage === 'downloading') otherAppStarted.resolve();
            reportProgress(event);
          },
        ),
      ]);
      await Promise.all([zipOpened.promise, otherAppStarted.promise]);
      expect(fs.existsSync(tempZip)).toBe(true);

      const clear = manager.clearAllCache();
      download.mockImplementation(async () => new Response(zip));
      const retry = manager.ensureRemoteInstalled(request);
      await removeStarted.promise;

      expect(signals).toHaveLength(2);
      expect(signals.every((signal) => signal.aborted)).toBe(true);
      expect(download).toHaveBeenCalledTimes(2);
      expect(fs.existsSync(tempZip)).toBe(true);
      expect(upsert).not.toHaveBeenCalled();

      finishRemoving.resolve();
      await clear;
      expect(fs.readdirSync(appsDir)).toEqual([]);
      expect(db.listInstalledApps()).toEqual([]);
      expect((await installs).map(({ status }) => status)).toEqual(['rejected', 'rejected', 'rejected']);
      expect(terminalEvents.map(({ stage }) => stage)).toEqual(['error', 'error', 'error']);
      expect(await retry).toMatchObject({ appId: request.appId });
      expect(upsert).toHaveBeenCalledTimes(1);
    } finally {
      finishRemoving.resolve();
      await manager.clearAllCache();
      upsert.mockRestore();
      download.mockRestore();
      removes.mockRestore();
      writes.mockRestore();
    }
  });
});

test('uninstall waits for cleanup when an install has published its directory', async () => {
  await withPackageManager(async (manager, db, appsDir) => {
    const appDir = path.join(appsDir, request.appId);
    const installDir = path.join(appDir, request.version);
    const tempZip = `${installDir}.download.tmp`;
    const published = Promise.withResolvers<void>();
    const finishRemoving = Promise.withResolvers<void>();
    const originalRm = fs.promises.rm.bind(fs.promises);
    const removes = spyOn(fs.promises, 'rm').mockImplementation(async (file, options) => {
      if (file === tempZip) {
        published.resolve();
        await finishRemoving.promise;
      }
      return originalRm(file, options);
    });
    const upsert = spyOn(db, 'upsertInstalledApp');
    const download = spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(zip));
    let filesAtError: string[] | undefined;
    try {
      const install = manager.ensureRemoteInstalled(request, (event) => {
        if (event.stage === 'error') filesAtError = fs.readdirSync(appDir);
      });
      const settled = Promise.allSettled([install]);
      await published.promise;
      expect(fs.readdirSync(appDir).some((dir) => fs.existsSync(path.join(appDir, dir, 'index.html')))).toBe(true);

      const removalStates: string[][] = [];
      const uninstall = manager.uninstall(request.appId, () =>
        removalStates.push(fs.readdirSync(appDir)));
      expect(removalStates).toEqual([]);
      finishRemoving.resolve();
      await uninstall;
      expect(removalStates).toEqual([[]]);
      expect(await settled).toEqual([
        { status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('安装已取消') }) },
      ]);

      expect(filesAtError).toEqual([]);
      expect(upsert).not.toHaveBeenCalled();
      expect(db.listInstalledApps()).toEqual([]);
      expect(fs.readdirSync(appsDir)).toEqual([]);
    } finally {
      finishRemoving.resolve();
      await manager.clearAllCache();
      upsert.mockRestore();
      download.mockRestore();
      removes.mockRestore();
    }
  });
});

test('restores previous same-version install when DB upsert fails and serves old content on old SHA reopen', async () => {
  await withPackageManager(async (manager, db, appsDir) => {
    const oldZip = new Uint8Array(buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: 'index.html', content: '<h1>old-build</h1>', deflate: true },
    ]));
    const newZip = new Uint8Array(buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: 'index.html', content: '<h1>new-build</h1>', deflate: true },
    ]));
    const { sha256Hex } = await import('../electron/miniapp/zipExtractor');
    const oldSha = sha256Hex(Buffer.from(oldZip));
    const newSha = sha256Hex(Buffer.from(newZip));
    expect(oldSha).not.toBe(newSha);

    const download = spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      return new Response(String(url).includes('new') ? newZip : oldZip);
    });
    const originalUpsert = db.upsertInstalledApp.bind(db);
    let failNextUpsert = false;
    const upsert = spyOn(db, 'upsertInstalledApp').mockImplementation((record) => {
      if (failNextUpsert) {
        failNextUpsert = false;
        throw new Error('simulated sqlite write failure');
      }
      return originalUpsert(record);
    });
    try {
      const first = await manager.ensureRemoteInstalled({
        ...request,
        bundleUrl: 'https://example.com/old.zip',
        bundleSha256: oldSha,
      });
      expect(first.sha256).toBe(oldSha);
      expect(fs.readFileSync(path.join(first.installDir, 'index.html'), 'utf8')).toBe('<h1>old-build</h1>');

      failNextUpsert = true;
      await expect(manager.ensureRemoteInstalled({
        ...request,
        bundleUrl: 'https://example.com/new.zip',
        bundleSha256: newSha,
      })).rejects.toThrow(/simulated sqlite write failure/);

      // DB still records old SHA and disk directory was rolled back to old content (with no leftover backup dir)
      expect(manager.getInstalled(request.appId)?.sha256).toBe(oldSha);
      expect(fs.readFileSync(path.join(first.installDir, 'index.html'), 'utf8')).toBe('<h1>old-build</h1>');
      expect(fs.readdirSync(path.join(appsDir, request.appId))).toEqual([path.basename(first.installDir)]);

      // Reopening with old SHA hits cache and serves old content without re-downloading
      const fetchCountBeforeReopen = download.mock.calls.length;
      const reopened = await manager.ensureRemoteInstalled({
        ...request,
        bundleUrl: 'https://example.com/old.zip',
        bundleSha256: oldSha,
      });
      expect(download.mock.calls.length).toBe(fetchCountBeforeReopen);
      expect(reopened.sha256).toBe(oldSha);
      expect(fs.readFileSync(path.join(reopened.installDir, 'index.html'), 'utf8')).toBe('<h1>old-build</h1>');
    } finally {
      upsert.mockRestore();
      download.mockRestore();
    }
  });
});

test.each(['1.0.0', '2.0.0'])('mounted lazy assets survive background preparation of %s until release', async (version) => {
  await withPackageManager(async (manager) => {
    const bundle = (v: string, level: string) => new Uint8Array(buildTestZip([
      { name: 'orbit.manifest.json', content: JSON.stringify({ ...JSON.parse(VALID_MANIFEST), version: v }) },
      { name: 'index.html', content: 'game' }, { name: 'levels/next.js', content: level },
    ]));
    const { sha256Hex } = await import('../electron/miniapp/zipExtractor');
    const download = spyOn(globalThis, 'fetch');
    const prepare = (v: string, level: string) => {
      const bytes = bundle(v, level);
      download.mockImplementation(async () => new Response(bytes));
      return manager.ensureRemoteInstalled({ ...request, version: v, bundleSha256: sha256Hex(Buffer.from(bytes)) });
    };
    try {
      const old = await prepare(request.version, 'old');
      manager.mountInstalledDir(request.appId, old.installDir);
      const next = await prepare(version, 'new');
      expect(fs.readFileSync(path.join(old.installDir, 'levels/next.js'), 'utf8')).toBe('old');
      expect(fs.readFileSync(path.join(next.installDir, 'levels/next.js'), 'utf8')).toBe('new');
      const released = manager.releaseInstalledDir(request.appId);
      manager.mountInstalledDir(request.appId, next.installDir);
      await released;
      expect(fs.existsSync(old.installDir)).toBe(false);
      await manager.releaseInstalledDir(request.appId);
      expect(manager.getInstalled(request.appId)?.installDir).toBe(next.installDir);
    } finally {
      download.mockRestore();
    }
  });
});

test('cancelInstall aborts active download, emits cancelled stage, cleans temp files, and allows clean retry', async () => {
  await withPackageManager(async (manager, db, appsDir) => {
    const zip = new Uint8Array(buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: 'index.html', content: '<h1>retry-ok</h1>', deflate: true },
    ]));
    const { sha256Hex } = await import('../electron/miniapp/zipExtractor');
    const { isMiniAppInstallCancelledError } = await import('../electron/miniapp/packageManager');
    const sha = sha256Hex(Buffer.from(zip));

    const downloadStarted = Promise.withResolvers<void>();
    let attempt = 0;
    const download = spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      attempt += 1;
      if (attempt === 1) {
        downloadStarted.resolve();
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(zip.subarray(0, 16));
            init?.signal?.addEventListener('abort', () => {
              controller.error(init.signal?.reason ?? new Error('aborted'));
            }, { once: true });
          },
        }), { headers: { 'content-length': String(zip.length) } });
      }
      return new Response(zip, { headers: { 'content-length': String(zip.length) } });
    });

    const events: MiniAppInstallProgress[] = [];
    try {
      const firstInstall = manager.ensureRemoteInstalled(
        { ...request, bundleSha256: sha },
        (progress) => events.push(progress),
      );
      await downloadStarted.promise;

      expect(manager.cancelInstall(request.appId)).toBe(true);
      expect(manager.cancelInstall(request.appId)).toBe(false);

      let caught: unknown;
      try {
        await firstInstall;
      } catch (err) {
        caught = err;
      }
      expect(isMiniAppInstallCancelledError(caught)).toBe(true);
      expect(events.at(-1)?.stage).toBe('cancelled');
      expect(db.listInstalledApps()).toEqual([]);
      const appDir = path.join(appsDir, request.appId);
      expect(fs.existsSync(appDir) ? fs.readdirSync(appDir) : []).toEqual([]);

      // Retry after user cancel succeeds cleanly with a fresh AbortController
      const retried = await manager.ensureRemoteInstalled({ ...request, bundleSha256: sha });
      expect(retried.sha256).toBe(sha);
      expect(fs.readFileSync(path.join(retried.installDir, 'index.html'), 'utf8')).toBe('<h1>retry-ok</h1>');
    } finally {
      download.mockRestore();
    }
  });
});
