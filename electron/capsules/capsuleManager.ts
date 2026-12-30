import { randomUUID } from 'node:crypto';
import { CapsuleInstaller, verifyInstalled } from './capsuleInstaller';
import {
  fingerprintTree, sameSignedPolicy,
  type CachedInstalledArtifact, type CachedSeedArtifact, type LocalArtifactReader,
} from './capsuleLocalCache';
import { isIntegrityFailure, loadCapsuleSeed, seedPolicy } from './capsuleSeed';
import { checkCompatibility, evaluateIncomingPolicy, selectBootCandidate, trustedFloor } from './capsulePolicy';
import type { CapsuleStore } from './capsuleStore';
import type {
  ActiveCapsuleMount, CapsuleArtifact, CapsuleArtifactRecord, CapsuleCandidate, CapsuleChannelConfig, CapsuleFailureRecord,
  CapsuleHost, CapsulePendingBoot, CapsuleSelectionResult, PersistedCapsuleTrust, TrustedKeyRing, VerifiedCapsulePolicy,
} from './capsuleTypes';
import { verifyCapsulePolicy, type VerifiedAssetReader } from './capsuleVerifier';
import type { CapsuleSource } from './sources/orbitCapsuleSource';

export interface CapsuleClock {
  now(): number;
  random(): number;
  /** 返回取消本次定时任务的函数。 */
  schedule(ms: number, task: () => void): () => void;
}

export const systemClock: CapsuleClock = {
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
  host: CapsuleHost & CapsuleChannelConfig;
  clock?: CapsuleClock;
  /** 打包态传入只读资源根，策略与内容分开验证。 */
  signedSeed?: string;
  /** 测试可注入校验实现以统计本地复核调用次数。 */
  verifyInstalled?: typeof verifyInstalled;
}

export interface CapsuleProgress {
  phase: 'Idle' | 'Checking' | 'Downloading' | 'Verifying' | 'Extracting' | 'Staged' | 'Incompatible' | 'Rejected';
  artifactId?: string;
  bytes?: number;
  total?: number;
  error?: string;
}

export interface CapsuleMount extends ActiveCapsuleMount {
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
  private readonly verifier: typeof verifyInstalled;
  private readonly localInstalled = new Map<string, CachedInstalledArtifact>();
  private localSeed?: CachedSeedArtifact;
  private warmupTask?: Promise<void>;
  private readonly timers = new Map<string, () => void>();
  private readonly listeners = new Set<(event: CapsuleProgress) => void>();
  private progress: CapsuleProgress = { phase: 'Idle' };
  private nextFocus = 0;
  private initialized?: Promise<void>;
  private checking?: Promise<void>;
  private policyCheck?: Promise<Download | undefined>;
  private checkController?: AbortController;
  private download?: Download;
  private current?: { mount: CapsuleMount; releaseInstalled?: () => void };
  private seed?: VerifiedCapsulePolicy;
  private seedRegistered = false;
  private seedValid = false;
  private started = false;
  private stopped = false;

  constructor(private readonly options: ManagerOptions) {
    this.store = options.store;
    this.clock = options.clock ?? systemClock;
    this.verifier = options.verifyInstalled ?? verifyInstalled;
    this.installer = new CapsuleInstaller(this.store.paths, options.source, options.host);
  }

  private get seedTrust() {
    return { keys: this.options.keys, scope: this.store.scope, config: this.options.host };
  }

  private initialize() {
    if (!this.store.isPersistent()) throw new Error('胶囊持久化不可用');
    if (!this.initialized) {
      this.initialized = this.restore().catch((error) => {
        this.initialized = undefined;
        throw error;
      });
    }
    return this.initialized;
  }

  private trustedPolicy(stored = this.store.trustedState(this.options.keys)) {
    return trustedFloor({
      seed: this.seed,
      persisted: stored?.persisted,
      rollbackProof: stored?.rollbackProof,
    });
  }

  private async ensureSeedReady() {
    if (!this.seed || this.seedRegistered || !this.trustedPolicy()) return;
    try {
      this.store.registerSeed(this.seed, this.clock.now());
      this.seedRegistered = true;
      await this.readSeed();
    } catch {
      this.seedValid = false;
    }
  }

  private async restore() {
    this.localInstalled.clear();
    this.localSeed = undefined;
    const { keys, signedSeed } = this.options;
    const stored = this.store.trustedState(keys);
    if (signedSeed) {
      // 签名无效的种子没有决策权，仍可使用独立验签的热更包。
      this.seed = await seedPolicy(signedSeed, this.seedTrust).catch(() => undefined);
      if (this.seed) {
        const decision = evaluateIncomingPolicy(this.seed, {
          persisted: stored?.persisted,
          rollbackProof: stored?.rollbackProof,
        });
        if (decision === 'accept') this.store.accept(this.seed, keys, null, this.clock.now(), 'seed');
        // 种子与缓存冲突时不覆盖持久化下限，也不断开更新链路，允许拉取更高序号的已签名修复策略。
        await this.ensureSeedReady();
      }
    }
    await this.store.recover(async (record) => {
      const artifact = this.historical(record);
      const dir = this.store.paths.artifact(record.artifactId);
      const fingerprint = await fingerprintTree(dir).catch(() => '');
      try {
        const entry = await this.verifier(dir, artifact, this.options.host);
        const cached: CachedInstalledArtifact = {
          artifact, rootDir: entry.rootDir, reader: entry.reader,
          signedPolicy: record.signedPolicy,
          fingerprint: fingerprint || await fingerprintTree(dir).catch(() => ''),
        };
        if (cached.fingerprint) this.localInstalled.set(record.artifactId, cached);
      } catch (error) {
        // recover 在同一事务内移除损坏指针并保留故障记录。
        this.localInstalled.delete(record.artifactId);
        if (isIntegrityFailure(error)) this.addFailure(record, artifact, 'integrity');
        throw error;
      }
    });
  }

  private async readSeed() {
    const { signedSeed } = this.options;
    if (!this.seed || !signedSeed) return;
    const target = this.seed.policy.target;
    this.seedValid = false;
    this.localSeed = undefined;
    try {
      const seed = await loadCapsuleSeed(signedSeed, true, this.seedTrust);
      if (seed.kind !== 'signed' || seed.verified.payloadSha256 !== this.seed.payloadSha256) return;
      this.seedValid = true;
      this.localSeed = {
        payloadSha256: this.seed.payloadSha256, artifact: seed.verified.policy.target,
        rootDir: seed.rootDir, reader: seed.reader,
        fingerprint: await fingerprintTree(seed.rootDir).catch(() => ''),
      };
      return seed;
    } catch (error) {
      // 信封被替换时拒绝该来源，但不能将签名拒绝算到原制品名下。
      const current = await seedPolicy(signedSeed, this.seedTrust).catch(() => undefined);
      if (current?.payloadSha256 === this.seed.payloadSha256 && isIntegrityFailure(error)) {
        this.saveFailure(target, 'integrity');
      }
    }
  }

  private async seedCandidate() {
    if (!this.seedRegistered || !this.seed) return undefined;
    const cached = this.localSeed;
    if (cached && this.seedValid && cached.payloadSha256 === this.seed.payloadSha256) {
      const fingerprint = await fingerprintTree(cached.rootDir).catch(() => '');
      if (fingerprint && fingerprint === cached.fingerprint) return cached;
    }
    await this.readSeed();
    const next = this.localSeed;
    return next && this.seedValid && next.payloadSha256 === this.seed.payloadSha256 ? next : undefined;
  }

  /** 恢复按钮点击时也要复查最新策略，不能复用渲染进程中旧的授权。 */
  admission() {
    try {
      if (!this.initialized || !this.store.isPersistent()) return;
      const policy = this.trustedPolicy()?.policy;
      if (!policy) return;
      return {
        targetId: policy.target.artifactId, force: policy.mode === 'force', remoteAllowed: policy.remoteAllowed,
        upgrade: checkCompatibility(policy.target, this.options.host) === 'too-old',
      };
    } catch {
      return;
    }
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

  /** 启动预热：恢复持久化状态、种子与本地候选缓存，不访问网络且不阻塞启动。 */
  warmUp(): Promise<void> {
    if (this.stopped || !this.store.isPersistent()) return Promise.resolve();
    if (!this.warmupTask) {
      this.warmupTask = this.runWarmUp().catch(() => { /* 预热失败由打开路径按需校验与安全回退接管。 */ });
    }
    return this.warmupTask;
  }

  private async runWarmUp() {
    try {
      await this.initialize();
    } catch {
      return;
    }
    if (!this.stopped) await this.primeLocalCache();
  }

  private async primeLocalCache() {
    if (this.stopped) return;
    await this.store.serial(async () => {
      if (this.stopped) return;
      const records = this.store.records();
      this.pruneLocalCache(records);
      if (this.seedRegistered) await this.seedCandidate();
      for (const record of records) {
        if (record.gcPending || record.artifactId === this.seed?.policy.target.artifactId) continue;
        await this.resolveInstalled(record);
      }
    });
  }

  start() {
    if (this.started || this.stopped || !this.store.isPersistent()) return;
    this.started = true;
    void this.warmUp();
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
  onFocus() {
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
    // 正常退出必须在持久化存储关闭前同步取消启动，只有异常退出才留下 pendingBoot。
    if (this.current) {
      const { mount, releaseInstalled } = this.current;
      this.current = undefined;
      mount.draining = true;
      releaseInstalled?.();
      this.store.endMount(mount.artifactId);
    }
    this.localInstalled.clear();
    this.localSeed = undefined;
  }

  private idleGc() {
    if (!this.stopped && this.initialized && this.store.isPersistent()) {
      void this.store.collect().catch(() => { /* 空闲期或下次启动继续清理。 */ });
    }
  }

  /** 仅等待策略请求和准入决策，尾部检查仍可在旧下载期间接收撤销策略。 */
  async waitForPolicyCheck() {
    await this.policyCheck;
  }

  /** 手动调用不受时间节流。共享检查只覆盖请求和接受策略，返回值仍等待对应下载。 */
  checkForUpdate(): Promise<void> {
    if (this.checking) return this.checking;
    if (this.stopped || !this.store.isPersistent()) return Promise.resolve();
    const controller = new AbortController();
    this.checkController = controller;
    this.policyCheck = this.check(controller.signal).finally(() => {
      this.policyCheck = undefined;
      this.checking = undefined;
      this.checkController = undefined;
    });
    this.checking = this.policyCheck.then((result) => result?.promise);
    return this.checking;
  }

  private async check(signal: AbortSignal) {
    const { source, keys } = this.options;
    try {
      await this.initialize();
      signal.throwIfAborted();
      if (!this.download) this.report({ phase: 'Checking' });
      const etag = this.trustedPolicy() ? this.store.state().etag : null;
      const response = await source.fetchPolicy(etag ?? undefined, signal);
      return await this.store.serial(async () => {
        signal.throwIfAborted();
        if (response.notModified) {
          const stored = this.store.trustedState(keys);
          const accepted = stored && this.trustedPolicy(stored);
          if (!stored || !accepted || !etag || etag !== this.store.state().etag) {
            throw new Error('未修改响应缺少对应的已验签策略或 ETag');
          }
          this.store.checked(this.clock.now(), null);
          return this.plan(stored.persisted, stored.rollbackProof);
        }
        const incoming = verifyCapsulePolicy(response.bytes, keys, this.store.scope);
        const accepted = this.store.accept(incoming, keys, response.etag, this.clock.now(), 'network', this.seed);
        await this.ensureSeedReady();
        return this.plan(accepted.persisted, accepted.rollbackProof);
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
    candidates: CapsuleCandidate[] = [], failedAttempts: string[] = [], rollbackProof?: VerifiedCapsulePolicy) {
    const { lastKnownGoodId, previousGoodId, pendingBoot } = this.store.state();
    return selectBootCandidate({
      persisted, seed: this.seed, rollbackProof, host: this.options.host, candidates,
      lastKnownGoodId, previousGoodId, pendingBoot, failedAttempts,
      failedVersions: records.flatMap((item) => item.failedVersions),
    });
  }

  private historical(record: CapsuleArtifactRecord) {
    const { target } = verifyCapsulePolicy(record.signedPolicy, this.options.keys, this.store.scope).policy;
    if (target.artifactId !== record.artifactId || target.revision !== record.revision ||
        target.filesSha256 !== record.filesSha256) throw new Error('历史制品记录与签名不符');
    return target;
  }

  private plan(accepted: VerifiedCapsulePolicy, rollbackProof?: VerifiedCapsulePolicy) {
    const { target } = accepted.policy;
    const id = target.artifactId;
    const records = this.store.records();
    const local: CapsuleCandidate[] = [];
    if (this.seed && this.seedValid) {
      local.push({ ...this.store.scope, source: 'seed', artifact: this.seed.policy.target, integrityVerified: true });
    }
    const decision = this.selection(accepted, records, local, [], rollbackProof);
    if (this.download) {
      if (decision.shouldDownload && sameTarget(target, this.download.target)) {
        // 同一下载可能切换强制模式或撤销浏览器授权，立即通知工作区复查策略。
        this.report(this.progress);
        return this.download;
      }
      this.download.controller.abort();
      this.download = undefined;
    }
    const state = this.store.state();
    // 休眠不会卸载已安装的健康制品。轮询只核对准入与历史元数据，重新挂载时仍执行 H0。
    if (state.activeArtifactId === null && state.lastKnownGoodId === id &&
        (decision.shouldDownload || (decision.kind === 'local' && decision.candidate.artifact.artifactId === id))) {
      const record = records.find((item) => item.artifactId === id && !item.gcPending);
      if (record && sameTarget(this.historical(record), target)) {
        this.report({ phase: 'Idle', artifactId: id });
        return;
      }
    }
    if (!decision.shouldDownload) {
      if ('targetCompatibility' in decision && decision.targetCompatibility !== 'compatible') {
        this.report({ phase: 'Incompatible', artifactId: id });
      }
      if (decision.kind === 'local' && decision.reason === 'target' && this.current?.mount.artifactId !== id) {
        this.store.stage(accepted, this.clock.now());
        this.report({ phase: 'Staged', artifactId: id });
      } else this.report({ phase: 'Idle' });
      return;
    }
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
    let corruptReuse = false;
    progress({ phase: 'Downloading', bytes: 0 });
    try {
      await this.installer.install(target, {
        signal,
        onReuseFailure: (error) => { corruptReuse = isIntegrityFailure(error); },
        onProgress: (bytes) => progress({ phase: 'Downloading', bytes }),
        onPhase: (phase) => progress({ phase }),
        commit: (publish) => this.store.serial(async () => {
          signal.throwIfAborted();
          const latest = this.store.trustedState(this.options.keys);
          if (task !== this.download || !latest || !sameTarget(latest.persisted.policy.target, target) ||
              !this.selection(latest.persisted, this.store.records(), [], [], latest.rollbackProof).shouldDownload) {
            throw new Error('制品已失去准入资格');
          }
          await publish();
          signal.throwIfAborted();
          this.store.stage(latest.persisted, this.clock.now());
        }),
      });
      if (this.store.state().stagedArtifactId === target.artifactId) progress({ phase: 'Staged' });
      else progress({ phase: 'Idle' });
    } catch (error) {
      if (signal.aborted || this.download !== task) return;
      if (corruptReuse) {
        // 复用也可能发生在提交队列内部，等安装退出后再入队，避免等待自身。
        await this.store.serial(() => {
          if (signal.aborted || this.download !== task) return;
          const record = this.store.records().find((item) => item.artifactId === target.artifactId);
          if (record && sameTarget(this.historical(record), target)) this.saveFailure(target, 'integrity');
        });
      }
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
      let stored: PersistedCapsuleTrust | undefined;
      try { stored = this.store.trustedState(this.options.keys); } catch { return untrusted; }
      if (!stored || this.stopped) return untrusted;
      const seed = this.seedRegistered ? await this.seedCandidate() : undefined;
      const records = this.store.records();
      this.pruneLocalCache(records);
      const state = this.store.state();
      const needed = new Set<string>([stored.persisted.policy.target.artifactId]);
      if (state.lastKnownGoodId) needed.add(state.lastKnownGoodId);
      if (state.previousGoodId) needed.add(state.previousGoodId);
      if (state.pendingBoot?.artifactId) needed.add(state.pendingBoot.artifactId);
      const candidates: CapsuleCandidate[] = [];
      const readers = new Map<string, LocalArtifactReader>();
      if (seed) {
        const artifact = seed.artifact;
        candidates.push({ ...this.store.scope, source: 'seed', artifact, integrityVerified: true });
        readers.set(artifact.artifactId, seed);
      }
      for (const record of records) {
        if (record.gcPending || record.artifactId === this.seed?.policy.target.artifactId) continue;
        if (!needed.has(record.artifactId)) continue;
        const entry = await this.resolveInstalled(record);
        if (!entry) continue;
        readers.set(record.artifactId, entry);
        candidates.push({ ...this.store.scope, source: 'installed', artifact: entry.artifact, integrityVerified: true });
      }
      const result = this.selection(stored.persisted, this.store.records(), candidates, failedAttempts, stored.rollbackProof);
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
      // 只读种子的视图和请求不占用同摘要热更目录，仍按挂载代次等待请求排空。
      const releaseInstalled = result.candidate.source === 'installed'
        ? this.store.lease(artifactId, 'mountedViews') : undefined;
      this.current = { mount, releaseInstalled };
      if (this.progress.artifactId === artifactId && this.progress.phase === 'Staged') this.report({ phase: 'Idle' });
      return { kind: 'local', mount, retest: result.retest };
    });
  }

  /** 同摘要、宿主和桥协议共用滑动窗口，单纯提高策略序号不能重置隔离。 */
  private addFailure(record: CapsuleArtifactRecord, artifact: CapsuleArtifact, reason: CapsuleFailureRecord['reason']) {
    const { orbitVersion } = this.options.host;
    const { bridgeProtocol, artifactId } = artifact;
    const now = this.clock.now();
    const prior = record.failedVersions.find((item) =>
      item.orbitVersion === orbitVersion && item.bridgeProtocol === bridgeProtocol);
    if (prior?.quarantined && (reason !== 'integrity' || prior.reason === 'integrity')) return;
    const recent = prior && prior.count > 0 && now - prior.lastFailedAt <= 600_000 && now >= prior.lastFailedAt;
    const count = recent ? prior.count + 1 : 1;
    const failure: CapsuleFailureRecord = {
      artifactId, orbitVersion, bridgeProtocol, policySeq: this.store.state().highestPolicySeq, reason,
      count, firstFailedAt: recent ? prior.firstFailedAt : now, lastFailedAt: now,
      quarantined: reason === 'integrity' || count >= 2,
    };
    if (prior) Object.assign(prior, failure);
    else record.failedVersions.push(failure);
  }

  private saveFailure(artifact: CapsuleArtifact, reason: CapsuleFailureRecord['reason']) {
    if (reason === 'integrity') {
      this.localInstalled.delete(artifact.artifactId);
      if (this.localSeed?.artifact.artifactId === artifact.artifactId) this.localSeed = undefined;
    }
    const record = this.store.records().find((item) => item.artifactId === artifact.artifactId);
    if (!record) throw new Error('未找到故障制品');
    this.addFailure(record, artifact, reason);
    this.store.setFailures(artifact.artifactId, record.failedVersions);
  }

  private pruneLocalCache(records: CapsuleArtifactRecord[]) {
    const present = new Set(records.filter((item) => !item.gcPending).map((item) => item.artifactId));
    for (const id of this.localInstalled.keys()) {
      if (!present.has(id)) this.localInstalled.delete(id);
    }
  }

  /** 复用元数据未变化的预热读取器；目录变化时仅对当前候选重新执行本地校验。 */
  private async resolveInstalled(record: CapsuleArtifactRecord): Promise<CachedInstalledArtifact | undefined> {
    const id = record.artifactId;
    const dir = this.store.paths.artifact(id);
    const cached = this.localInstalled.get(id);
    const policyMatches = !!cached && sameSignedPolicy(cached.signedPolicy, record.signedPolicy);
    if (cached && policyMatches) {
      const fingerprint = await fingerprintTree(dir).catch(() => '');
      if (fingerprint && fingerprint === cached.fingerprint) return cached;
    }
    this.localInstalled.delete(id);
    let artifact: CapsuleArtifact;
    if (cached && policyMatches) artifact = cached.artifact;
    else {
      try { artifact = this.historical(record); } catch { return undefined; }
    }
    const fingerprint = await fingerprintTree(dir).catch(() => '');
    try {
      const entry = await this.verifier(dir, artifact, this.options.host);
      const next: CachedInstalledArtifact = {
        artifact, rootDir: entry.rootDir, reader: entry.reader,
        signedPolicy: record.signedPolicy,
        fingerprint: fingerprint || await fingerprintTree(dir).catch(() => ''),
      };
      if (next.fingerprint) this.localInstalled.set(id, next);
      return next;
    } catch (error) {
      if (isIntegrityFailure(error)) this.saveFailure(artifact, 'integrity');
      return undefined;
    }
  }

  recordFailure(boot: CapsulePendingBoot, reason: CapsuleFailureRecord['reason']) {
    return this.store.serial(() => {
      if (this.current?.mount.boot !== boot || this.stopped) return;
      const record = this.store.records().find((item) => item.artifactId === boot.artifactId);
      if (record) this.saveFailure(this.historical(record), reason);
    });
  }

  advance(boot: CapsulePendingBoot, stage: 'H1' | 'H2') {
    return this.store.serial(() => {
      if (!this.stopped && this.current?.mount.boot === boot) this.store.advance(boot, stage);
    });
  }

  /** 由健康模块在 H3 通过后调用，旧尝试的迟到事件不能晋升新挂载。 */
  confirmHealthy(boot: CapsulePendingBoot) {
    return this.store.serial(() => {
      if (this.current?.mount.mountId !== boot.mountId || this.current.mount.draining) {
        throw new Error('胶囊挂载已失效');
      }
      const policy = this.trustedPolicy()?.policy;
      const record = this.store.records().find((item) => item.artifactId === boot.artifactId);
      if (!policy || !record || (policy.mode === 'force' && policy.target.artifactId !== boot.artifactId) ||
          policy.revokedArtifactIds.includes(boot.artifactId) || record.revision < (policy.minAllowedRevision ?? 1)) {
        throw new Error('当前策略不再允许晋升该版本');
      }
      this.store.healthy(boot, this.clock.now());
      this.idleGc();
    });
  }

  retainRequest(mountId: string) {
    const mount = this.current?.mount;
    if (!mount || mount.mountId !== mountId || mount.draining) throw new Error('挂载已失效或正在排空');
    const release = this.current?.releaseInstalled && this.store.lease(mount.artifactId, 'activeRequests');
    mount.activeRequests++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      release?.();
      mount.activeRequests--;
      if (mount.draining && !mount.activeRequests) this.finishDrain(mount);
    };
  }

  private finishDrain(mount: CapsuleMount) {
    if (this.current?.mount !== mount) return;
    this.current.releaseInstalled?.();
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
