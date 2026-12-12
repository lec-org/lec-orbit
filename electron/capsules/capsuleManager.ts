import { randomUUID } from 'node:crypto';
import { CapsuleInstaller, verifyInstalled } from './capsuleInstaller';
import { selectBootCandidate } from './capsulePolicy';
import type { CapsuleStore } from './capsuleStore';
import type {
  ActiveDocMount, CapsuleArtifact, CapsuleArtifactRecord, CapsuleCandidate, CapsuleFailureRecord,
  CapsuleHost, CapsulePendingBoot, CapsuleSelectionResult, TrustedKeyRing, VerifiedCapsulePolicy,
} from './capsuleTypes';
import { verifyCapsulePolicy, type VerifiedAssetReader } from './capsuleVerifier';
import type { CapsuleSource } from './sources/lecDocCapsuleSource';

export interface CapsuleClock {
  now(): number;
  random(): number;
  /** 返回取消本次定时任务的函数。 */
  schedule(ms: number, task: () => void): () => void;
}

const systemClock: CapsuleClock = {
  now: Date.now, random: Math.random,
  schedule(ms, task) {
    const timer = setTimeout(task, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

interface ManagerOptions {
  store: CapsuleStore;
  source: CapsuleSource;
  keys: TrustedKeyRing;
  host: CapsuleHost;
  clock?: CapsuleClock;
}

export interface CapsuleProgress {
  phase: 'Idle' | 'Checking' | 'Downloading' | 'Verifying' | 'Extracting' | 'Staged' | 'Incompatible' | 'Rejected';
  artifactId?: string;
  bytes?: number;
  total?: number;
  error?: string;
}

export interface CapsuleMount extends ActiveDocMount {
  readonly boot: CapsulePendingBoot;
  /** 静态资源必须直接返回本读取器核验的字节。 */
  readonly reader: VerifiedAssetReader;
}

type MountResult = Extract<CapsuleSelectionResult, { kind: 'recovery' }> |
  { kind: 'local'; mount: CapsuleMount; retest: boolean };

interface Download {
  target: CapsuleArtifact;
  controller: AbortController;
  promise: Promise<void>;
}

const softLimit = 150 * 1024 * 1024;

function sameTarget(a: CapsuleArtifact, b: CapsuleArtifact) {
  // 验签器已按模式固定字段顺序，不能只比较 ZIP 摘要。
  return JSON.stringify(a) === JSON.stringify(b);
}

function message(error: unknown) {
  if (error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)) return error.message;
  return '胶囊更新失败，请检查网络和本地存储';
}

/** 一个管理器对应一个固定的环境和渠道，调用 start 后才启动后台调度。 */
export class CapsuleManager {
  private readonly clock: CapsuleClock;
  private readonly store: CapsuleStore;
  private readonly installer: CapsuleInstaller;
  private readonly timers = new Map<string, () => void>();
  private readonly listeners = new Set<(event: CapsuleProgress) => void>();
  private progress: CapsuleProgress = { phase: 'Idle' };
  private nextFocus = 0;
  private initialized?: Promise<void>;
  private checking?: Promise<void>;
  private checkController?: AbortController;
  private download?: Download;
  private current?: { mount: CapsuleMount; release: () => void };
  private started = false;
  private stopped = false;

  constructor(private readonly options: ManagerOptions) {
    this.store = options.store;
    if (options.source.environment !== this.store.scope.environment) throw new Error('胶囊分发环境不匹配');
    this.clock = options.clock ?? systemClock;
    this.installer = new CapsuleInstaller(this.store.paths, options.source);
  }

  private initialize() {
    if (!this.store.isPersistent()) throw new Error('胶囊持久化不可用');
    if (!this.initialized) {
      this.store.trusted(this.options.keys);
      this.initialized = this.store.recover(async (record) => {
        await verifyInstalled(this.store.paths.artifact(record.artifactId), this.historical(record));
      }).catch((error) => {
        this.initialized = undefined;
        throw error;
      });
    }
    return this.initialized;
  }

  getState() {
    const persistent = this.store.isPersistent();
    return {
      persistent, channel: persistent ? this.store.state() : null,
      progress: { ...this.progress }, checking: !!this.checking,
    };
  }

  onProgress(listener: (event: CapsuleProgress) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private report(event: CapsuleProgress) {
    this.progress = event;
    for (const listener of this.listeners) {
      try { listener({ ...event }); } catch { /* 外部观察者不能中断安装事务。 */ }
    }
  }

  private schedule(name: string, delay: number, task: () => void) {
    if (this.stopped || !this.store.isPersistent()) return;
    this.timers.get(name)?.();
    this.timers.set(name, this.clock.schedule(Math.round(delay), () => {
      this.timers.delete(name);
      if (!this.stopped) task();
    }));
  }

  private background = () => {
    void this.checkForUpdate().catch(() => { /* 错误已通过状态上报。 */ });
  };

  start() {
    if (this.started || this.stopped || !this.store.isPersistent()) return;
    this.started = true;
    this.schedule('startup', 3000 + this.clock.random() * 2000, this.background);
    const periodic = () => this.schedule('periodic', 1_800_000 * (0.8 + this.clock.random() * 0.4), () => {
      this.background();
      this.idleGc();
      periodic();
    });
    periodic();
  }

  onResume() { this.schedule('resume', 5000, this.background); }
  onNetworkRestored() { this.schedule('network', 2000, this.background); }
  onDocumentFocus() {
    if (this.clock.now() < this.nextFocus) return;
    this.nextFocus = this.clock.now() + 300_000 * (1 + this.clock.random());
    this.background();
  }

  dispose() {
    this.stopped = true;
    for (const cancel of this.timers.values()) cancel();
    this.timers.clear();
    this.checkController?.abort();
    this.download?.controller.abort();
    this.listeners.clear();
  }

  private idleGc() {
    if (this.initialized && this.store.isPersistent()) {
      void this.store.collect().catch(() => { /* 空闲期或下次启动继续清理。 */ });
    }
  }

  /** 手动调用不受时间节流。共享检查只覆盖请求和接受策略，返回值仍等待对应下载。 */
  checkForUpdate(): Promise<void> {
    if (this.checking) return this.checking;
    if (this.stopped || !this.store.isPersistent()) return Promise.resolve();
    const controller = new AbortController();
    this.checkController = controller;
    const check = this.check(controller.signal).finally(() => {
      this.checking = undefined;
      this.checkController = undefined;
    });
    this.checking = check.then((result) => result?.promise);
    return this.checking;
  }

  private async check(signal: AbortSignal) {
    const { source, keys } = this.options;
    try {
      await this.initialize();
      signal.throwIfAborted();
      if (!this.download) this.report({ phase: 'Checking' });
      const response = await source.fetchPolicy(this.store.state().etag ?? undefined, signal);
      return await this.store.serial(() => {
        signal.throwIfAborted();
        if (response.notModified) {
          const accepted = this.store.trusted(keys);
          if (!accepted) throw new Error('未修改响应缺少对应的已验签策略');
          this.store.checked(this.clock.now(), null);
          return this.plan(accepted);
        }
        const incoming = verifyCapsulePolicy(response.bytes, keys, this.store.scope);
        this.store.accept(incoming, keys, response.etag, this.clock.now());
        return this.plan(incoming);
      });
    } catch (error) {
      if (signal.aborted) return;
      if (this.initialized && this.store.isPersistent()) {
        await this.store.serial(() => this.store.checked(this.clock.now(), message(error)));
      }
      if (!this.download) {
        this.report({ phase: 'Rejected', error: message(error) });
        this.report({ phase: 'Idle', error: message(error) });
      }
      throw error;
    }
  }

  private selection(persisted: VerifiedCapsulePolicy, records: CapsuleArtifactRecord[],
    candidates: CapsuleCandidate[] = [], failedAttempts: string[] = []) {
    const { lastKnownGoodId, previousGoodId, pendingBoot } = this.store.state();
    return selectBootCandidate({
      persisted, host: this.options.host, candidates, lastKnownGoodId, previousGoodId, pendingBoot, failedAttempts,
      failedVersions: records.flatMap((item) => item.failedVersions),
    });
  }

  private historical(record: CapsuleArtifactRecord) {
    const { target } = verifyCapsulePolicy(record.signedPolicy, this.options.keys, this.store.scope).policy;
    if (target.artifactId !== record.artifactId || target.revision !== record.revision ||
        target.filesSha256 !== record.filesSha256) throw new Error('历史制品记录与签名不符');
    return target;
  }

  private plan(accepted: VerifiedCapsulePolicy) {
    const { target } = accepted.policy;
    const id = target.artifactId;
    const records = this.store.records();
    const decision = this.selection(accepted, records);
    if (this.download) {
      if (decision.shouldDownload && sameTarget(target, this.download.target)) return this.download;
      this.download.controller.abort();
      this.download = undefined;
    }
    if (!decision.shouldDownload) {
      if ('targetCompatibility' in decision && decision.targetCompatibility !== 'compatible') {
        this.report({ phase: 'Incompatible', artifactId: id });
      }
      this.report({ phase: 'Idle' });
      return;
    }
    const state = this.store.state();
    if (state.stagedArtifactId === id || state.activeArtifactId === id) {
      const phase = state.stagedArtifactId === id ? 'Staged' : 'Idle';
      this.report({ phase, artifactId: id });
      return;
    }
    const release = this.store.lease(id, 'activeInstalls');
    const controller = new AbortController();
    const task: Download = { target, controller, promise: Promise.resolve() };
    this.download = task;
    task.promise = this.install(task).finally(() => {
      release();
      if (this.download === task) this.download = undefined;
      this.idleGc();
    });
    // 按签名展开体积预估，超出软额度时提前清理，绝不移除回退或运行中的制品。
    let projected = target.uncompressedBytes;
    for (const record of records) {
      if (record.artifactId === id) continue;
      try { projected += this.historical(record).uncompressedBytes; } catch { projected = Infinity; }
    }
    if (projected > softLimit) this.idleGc();
    return task;
  }

  private async install(task: Download) {
    const { target, controller: { signal } } = task;
    const detail = { artifactId: target.artifactId, total: target.zipBytes };
    const progress = (event: CapsuleProgress) => {
      if (task === this.download && !signal.aborted) this.report({ ...detail, ...event });
    };
    progress({ phase: 'Downloading', bytes: 0 });
    try {
      await this.installer.install(target, {
        signal,
        onProgress: (bytes) => progress({ phase: 'Downloading', bytes }),
        onPhase: (phase) => progress({ phase }),
        commit: (publish) => this.store.serial(async () => {
          signal.throwIfAborted();
          const latest = this.store.trusted(this.options.keys);
          if (task !== this.download || !latest || !sameTarget(latest.policy.target, target) ||
              !this.selection(latest, this.store.records()).shouldDownload) throw new Error('制品已失去准入资格');
          await publish();
          signal.throwIfAborted();
          this.store.stage(latest, this.clock.now());
        }),
      });
      if (this.store.state().stagedArtifactId === target.artifactId) progress({ phase: 'Staged' });
      else progress({ phase: 'Idle' });
    } catch (error) {
      if (signal.aborted || this.download !== task) return;
      progress({ phase: 'Idle', error: message(error) });
      throw error;
    }
  }

  /** 首开、安全重建或回滚时调用。整个选择和绑定过程与发布、回收互斥。 */
  async prepareMount(failedAttempts: string[] = []): Promise<MountResult> {
    const untrusted = { kind: 'recovery', reason: 'untrusted', shouldDownload: false } as const;
    if (this.stopped || !this.store.isPersistent()) return untrusted;
    try {
      await this.initialize();
    } catch {
      return untrusted;
    }
    return this.store.serial(async (): Promise<MountResult> => {
      if (this.current) throw new Error('请先释放并排空当前胶囊挂载');
      let accepted: VerifiedCapsulePolicy | undefined;
      try { accepted = this.store.trusted(this.options.keys); } catch { return untrusted; }
      if (!accepted || this.stopped) return untrusted;
      const records = this.store.records();
      const candidates: CapsuleCandidate[] = [];
      const readers = new Map<string, Awaited<ReturnType<typeof verifyInstalled>>>();
      for (const record of records) {
        if (record.gcPending) continue;
        try {
          const artifact = this.historical(record);
          const entry = await verifyInstalled(this.store.paths.artifact(record.artifactId), artifact);
          readers.set(record.artifactId, entry);
          candidates.push({ ...this.store.scope, source: 'installed', artifact, integrityVerified: true });
        } catch {
          // 无法复核的历史记录不可用于挂载，由健康模块区分损坏与暂时不可读。
        }
      }
      const result = this.selection(accepted, records, candidates, failedAttempts);
      if (result.kind === 'recovery') return result;
      const { artifactId, bridgeProtocol } = result.candidate.artifact;
      const { rootDir, reader } = readers.get(artifactId)!;
      const now = this.clock.now();
      const boot: CapsulePendingBoot = {
        attemptId: randomUUID(), mountId: randomUUID(), artifactId, startedAt: now, stage: 'H0',
      };
      let retest: CapsuleFailureRecord | undefined;
      if (result.retest) {
        retest = {
          artifactId, bridgeProtocol, orbitVersion: this.options.host.orbitVersion,
          policySeq: result.policy.policySeq, reason: 'compatibility', count: 0,
          firstFailedAt: now, lastFailedAt: now, quarantined: false, retestAttempted: true,
        };
      }
      if (this.stopped) return untrusted;
      this.store.beginBoot(boot, retest);
      const mount: CapsuleMount = {
        mountId: boot.mountId, artifactId, rootDir, reader, boot, activeRequests: 0, draining: false,
      };
      this.current = { mount, release: this.store.lease(artifactId, 'mountedViews') };
      if (this.progress.artifactId === artifactId && this.progress.phase === 'Staged') this.report({ phase: 'Idle' });
      return { kind: 'local', mount, retest: result.retest };
    });
  }

  /** 由健康模块在 H3 通过后调用，旧尝试的迟到事件不能晋升新挂载。 */
  confirmHealthy(boot: CapsulePendingBoot) {
    return this.store.serial(() => {
      if (this.current?.mount.mountId !== boot.mountId || this.current.mount.draining) {
        throw new Error('胶囊挂载已失效');
      }
      this.store.healthy(boot, this.clock.now());
      this.idleGc();
    });
  }

  retainRequest(mountId: string) {
    const mount = this.current?.mount;
    if (!mount || mount.mountId !== mountId || mount.draining) throw new Error('挂载已失效或正在排空');
    const release = this.store.lease(mount.artifactId, 'activeRequests');
    mount.activeRequests++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      release();
      mount.activeRequests--;
      if (mount.draining && !mount.activeRequests) this.finishDrain(mount);
    };
  }

  private finishDrain(mount: CapsuleMount) {
    if (this.current?.mount !== mount) return;
    this.current.release();
    this.current = undefined;
    this.idleGc();
  }

  /** 视图销毁后调用。返回 false 时仍有旧请求，排空前禁止重新绑定。 */
  releaseMount(mountId: string) {
    return this.store.serial(() => {
      const mount = this.current?.mount;
      if (!mount || mount.mountId !== mountId) return true;
      this.store.endMount(mount.artifactId);
      mount.draining = true;
      if (mount.activeRequests) return false;
      this.finishDrain(mount);
      return true;
    });
  }
}
