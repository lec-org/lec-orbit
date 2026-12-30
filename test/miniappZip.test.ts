import { describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MiniAppPackageManager } from '../electron/miniapp/packageManager';
import {
  extractZipBundleSafely,
  inspectZipBundle,
  sha256Hex,
} from '../electron/miniapp/zipExtractor';
import { LocalDB } from '../electron/storage/localDb';
import type { MiniAppInstallProgress } from '../src/shared/miniapp';
import { buildTestZip, VALID_MANIFEST } from './helpers/miniappZip';

describe('miniapp zipExtractor & LocalDB v2', () => {
  test('公开 RustFS 构建包以无凭据请求下载并校验 SHA256', async () => {
    const zip = buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: 'index.html', content: '<h1>ok</h1>' },
    ]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-public-bundle-'));
    const db = new LocalDB(dir, ':memory:');
    const manager = new MiniAppPackageManager(dir, db, []);
    const download = spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      if (new Headers(init?.headers).has('authorization')) {
        return new Response(null, { status: 400 });
      }
      return new Response(new Uint8Array(zip), { headers: { 'Content-Length': String(zip.length) } });
    });
    try {
      // 旧调用方传入模拟 Token 时，公开下载仍必须省略鉴权头。
      const request = {
        appId: 'demo-game',
        version: '1.0.0',
        bundleUrl: 'https://drive.lecspace.top/orbit/miniapps/demo-game/1.0.0.zip',
        bundleSha256: sha256Hex(zip),
        authToken: 'test-orbit-api-token',
      };
      const progress: MiniAppInstallProgress[] = [];
      const tempZipPath = path.join(dir, 'mini-apps', request.appId, `${request.version}.download.tmp`);
      const [record, cachedRecord] = await Promise.all([
        manager.ensureRemoteInstalled(request, (event) => {
          progress.push(event);
          if (event.stage === 'verifying') {
            expect(fs.readFileSync(tempZipPath)).toEqual(zip);
          }
        }),
        manager.ensureRemoteInstalled(request),
      ]);
      expect(download).toHaveBeenCalledTimes(1);
      expect(cachedRecord).toEqual(record);
      expect(record.sha256).toBe(request.bundleSha256);
      expect(fs.readFileSync(path.join(record.installDir, 'index.html'), 'utf8')).toBe('<h1>ok</h1>');
      expect(progress[0]).toMatchObject({ stage: 'downloading', receivedBytes: 0, totalBytes: zip.length, percent: 0 });
      expect(progress.filter((event) => event.stage === 'downloading').at(-1)).toMatchObject({
        receivedBytes: zip.length,
        percent: 100,
      });
      expect(progress.map((event) => event.stage)).toContain('verifying');
      expect(progress.filter((event) => event.stage === 'extracting').at(-1)).toMatchObject({
        extractedFiles: 2,
        percent: 100,
      });
      expect(progress.at(-1)?.stage).toBe('done');
      expect(fs.readdirSync(path.dirname(record.installDir))).toEqual([path.basename(record.installDir)]);

      download.mockImplementationOnce(async () => new Response(new Uint8Array(zip)));
      await expect(manager.ensureRemoteInstalled({
        ...request,
        version: '1.0.1',
        verifyOverlay: async (_manifest, digest) => {
          expect(digest).toBe(request.bundleSha256);
          throw new Error('版本未上架');
        },
      })).rejects.toThrow('版本未上架');
      expect(manager.getInstalled(request.appId)?.installDir).toBe(record.installDir);
      expect(fs.existsSync(path.join(record.installDir, 'index.html'))).toBe(true);
      download.mockImplementationOnce(async () => new Response(new Uint8Array(zip)));
      const failureProgress: MiniAppInstallProgress[] = [];
      await expect(manager.ensureRemoteInstalled(
        { ...request, bundleSha256: '0'.repeat(64) },
        (event) => failureProgress.push(event),
      )).rejects.toThrow(/SHA256/);
      expect(failureProgress[0]).toMatchObject({ stage: 'downloading', percent: null });
      expect(failureProgress[0]?.totalBytes).toBeUndefined();
      expect(failureProgress.filter((event) => event.stage === 'downloading').at(-1)).toMatchObject({
        receivedBytes: zip.length,
        percent: null,
      });
      expect(failureProgress.at(-1)).toMatchObject({
        stage: 'error',
        percent: null,
        message: expect.stringContaining('SHA256'),
      });
      expect(fs.readdirSync(path.dirname(record.installDir))).toEqual([path.basename(record.installDir)]);
    } finally {
      download.mockRestore();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('正常解压 STORED + DEFLATE 混合包，并自动剥离单层包装目录', () => {
    const zip = buildTestZip([
      { name: 'my-folder/orbit.manifest.json', content: VALID_MANIFEST, deflate: true },
      { name: 'my-folder/index.html', content: '<!doctype html><h1>hi</h1>', deflate: true },
      { name: 'my-folder/Build/game.wasm.br', content: Buffer.from([1, 2, 3, 4]), deflate: false },
    ]);

    const destDir = path.join(os.tmpdir(), `orbit-zip-ok-${Date.now()}`);
    try {
      const result = extractZipBundleSafely(zip, destDir, {
        expectedSha256: sha256Hex(zip),
      });
      expect(result.manifest.id).toBe('demo-game');
      expect(result.stripPrefix).toBe('my-folder/');
      expect(fs.existsSync(path.join(destDir, 'index.html'))).toBe(true);
      expect(fs.existsSync(path.join(destDir, 'Build', 'game.wasm.br'))).toBe(true);
    } finally {
      fs.rmSync(destDir, { recursive: true, force: true });
    }
  });

  test('严格拦截 Zip Slip 路径穿越与错误的 SHA256', () => {
    const evilZip = buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: '../evil.sh', content: 'echo pwned' },
    ]);
    expect(() => inspectZipBundle(evilZip)).toThrow(/路径穿越/);

    const okZip = buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: 'index.html', content: '<h1>ok</h1>' },
    ]);
    expect(() =>
      inspectZipBundle(okZip, { expectedSha256: '0'.repeat(64) }),
    ).toThrow(/SHA256/);
  });

  test('LocalDB v2 正确持久化已安装应用、三态偏好与离线云存档缓存', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-db-v2-'));
    try {
      const db = new LocalDB(dir, 'orbit.db');
      const { info } = inspectZipBundle(
        buildTestZip([
          { name: 'orbit.manifest.json', content: VALID_MANIFEST },
          { name: 'index.html', content: '<h1>ok</h1>' },
        ]),
      );

      db.upsertInstalledApp({
        appId: 'demo-game',
        version: '1.0.0',
        sha256: info.sha256,
        sizeBytes: 1024,
        installDir: '/tmp/demo-game',
        manifest: info.manifest,
        installedAt: 1000,
        lastOpenedAt: 2000,
      });
      expect(db.getInstalledApp('demo-game')?.version).toBe('1.0.0');

      const pref = db.setAppPref('campus:u1', 'demo-game', {
        preferredMode: 'sidepanel',
        sidepanelWidth: 420,
        pinned: true,
      });
      expect(pref.preferredMode).toBe('sidepanel');
      expect(db.getAppPref('campus:u1', 'demo-game').sidepanelWidth).toBe(420);

      db.setMiniAppKv('campus:u1', 'demo-game', 'best-score', '999');
      expect(db.getMiniAppKv('campus:u1', 'demo-game', 'best-score')).toBe('999');
      expect(db.listMiniAppKvKeys('campus:u1', 'demo-game')).toEqual(['best-score']);
      db.deleteMiniAppKv('campus:u1', 'demo-game', 'best-score');
      expect(db.getMiniAppKv('campus:u1', 'demo-game', 'best-score')).toBeNull();
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('扩展授权偏好存储', () => {
  test('SQLite 与内存回退均支持授予、撤销、启停、删除及损坏 JSON 回退', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-extension-prefs-'));
    try {
      const db = new LocalDB(dir, ':memory:');
      db.setAppPref('campus:u1', 'demo', { grantedScopes: ['user.profile'] });
      expect(db.grantAppScopes('campus:u1', 'demo', ['reminders.schedule']).grantedScopes)
        .toEqual(['user.profile', 'reminders.schedule']);
      expect(db.revokeAppScopes('campus:u1', 'demo', ['user.profile']).grantedScopes)
        .toEqual(['reminders.schedule']);
      expect(db.setAppEnabled('campus:u1', 'demo', false)).toMatchObject({
        enabled: false,
        grantedScopes: ['reminders.schedule'],
      });
      expect(db.getExtensionState('campus:u1', 'demo')).toEqual({
        appId: 'demo',
        enabled: false,
        grantedScopes: ['reminders.schedule'],
      });
      db.db?.prepare(
        'UPDATE mini_app_prefs SET granted_scopes_json = ? WHERE scope = ? AND app_id = ?',
      ).run('{broken', 'campus:u1', 'demo');
      expect(db.getAppPref('campus:u1', 'demo').grantedScopes).toEqual([]);
      db.deleteAppPref('campus:u1', 'demo');
      expect(db.getAppPref('campus:u1', 'demo')).toEqual({ appId: 'demo' });

      db.setAppPref('campus:u1', 'demo-data', { grantedScopes: ['user.profile'] });
      db.setMiniAppKv('campus:u1', 'demo-data', 'state', '"saved"');
      db.deleteAppDataForApp('demo-data');
      expect(db.getAppPref('campus:u1', 'demo-data')).toEqual({ appId: 'demo-data' });
      expect(db.getMiniAppKv('campus:u1', 'demo-data', 'state')).toBeNull();
      db.close();

      const memory = new LocalDB(dir, '缺失目录/orbit.db');
      expect(memory.engine).toBe('memory-fallback');
      memory.setAppPref('campus:u2', 'mem', { grantedScopes: ['reminders.schedule'] });
      expect(memory.grantAppScopes('campus:u2', 'mem', ['user.profile']).grantedScopes)
        .toEqual(['reminders.schedule', 'user.profile']);
      expect(memory.revokeAppScopes('campus:u2', 'mem', ['reminders.schedule']).grantedScopes)
        .toEqual(['user.profile']);
      expect(memory.setAppEnabled('campus:u2', 'mem', false).enabled).toBe(false);
      expect(memory.getExtensionState('campus:u2', 'mem')).toEqual({
        appId: 'mem',
        enabled: false,
        grantedScopes: ['user.profile'],
      });
      memory.deleteAppPref('campus:u2', 'mem');
      expect(memory.getAppPref('campus:u2', 'mem')).toEqual({ appId: 'mem' });
      memory.setAppPref('campus:u2', 'mem-data', { grantedScopes: ['user.profile'] });
      memory.setMiniAppKv('campus:u2', 'mem-data', 'state', '"saved"');
      memory.deleteAppDataForApp('mem-data');
      expect(memory.getAppPref('campus:u2', 'mem-data')).toEqual({ appId: 'mem-data' });
      expect(memory.getMiniAppKv('campus:u2', 'mem-data', 'state')).toBeNull();
      memory.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
