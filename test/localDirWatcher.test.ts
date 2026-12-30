import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LOCAL_DIR_WATCH_DEBOUNCE_MS,
  LocalDirWatcher,
  shouldIgnoreLocalDirEntry,
  type LocalDirWatchListener,
  type LocalDirWatcherSubscription,
} from '../electron/miniapp/localDirWatcher';

class FakeSubscription extends EventEmitter implements LocalDirWatcherSubscription {
  closed = false;
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }
}

interface FakeWatchEntry {
  dirPath: string;
  listener: LocalDirWatchListener;
  subscription: FakeSubscription;
}

function makeFakeWatchFactory() {
  const entries: FakeWatchEntry[] = [];
  const factories = new Map<string, LocalDirWatchListener[]>();
  const watchFactory = (dirPath: string, listener: LocalDirWatchListener): FakeSubscription => {
    const subscription = new FakeSubscription();
    entries.push({ dirPath, listener, subscription });
    const list = factories.get(dirPath) ?? [];
    list.push(listener);
    factories.set(dirPath, list);
    return subscription;
  };
  return {
    entries,
    watchFactory,
    emit(dirPath: string, eventType: string, filename: string | null): void {
      const listeners = factories.get(dirPath) ?? [];
      for (const listener of listeners) listener(eventType, filename);
    },
  };
}

async function wait(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('waitFor timed out');
    }
    await wait(10);
  }
}

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-local-watch-'));
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>v1</h1>');
  return dir;
}

describe('local-dir watcher', () => {
  test('默认防抖间隔在 120-300ms 之间，忽略依赖/构建输出/临时文件', () => {
    expect(LOCAL_DIR_WATCH_DEBOUNCE_MS).toBeGreaterThanOrEqual(120);
    expect(LOCAL_DIR_WATCH_DEBOUNCE_MS).toBeLessThanOrEqual(300);

    for (const name of [
      '.git',
      'node_modules',
      'dist',
      'build',
      'out',
      '.vite',
      '.cache',
      'app.tmp',
      'app.temp',
      'app.swp',
      '.DS_Store',
      'index.html~',
      '.#index.html',
    ]) {
      expect(shouldIgnoreLocalDirEntry(name)).toBe(true);
    }
    expect(shouldIgnoreLocalDirEntry('index.html')).toBe(false);
    expect(shouldIgnoreLocalDirEntry('orbit.manifest.json')).toBe(false);
    expect(shouldIgnoreLocalDirEntry('pages')).toBe(false);
  });

  test('变更事件防抖合并，并忽略无关路径；停止后释放全部 watcher 与定时器', async () => {
    const dir = makeTempDir();
    const fake = makeFakeWatchFactory();
    const changes: number[] = [];
    const watcher = new LocalDirWatcher(dir, {
      onChange: () => changes.push(Date.now()),
      debounceMs: 30,
      watchFactory: fake.watchFactory,
    });
    try {
      expect(watcher.start()).toBe(true);
      expect(watcher.activeWatcherCount).toBe(2);

      for (const ignored of ['node_modules', 'dist', 'app.tmp', '.DS_Store', 'index.html~']) {
        fake.emit(dir, 'change', ignored);
      }
      await wait(70);
      expect(changes).toHaveLength(0);

      fake.emit(dir, 'change', 'index.html');
      fake.emit(dir, 'change', 'index.html');
      fake.emit(dir, 'change', 'orbit.manifest.json');
      await wait(70);
      expect(changes).toHaveLength(1);

      // 新建子目录并触发 rename 后应补充监听该子目录
      const newDir = path.join(dir, 'components');
      fs.mkdirSync(newDir);
      fake.emit(dir, 'rename', 'components');
      expect(watcher.activeWatcherCount).toBe(3);
      fake.emit(newDir, 'change', 'button.tsx');
      await wait(70);
      expect(changes).toHaveLength(2);

      // stop 前有挂起防抖任务，停止后不再触发
      fake.emit(dir, 'change', 'index.html');
      watcher.stop();
      expect(watcher.activeWatcherCount).toBe(0);
      expect(fake.entries.every((entry) => entry.subscription.closed)).toBe(true);
      await wait(70);
      expect(changes).toHaveLength(2);
    } finally {
      watcher.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('目录不存在安全启动；watcher 错误与目录删除不抛出异常', async () => {
    const missing = path.join(os.tmpdir(), `orbit-missing-${Date.now()}-${Math.random()}`);
    const missingWatcher = new LocalDirWatcher(missing, {
      onChange: () => undefined,
      onError: () => undefined,
    });
    expect(missingWatcher.start()).toBe(false);
    expect(missingWatcher.activeWatcherCount).toBe(0);
    missingWatcher.stop();

    const dir = makeTempDir();
    const fake = makeFakeWatchFactory();
    const errors: string[] = [];
    const watcher = new LocalDirWatcher(dir, {
      onChange: () => undefined,
      debounceMs: 20,
      watchFactory: fake.watchFactory,
      onError: (_error, dirPath) => errors.push(dirPath),
    });
    try {
      watcher.start();
      const rootEntry = fake.entries.find((entry) => entry.dirPath === dir);
      expect(rootEntry).toBeDefined();
      rootEntry?.subscription.emit('error', new Error('ENOENT'));
      expect(errors).toEqual([dir]);
      expect(watcher.activeWatcherCount).toBe(1);
      expect(() => fake.emit(dir, 'rename', 'missing-dir')).not.toThrow();
    } finally {
      watcher.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('真实 fs.watch 在临时目录文件修改后经防抖触发刷新回调', async () => {
    const dir = makeTempDir();
    let changeCount = 0;
    const watcher = new LocalDirWatcher(dir, {
      onChange: () => {
        changeCount += 1;
      },
      debounceMs: 30,
    });
    try {
      expect(watcher.start()).toBe(true);
      await wait(50);
      fs.writeFileSync(path.join(dir, 'index.html'), '<h1>v2</h1>');
      await waitFor(() => changeCount > 0);
      await wait(100);
      const baseline = changeCount;
      fs.mkdirSync(path.join(dir, 'node_modules'));
      fs.writeFileSync(path.join(dir, 'node_modules', 'dep.js'), 'module.exports = 1');
      await wait(100);
      expect(changeCount).toBe(baseline);
    } finally {
      watcher.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
