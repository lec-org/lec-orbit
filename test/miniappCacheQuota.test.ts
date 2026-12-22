import { describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MiniAppPackageManager } from '../electron/miniapp/packageManager';
import { sha256Hex } from '../electron/miniapp/zipExtractor';
import { LocalDB } from '../electron/storage/localDb';
import { OrbitAppManifestSchema } from '../src/shared/miniapp';
import { buildTestZip } from './helpers/miniappZip';

function manifestJson(appId: string): string {
  return JSON.stringify({
    schemaVersion: 1,
    id: appId,
    name: `测试应用 ${appId}`,
    version: '1.0.0',
    type: 'minigame',
    engine: 'unity',
    entry: 'index.html',
  });
}

function buildAppZip(appId: string, payloadBytes = 300): Buffer {
  return buildTestZip([
    { name: 'orbit.manifest.json', content: manifestJson(appId) },
    { name: 'index.html', content: 'x'.repeat(payloadBytes) },
  ]);
}

function writeInstalledDir(dir: string, appId: string, payloadBytes = 300): string {
  const installDir = path.join(dir, 'mini-apps', appId, 'build-cached');
  fs.mkdirSync(installDir, { recursive: true });
  fs.writeFileSync(path.join(installDir, 'orbit.manifest.json'), manifestJson(appId));
  fs.writeFileSync(path.join(installDir, 'index.html'), 'x'.repeat(payloadBytes));
  return installDir;
}

describe('miniapp package cache quota', () => {
  test('安装超配额时按 lastOpenedAt 自动淘汰最久未用缓存，并保留运行中应用与孤儿清理', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-cache-quota-'));
    const db = new LocalDB(dir, ':memory:');
    // 每个应用实际约 450 字节；配额 1000 字节，安装第三个后会超过并淘汰最旧的 old-game。
    const manager = new MiniAppPackageManager(dir, db, [], undefined, 1000);
    const oldDir = writeInstalledDir(dir, 'old-game');
    const mountedDir = writeInstalledDir(dir, 'mounted-game');
    const orphanDir = path.join(dir, 'mini-apps', 'orphan-game');
    fs.mkdirSync(orphanDir, { recursive: true });
    fs.writeFileSync(path.join(orphanDir, 'leftover.bin'), Buffer.alloc(16));
    const manifestFor = (appId: string) => OrbitAppManifestSchema.parse(JSON.parse(manifestJson(appId)));
    const baseRecord = {
      version: '1.0.0',
      sha256: 'a'.repeat(64),
      sizeBytes: 450,
      manifest: manifestFor('old-game'),
    };
    db.upsertInstalledApp({ ...baseRecord, appId: 'old-game', installDir: oldDir, installedAt: 1000, lastOpenedAt: 1000 });
    db.upsertInstalledApp({
      ...baseRecord,
      appId: 'mounted-game',
      installDir: mountedDir,
      manifest: manifestFor('mounted-game'),
      installedAt: 2000,
      lastOpenedAt: 2000,
    });
    manager.mountInstalledDir('mounted-game', mountedDir);

    const freshZip = buildAppZip('fresh-game');
    const download = spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(new Uint8Array(freshZip), {
        headers: { 'Content-Length': String(freshZip.length) },
      }));
    try {
      const fresh = await manager.ensureRemoteInstalled({
        appId: 'fresh-game',
        version: '1.0.0',
        bundleUrl: 'https://example.com/fresh-game.zip',
        bundleSha256: sha256Hex(freshZip),
      });

      expect(manager.getInstalled('old-game')).toBeNull();
      expect(fs.existsSync(path.join(dir, 'mini-apps', 'old-game'))).toBe(false);
      expect(fs.existsSync(orphanDir)).toBe(false);
      expect(manager.getInstalled('mounted-game')?.installDir).toBe(mountedDir);
      expect(fs.existsSync(mountedDir)).toBe(true);
      expect(manager.getInstalled('fresh-game')?.installDir).toBe(fresh.installDir);
      expect(fs.existsSync(fresh.installDir)).toBe(true);
    } finally {
      download.mockRestore();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
