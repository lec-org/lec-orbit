/**
 * 本地目录扩展热刷新监听：
 * - 递归监听目录（逐目录 fs.watch，兼容不支持 recursive 的平台）
 * - 忽略依赖、版本库、构建输出/缓存与临时文件
 * - 合并短时间内的多次文件事件并防抖通知上层刷新
 * - 目录不存在或被删除时安全降级，不抛出未捕获异常
 */
import fs from 'node:fs';
import path from 'node:path';

export const LOCAL_DIR_WATCH_DEBOUNCE_MS = 200;

const IGNORED_ENTRY_NAMES: ReadonlySet<string> = new Set([
  '.git',
  '.svn',
  '.hg',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.nyc_output',
  '.cache',
  '.vite',
  '.parcel-cache',
  '.turbo',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '__pycache__',
  '.DS_Store',
  'Thumbs.db',
]);

const IGNORED_SUFFIXES = ['.tmp', '.temp', '.swp', '.swo', '.log', '~'];

export function shouldIgnoreLocalDirEntry(name: string): boolean {
  if (!name) return false;
  if (IGNORED_ENTRY_NAMES.has(name)) return true;
  if (name.startsWith('.#') || name.startsWith('~$')) return true;
  const lower = name.toLowerCase();
  return IGNORED_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

function isIgnoredWatchPath(rawPath: string): boolean {
  return rawPath
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0)
    .some((segment) => shouldIgnoreLocalDirEntry(segment));
}

export type LocalDirWatchListener = (
  eventType: string,
  filename: string | Buffer | null,
) => void;

export interface LocalDirWatcherSubscription {
  on(event: 'error', listener: (error: unknown) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  close(): void;
}

export type LocalDirWatchFactory = (
  dirPath: string,
  listener: LocalDirWatchListener,
) => LocalDirWatcherSubscription;

export interface LocalDirWatcherOptions {
  onChange: () => void;
  debounceMs?: number;
  watchFactory?: LocalDirWatchFactory;
  onError?: (error: unknown, dirPath: string) => void;
}

export interface LocalDirWatcherHandle {
  stop(): void;
}

export class LocalDirWatcher implements LocalDirWatcherHandle {
  private readonly rootDir: string;
  private readonly onChange: () => void;
  private readonly debounceMs: number;
  private readonly watchFactory: LocalDirWatchFactory;
  private readonly onError: (error: unknown, dirPath: string) => void;
  private readonly watchers = new Map<string, LocalDirWatcherSubscription>();
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private started = false;
  private stopped = false;

  constructor(rootDir: string, options: LocalDirWatcherOptions) {
    this.rootDir = path.resolve(rootDir);
    this.onChange = options.onChange;
    this.debounceMs = options.debounceMs ?? LOCAL_DIR_WATCH_DEBOUNCE_MS;
    this.watchFactory = options.watchFactory ?? ((dirPath, listener) =>
      fs.watch(dirPath, { persistent: false }, (eventType, filename) =>
        listener(eventType, filename)));
    this.onError = options.onError ?? (() => undefined);
  }

  get activeWatcherCount(): number {
    return this.watchers.size;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  /** 幂等启动；目录不存在时保持零 watcher 并返回 false。 */
  start(): boolean {
    if (this.stopped) return false;
    if (this.started) return this.watchers.size > 0;
    this.started = true;
    this.refreshDirectoryWatchers();
    return this.watchers.size > 0;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close();
      } catch {
        // 忽略关闭异常
      }
    }
    this.watchers.clear();
  }

  private refreshDirectoryWatchers(): void {
    if (this.stopped) return;
    const discovered = this.collectDirectories();
    for (const [dirPath, watcher] of this.watchers) {
      if (discovered.has(dirPath)) continue;
      try {
        watcher.close();
      } catch {
        // 忽略关闭异常
      }
      this.watchers.delete(dirPath);
    }
    for (const dirPath of discovered) {
      if (this.watchers.has(dirPath)) continue;
      this.watchDirectory(dirPath);
    }
  }

  private collectDirectories(): Set<string> {
    const directories = new Set<string>();
    if (!fs.existsSync(this.rootDir)) return directories;
    const stack = [this.rootDir];
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) continue;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      directories.add(current);
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (shouldIgnoreLocalDirEntry(entry.name)) continue;
        stack.push(path.join(current, entry.name));
      }
    }
    return directories;
  }

  private watchDirectory(dirPath: string): void {
    try {
      const watcher = this.watchFactory(dirPath, (eventType, filename) =>
        this.handleEvent(dirPath, eventType, filename));
      watcher.on('error', (error) => this.handleWatcherError(dirPath, watcher, error));
      watcher.on('close', () => {
        if (this.watchers.get(dirPath) === watcher) {
          this.watchers.delete(dirPath);
        }
      });
      this.watchers.set(dirPath, watcher);
    } catch (error) {
      this.onError(error, dirPath);
    }
  }

  private handleWatcherError(
    dirPath: string,
    watcher: LocalDirWatcherSubscription,
    error: unknown,
  ): void {
    if (this.watchers.get(dirPath) === watcher) {
      this.watchers.delete(dirPath);
    }
    try {
      watcher.close();
    } catch {
      // 忽略关闭异常
    }
    this.onError(error, dirPath);
  }

  private handleEvent(
    dirPath: string,
    eventType: string,
    filename: string | Buffer | null,
  ): void {
    if (this.stopped) return;
    if (filename !== null) {
      const name = Buffer.isBuffer(filename) ? filename.toString('utf8') : filename;
      if (isIgnoredWatchPath(name)) return;
    }
    if (eventType === 'rename') {
      // 目录新增/删除时同步 watcher 集合（读取忽略目录之外的新子目录）。
      this.refreshDirectoryWatchers();
    }
    if (dirPath !== this.rootDir && !fs.existsSync(dirPath)) {
      this.refreshDirectoryWatchers();
    }
    this.scheduleChange();
  }

  private scheduleChange(): void {
    if (this.stopped) return;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      if (this.stopped) return;
      this.refreshDirectoryWatchers();
      this.onChange();
    }, this.debounceMs);
    this.debounceTimer.unref?.();
  }
}
