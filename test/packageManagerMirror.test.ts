import { expect, spyOn, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isMiniAppInstallCancelledError,
  MiniAppPackageManager,
} from '../electron/miniapp/packageManager';
import { LocalDB } from '../electron/storage/localDb';
import { HubLaunchSchema } from '../src/shared/miniapp';
import { buildTestZip, VALID_MANIFEST } from './helpers/miniappZip';

const validZip = new Uint8Array(buildTestZip([
  { name: 'orbit.manifest.json', content: VALID_MANIFEST },
  { name: 'index.html', content: '<h1>mirror-ok</h1>', deflate: true },
]));
const validSha256 = crypto.createHash('sha256').update(validZip).digest('hex');
const tamperedZip = new Uint8Array(buildTestZip([
  { name: 'orbit.manifest.json', content: VALID_MANIFEST },
  { name: 'index.html', content: '<h1>tampered-mirror</h1>', deflate: true },
]));

const CAMPUS_MIRROR_URL = 'https://oss.campus.edu.cn/orbit/miniapps/gh-cache/demo-game/abcdef1234567890.zip';
const GITHUB_ORIGIN_URL = 'https://github.com/lec-org/demo-game/releases/download/v1.0.0/demo-game.zip';

async function withPackageManager(
  run: (manager: MiniAppPackageManager, db: LocalDB, appsDir: string) => Promise<void>,
  mirrorInactivityTimeoutMs?: number,
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-mirror-test-'));
  const db = new LocalDB(dir, ':memory:');
  const manager = new MiniAppPackageManager(dir, db, [], mirrorInactivityTimeoutMs);
  try {
    await run(manager, db, path.join(dir, 'mini-apps'));
  } finally {
    db.close();
    fs.rmSync(dir, { force: true, recursive: true });
  }
}

test('sourceType=github 命中非 GitHub 域名的校园镜像且包体声明 >100 MB 时优先走镜像且不误触 100 MB 上限', async () => {
  await withPackageManager(async (manager) => {
    const requestedUrls: string[] = [];
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      requestedUrls.push(String(url));
      return new Response(validZip, {
        status: 200,
        headers: {
          // 模拟 157 MB 的大包响应头，校验是否按 500 MB 上限放行
          'content-length': String(157 * 1024 * 1024),
        },
      });
    }) as typeof fetch);

    try {
      const rec = await manager.ensureRemoteInstalled({
        appId: 'demo-game',
        version: '1.0.0',
        sourceType: 'github',
        bundleUrl: GITHUB_ORIGIN_URL,
        mirrorBundleUrl: CAMPUS_MIRROR_URL,
        bundleSha256: validSha256,
      });

      expect(requestedUrls).toEqual([CAMPUS_MIRROR_URL]);
      expect(rec.appId).toBe('demo-game');
      expect(rec.sha256).toBe(validSha256);
      expect(fs.existsSync(path.join(rec.installDir, 'index.html'))).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

test('sourceType=rustfs 超 100 MB 仍会被拦截，sourceType=github 超 500 MB 也会被拦截', async () => {
  await withPackageManager(async (manager) => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      const s = String(url);
      const size = s.includes('501mb') ? 501 * 1024 * 1024 : 157 * 1024 * 1024;
      return new Response(validZip, {
        status: 200,
        headers: { 'content-length': String(size) },
      });
    }) as typeof fetch);

    try {
      await expect(
        manager.ensureRemoteInstalled({
          appId: 'demo-game',
          version: '1.0.0',
          sourceType: 'rustfs',
          bundleUrl: 'https://oss.campus.edu.cn/orbit/miniapps/demo-game/1.0.0.zip',
          bundleSha256: validSha256,
        }),
      ).rejects.toThrow('100 MB');

      await expect(
        manager.ensureRemoteInstalled({
          appId: 'demo-game',
          version: '1.0.1',
          sourceType: 'github',
          bundleUrl: 'https://github.com/lec-org/demo-game/releases/download/v1.0.1/501mb.zip',
          mirrorBundleUrl: 'https://oss.campus.edu.cn/orbit/miniapps/gh-cache/demo-game/501mb.zip',
          bundleSha256: validSha256,
        }),
      ).rejects.toThrow('500 MB');
    } finally {
      fetchSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

test('校园镜像返回 502 或 404 时自动无感回退 GitHub 原始直链并校验通过安装', async () => {
  await withPackageManager(async (manager) => {
    const requestedUrls: string[] = [];
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      const target = String(url);
      requestedUrls.push(target);
      if (target === CAMPUS_MIRROR_URL) {
        return new Response('Bad Gateway', { status: 502 });
      }
      return new Response(validZip, { status: 200 });
    }) as typeof fetch);

    try {
      const rec = await manager.ensureRemoteInstalled({
        appId: 'demo-game',
        version: '1.0.0',
        sourceType: 'github',
        bundleUrl: GITHUB_ORIGIN_URL,
        mirrorBundleUrl: CAMPUS_MIRROR_URL,
        bundleSha256: validSha256,
      });

      expect(requestedUrls).toEqual([CAMPUS_MIRROR_URL, GITHUB_ORIGIN_URL]);
      expect(rec.sha256).toBe(validSha256);
    } finally {
      fetchSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

test('校园镜像内容 SHA256 不匹配时拒绝加载并自动回退 GitHub 原始直链校验安装', async () => {
  await withPackageManager(async (manager) => {
    const requestedUrls: string[] = [];
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      const target = String(url);
      requestedUrls.push(target);
      if (target === CAMPUS_MIRROR_URL) {
        return new Response(tamperedZip, { status: 200 });
      }
      return new Response(validZip, { status: 200 });
    }) as typeof fetch);

    try {
      const rec = await manager.ensureRemoteInstalled({
        appId: 'demo-game',
        version: '1.0.0',
        sourceType: 'github',
        bundleUrl: GITHUB_ORIGIN_URL,
        mirrorBundleUrl: CAMPUS_MIRROR_URL,
        bundleSha256: validSha256,
      });

      expect(requestedUrls).toEqual([CAMPUS_MIRROR_URL, GITHUB_ORIGIN_URL]);
      expect(rec.sha256).toBe(validSha256);
      const html = fs.readFileSync(path.join(rec.installDir, 'index.html'), 'utf8');
      expect(html).toContain('mirror-ok');
    } finally {
      fetchSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

test('用户在下载镜像途中主动中止加载（cancelInstall）时立即中止，不会错误触发回退重试', async () => {
  await withPackageManager(async (manager) => {
    const requestedUrls: string[] = [];
    const fetchStarted = Promise.withResolvers<void>();
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request, init?: RequestInit) => {
      requestedUrls.push(String(url));
      fetchStarted.resolve();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new Error('aborted'));
        }, { once: true });
      });
    }) as typeof fetch);

    try {
      const installPromise = manager.ensureRemoteInstalled({
        appId: 'demo-game',
        version: '1.0.0',
        sourceType: 'github',
        bundleUrl: GITHUB_ORIGIN_URL,
        mirrorBundleUrl: CAMPUS_MIRROR_URL,
        bundleSha256: validSha256,
      });

      await fetchStarted.promise;
      expect(manager.cancelInstall('demo-game')).toBe(true);

      let caught: unknown;
      try {
        await installPromise;
      } catch (err) {
        caught = err;
      }
      expect(isMiniAppInstallCancelledError(caught)).toBe(true);
      expect(requestedUrls).toEqual([CAMPUS_MIRROR_URL]);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

test('非法协议的 mirrorBundleUrl（如 file://）会被忽略并直接走原始 bundleUrl', async () => {
  await withPackageManager(async (manager) => {
    const requestedUrls: string[] = [];
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      requestedUrls.push(String(url));
      return new Response(validZip, { status: 200 });
    }) as typeof fetch);

    try {
      const rec = await manager.ensureRemoteInstalled({
        appId: 'demo-game',
        version: '1.0.0',
        sourceType: 'github',
        bundleUrl: GITHUB_ORIGIN_URL,
        mirrorBundleUrl: 'file:///tmp/evil.zip',
        bundleSha256: validSha256,
      });

      expect(requestedUrls).toEqual([GITHUB_ORIGIN_URL]);
      expect(rec.sha256).toBe(validSha256);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

test('校园镜像返回 200 响应头后中途卡死断流时触发空闲超时并自动回退 GitHub 安装', async () => {
  await withPackageManager(async (manager) => {
    const requestedUrls: string[] = [];
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      const target = String(url);
      requestedUrls.push(target);
      if (target === CAMPUS_MIRROR_URL) {
        // 先推一小段字节，之后永久挂起模拟校园镜像中途断流
        const stalledBody = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(validZip.subarray(0, 16));
          },
        });
        return new Response(stalledBody, { status: 200 });
      }
      return new Response(validZip, { status: 200 });
    }) as typeof fetch);

    try {
      const rec = await manager.ensureRemoteInstalled({
        appId: 'demo-game',
        version: '1.0.0',
        sourceType: 'github',
        bundleUrl: GITHUB_ORIGIN_URL,
        mirrorBundleUrl: CAMPUS_MIRROR_URL,
        bundleSha256: validSha256,
      });

      expect(requestedUrls).toEqual([CAMPUS_MIRROR_URL, GITHUB_ORIGIN_URL]);
      expect(rec.sha256).toBe(validSha256);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
      warnSpy.mockRestore();
    }
  }, 50);
});

test('校园镜像持续分块传输且总耗时超过单次空闲超时时不会误中断，直接由镜像完成安装', async () => {
  await withPackageManager(async (manager) => {
    const requestedUrls: string[] = [];
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      requestedUrls.push(String(url));
      const chunkSize = Math.ceil(validZip.length / 4);
      let offset = 0;
      const trickleBody = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (offset >= validZip.length) {
            controller.close();
            return;
          }
          await new Promise((r) => setTimeout(r, 25));
          controller.enqueue(validZip.subarray(offset, offset + chunkSize));
          offset += chunkSize;
        },
      });
      return new Response(trickleBody, { status: 200 });
    }) as typeof fetch);

    try {
      const rec = await manager.ensureRemoteInstalled({
        appId: 'demo-game',
        version: '1.0.0',
        sourceType: 'github',
        bundleUrl: GITHUB_ORIGIN_URL,
        mirrorBundleUrl: CAMPUS_MIRROR_URL,
        bundleSha256: validSha256,
      });

      expect(requestedUrls).toEqual([CAMPUS_MIRROR_URL]);
      expect(rec.sha256).toBe(validSha256);
    } finally {
      fetchSpy.mockRestore();
    }
  }, 80);
});

test('HubLaunchSchema 完整透传 mirrorBundleUrl 与 sourceType 并拒绝非 HTTP(S) 镜像地址', () => {
  const parsed = HubLaunchSchema.parse({
    appId: 'demo-game',
    mode: 'workspace',
    remoteBundle: {
      version: '1.0.0',
      sourceType: 'github',
      bundleUrl: GITHUB_ORIGIN_URL,
      mirrorBundleUrl: CAMPUS_MIRROR_URL,
      bundleSha256: validSha256,
      bundleSize: 120 * 1024 * 1024,
    },
  });
  expect(parsed.remoteBundle?.sourceType).toBe('github');
  expect(parsed.remoteBundle?.mirrorBundleUrl).toBe(CAMPUS_MIRROR_URL);

  const rustfsParsed = HubLaunchSchema.parse({
    appId: 'demo-game',
    remoteBundle: {
      version: '1.0.1',
      sourceType: 'rustfs',
      bundleUrl: CAMPUS_MIRROR_URL,
    },
  });
  expect(rustfsParsed.remoteBundle?.sourceType).toBe('rustfs');
  expect(rustfsParsed.remoteBundle?.mirrorBundleUrl).toBeUndefined();

  for (const invalidMirror of [
    'file:///tmp/evil.zip',
    'ftp://mirror.local/a.zip',
    'javascript:alert(1)',
    'https://user:pass@drive.lecspace.top/miniapps/gh-cache/a.zip',
  ]) {
    expect(() =>
      HubLaunchSchema.parse({
        appId: 'demo-game',
        remoteBundle: {
          version: '1.0.0',
          sourceType: 'github',
          bundleUrl: GITHUB_ORIGIN_URL,
          mirrorBundleUrl: invalidMirror,
        },
      }),
    ).toThrow();
  }

  expect(() =>
    HubLaunchSchema.parse({
      appId: 'demo-game',
      remoteBundle: {
        version: '1.0.0',
        sourceType: 'github',
        bundleUrl: 'https://token:secret@github.com/lec-org/demo/releases/download/v1/demo.zip',
      },
    }),
  ).toThrow();

  expect(() =>
    HubLaunchSchema.parse({
      appId: 'demo-game',
      remoteBundle: {
        version: '1.0.0',
        sourceType: 'custom',
        bundleUrl: GITHUB_ORIGIN_URL,
      },
    }),
  ).toThrow();
});
