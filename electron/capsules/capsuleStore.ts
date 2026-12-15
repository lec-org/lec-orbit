import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { capsulePaths, ensureDirectories, exists } from './capsuleInstaller';
import type {
  CapsuleArtifactRecord, CapsuleChannelState, CapsuleFailureRecord, CapsulePendingBoot, CapsulePersistencePort, CapsuleScope,
  PersistedCapsuleTrust, StoredCapsulePolicy, TrustedKeyRing, VerifiedCapsulePolicy,
} from './capsuleTypes';
import { verifyCapsulePolicy } from './capsuleVerifier';
import { evaluateIncomingPolicy } from './capsulePolicy';

type Lease = 'mountedViews' | 'activeRequests' | 'activeInstalls';
interface GcOptions {
  rename?: (from: string, to: string) => Promise<void>;
  remove?: (file: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

const locked = (error: unknown) =>
  ['EBUSY', 'EPERM', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '');

function pointers(state: CapsuleChannelState) {
  return [state.stagedArtifactId, state.activeArtifactId, state.lastKnownGoodId,
    state.previousGoodId, state.pendingBoot?.artifactId];
}

function unwrapAcceptedPolicy(raw: StoredCapsulePolicy): { envelope: unknown; rollbackProof?: unknown } {
  if (raw && typeof raw === 'object' && 'envelope' in raw) {
    const keys = Object.keys(raw);
    if (keys.length !== 2 || !('rollbackProof' in raw)) {
      throw new Error('胶囊防重放记录异常');
    }
    return { envelope: raw.envelope, rollbackProof: raw.rollbackProof };
  }
  return { envelope: raw };
}

/** 每个环境和渠道由一个 Store 持有提交队列；网络和解压不占用队列。 */
export class CapsuleStore {
  readonly paths;
  private tail = Promise.resolve();
  private readonly leases = new Map<string, Record<Lease, number>>();
  private readonly retiring = new Set<string>();
  private collecting?: Promise<void>;
  private seedId?: string;
  private readonly stale = new Set<string>();

  constructor(private readonly db: CapsulePersistencePort, userData: string, readonly scope: CapsuleScope,
    private readonly gc: GcOptions = {}) {
    this.scope = Object.freeze({ environment: scope.environment, channel: scope.channel });
    this.paths = capsulePaths(userData, this.scope);
  }

  isPersistent() { return this.db.isPersistent(); }

  serial<T>(work: () => T | Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.then(() => {}, () => {});
    return result;
  }

  state(): CapsuleChannelState {
    return this.db.getCapsuleChannel(this.scope) ?? {
      ...this.scope, highestPolicySeq: 0, acceptedPolicy: null, payloadSha256: null, etag: null,
      stagedArtifactId: null, activeArtifactId: null, lastKnownGoodId: null, previousGoodId: null,
      pendingBoot: null, lastSuccessfulCheckAt: null, lastPolicyChangedAt: null, lastCheckError: null,
    };
  }

  records() { return this.db.listCapsuleArtifacts(this.scope); }

  /** 每次从库中恢复信任下限都重新验签，异常时不能降级为首次安装。 */
  trustedState(keys: TrustedKeyRing): PersistedCapsuleTrust | undefined {
    const state = this.state();
    if (!state.acceptedPolicy) {
      if (state.highestPolicySeq !== 0 || state.payloadSha256 !== null || state.etag !== null || pointers(state).some(Boolean) ||
          this.records().length) throw new Error('胶囊策略记录缺失');
      return;
    }
    const raw = unwrapAcceptedPolicy(state.acceptedPolicy);
    const persisted = verifyCapsulePolicy(raw.envelope, keys, this.scope);
    if (state.highestPolicySeq !== persisted.policy.policySeq || state.payloadSha256 !== persisted.payloadSha256) {
      throw new Error('胶囊防重放记录异常');
    }
    let rollbackProof: VerifiedCapsulePolicy | undefined;
    if (raw.rollbackProof !== undefined) {
      rollbackProof = verifyCapsulePolicy(raw.rollbackProof, keys, this.scope);
      if (rollbackProof.policy.action !== 'rollback' ||
          evaluateIncomingPolicy(persisted, { persisted: rollbackProof }) !== 'accept') {
        throw new Error('胶囊防重放记录异常');
      }
    }
    return { persisted, rollbackProof };
  }

  trusted(keys: TrustedKeyRing): VerifiedCapsulePolicy | undefined {
    return this.trustedState(keys)?.persisted;
  }

  accept(incoming: VerifiedCapsulePolicy, keys: TrustedKeyRing, etag: string | null, now: number,
    source: 'seed' | 'network' = 'network', seed?: VerifiedCapsulePolicy): PersistedCapsuleTrust {
    this.assertScope(incoming.policy);
    const stored = this.trustedState(keys);
    const persisted = stored?.persisted;
    const decision = evaluateIncomingPolicy(incoming, { seed, persisted, rollbackProof: stored?.rollbackProof });
    if (decision !== 'accept' && decision !== 'idempotent') throw new Error('拒绝策略重放、冲突或未授权降级');
    const state = this.state();
    const { policy, payloadSha256, envelope } = incoming;
    const priorRollback = persisted?.policy.action === 'rollback' ? persisted : stored?.rollbackProof;
    const nextRollbackProof = policy.action === 'publish' && priorRollback &&
      policy.target.revision < policy.policySeq &&
      evaluateIncomingPolicy(incoming, { persisted: priorRollback }) === 'accept'
      ? priorRollback
      : undefined;
    const acceptedPolicy: StoredCapsulePolicy = nextRollbackProof
      ? { envelope, rollbackProof: nextRollbackProof.envelope }
      : envelope;
    // 同一摘要的修订号和兼容条件也必须不变。
    if (state.stagedArtifactId !== policy.target.artifactId ||
        JSON.stringify(persisted?.policy.target) !== JSON.stringify(policy.target)) state.stagedArtifactId = null;
    if (decision === 'accept') state.lastPolicyChangedAt = now;
    this.db.saveCapsuleChannel({
      ...state, highestPolicySeq: policy.policySeq, acceptedPolicy, payloadSha256, etag,
      lastSuccessfulCheckAt: source === 'network' ? now : state.lastSuccessfulCheckAt,
      lastCheckError: source === 'network' ? null : state.lastCheckError,
    });
    return { persisted: incoming, rollbackProof: nextRollbackProof };
  }

  checked(now: number, error: string | null) {
    const state = this.state();
    if (!error) state.lastSuccessfulCheckAt = now;
    state.lastCheckError = error;
    this.db.saveCapsuleChannel(state);
  }

  /** 调用方已在队列内复查最新信封及目录，制品与暂存指针同事务可见。 */
  stage(verified: VerifiedCapsulePolicy, now: number) {
    const state = this.state();
    const { target, policySeq } = verified.policy;
    if (state.payloadSha256 !== verified.payloadSha256 || state.highestPolicySeq !== policySeq) {
      throw new Error('待提交胶囊策略已过时');
    }
    const id = target.artifactId;
    state.stagedArtifactId = state.activeArtifactId === id ? null : id;
    this.db.saveCapsuleChannel(state, [this.artifactRecord(verified, now)]);
  }

  /** 种子登记为只读制品，目录留在应用资源区，不参与热更目录回收。 */
  registerSeed(seed: VerifiedCapsulePolicy, now: number) {
    this.db.saveCapsuleChannel(this.state(), [this.artifactRecord(seed, now)]);
    this.seedId = seed.policy.target.artifactId;
  }

  private assertScope({ environment, channel }: CapsuleScope) {
    if (environment !== this.scope.environment || channel !== this.scope.channel) throw new Error('胶囊作用域不匹配');
  }

  private artifactRecord(verified: VerifiedCapsulePolicy, now: number): CapsuleArtifactRecord {
    this.assertScope(verified.policy);
    const { target } = verified.policy;
    const previous = this.records().find((item) => item.artifactId === target.artifactId);
    return {
      ...this.scope, artifactId: target.artifactId, revision: target.revision,
      filesSha256: target.filesSha256, signedPolicy: verified.envelope, installedAt: previous?.installedAt ?? now,
      healthyAt: previous?.healthyAt ?? null, failedVersions: previous?.failedVersions ?? [], gcPending: false,
    };
  }

  private record(id: string) {
    const record = this.records().find((item) => item.artifactId === id);
    if (!record) throw new Error('胶囊制品未登记');
    return record;
  }

  setFailures(id: string, failures: CapsuleFailureRecord[]) {
    if (failures.some((item) => item.artifactId !== id)) throw new Error('故障记录摘要不匹配');
    const state = this.state();
    if (state.stagedArtifactId === id && failures.some((item) => item.quarantined)) state.stagedArtifactId = null;
    // 确定损坏的目录不能再作为回退目标，现有挂载和请求仍由租约保护到排空。
    if (failures.some((item) => item.reason === 'integrity')) {
      if (state.lastKnownGoodId === id) state.lastKnownGoodId = null;
      if (state.previousGoodId === id) state.previousGoodId = null;
    }
    this.db.saveCapsuleChannel(state, [{ ...this.record(id), failedVersions: failures }]);
  }

  advance(boot: CapsulePendingBoot, stage: 'H1' | 'H2') {
    const state = this.state();
    const pending = state.pendingBoot;
    if (!pending || pending.attemptId !== boot.attemptId || pending.mountId !== boot.mountId ||
        pending.artifactId !== boot.artifactId) return;
    pending.stage = stage;
    this.db.saveCapsuleChannel(state);
  }

  /** 复测机会与启动记录同时落盘，异常退出后也不可重复领取。 */
  beginBoot(boot: CapsulePendingBoot, retest?: CapsuleFailureRecord) {
    const state = this.state();
    const record = this.record(boot.artifactId);
    if (retest) {
      if (retest.artifactId !== boot.artifactId || record.failedVersions.some((item) =>
        item.retestAttempted && item.bridgeProtocol === retest.bridgeProtocol && item.orbitVersion === retest.orbitVersion)) {
        throw new Error('胶囊复测机会无效或已使用');
      }
      record.failedVersions.push(retest);
    }
    state.pendingBoot = boot;
    state.activeArtifactId = boot.artifactId;
    if (state.stagedArtifactId === boot.artifactId) state.stagedArtifactId = null;
    this.db.saveCapsuleChannel(state, [record]);
  }

  endMount(id: string) {
    const state = this.state();
    if (state.activeArtifactId !== id) return;
    state.activeArtifactId = null;
    if (state.pendingBoot?.artifactId === id) state.pendingBoot = null;
    this.db.saveCapsuleChannel(state);
  }

  /** 只有当前启动尝试通过 H3 才允许滚动健康指针。 */
  healthy(boot: CapsulePendingBoot, now: number) {
    const state = this.state();
    if (state.pendingBoot?.attemptId !== boot.attemptId || state.pendingBoot.mountId !== boot.mountId ||
        state.pendingBoot.artifactId !== boot.artifactId ||
        state.activeArtifactId !== boot.artifactId) throw new Error('胶囊启动尝试已失效');
    const record = this.record(boot.artifactId);
    if (state.lastKnownGoodId !== boot.artifactId) state.previousGoodId = state.lastKnownGoodId;
    state.lastKnownGoodId = boot.artifactId;
    state.pendingBoot = null;
    record.healthyAt = now;
    record.failedVersions = [];
    this.db.saveCapsuleChannel(state, [record]);
  }

  /** 请求须在首次异步等待前获取租约，多个完成回调可安全重复释放。 */
  lease(id: string, kind: Lease) {
    if (this.retiring.has(id)) throw new Error('胶囊正在回收');
    const counters = this.leases.get(id) ?? { mountedViews: 0, activeRequests: 0, activeInstalls: 0 };
    this.leases.set(id, counters);
    counters[kind]++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      counters[kind]--;
      if (!Object.values(counters).some(Boolean)) this.leases.delete(id);
    };
  }

  /** 仅在首次分配任务前执行。上次进程的视图已失效，未完成启动保留给回退选择。 */
  async recover(verify?: (record: CapsuleArtifactRecord) => Promise<void>) {
    await this.serial(async () => {
      const state = this.state();
      await ensureDirectories(this.paths);
      const available = new Set<string>();
      const missing: CapsuleArtifactRecord[] = [];
      for (const record of this.records()) {
        if (record.gcPending) continue;
        if (record.artifactId === this.seedId) {
          available.add(record.artifactId);
          continue;
        }
        try {
          if (await exists(this.paths.artifact(record.artifactId))) {
            await verify?.(record);
            available.add(record.artifactId);
            continue;
          }
        } catch (error) {
          // 文件占用等系统故障不能视为制品损坏。挂载前仍须重新复核。
          const code = (error as NodeJS.ErrnoException).code;
          if (code && code !== 'ENOENT' && code !== 'ENOTDIR') {
            available.add(record.artifactId);
            continue;
          }
        }
        missing.push({ ...record, gcPending: true });
      }
      state.activeArtifactId = null;
      for (const key of ['stagedArtifactId', 'lastKnownGoodId', 'previousGoodId'] as const) {
        if (!available.has(state[key] ?? '')) state[key] = null;
      }
      if (!available.has(state.pendingBoot?.artifactId ?? '')) state.pendingBoot = null;
      this.db.saveCapsuleChannel(state, missing);
      for (const name of await fs.readdir(this.paths.staging)) {
        this.stale.add(path.join(this.paths.staging, name));
      }
    });
    void this.collect().catch(() => { /* 启动不等待旧文件解锁。 */ });
  }

  private async retry(action: () => Promise<void>) {
    for (const delay of [0, 25, 100, 400]) {
      if (delay) {
        const sleep = this.gc.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
        await sleep(delay);
      }
      try {
        await action();
        return;
      } catch (error) {
        if (!locked(error)) throw error;
      }
    }
    // 文件仍被占用，保留原地标记或回收目录，等待下次空闲期。
  }

  private discard(file: string) {
    const remove = this.gc.remove ?? ((name) => fs.rm(name, { recursive: true, force: true }));
    return this.retry(() => remove(file));
  }

  /** 每次重试重新入队；等待退避与递归删除均不占安装提交队列。 */
  private async retire(id: string) {
    const source = this.paths.artifact(id);
    const dest = path.join(this.paths.trash, randomUUID());
    let moved = false;
    await this.retry(() => this.serial(async () => {
      const state = this.state();
      // 种子位于只读资源区，指针保护其记录；同摘要的热更副本仅在租约释放后移除。
      const seed = id === this.seedId;
      if (this.leases.has(id) || (!seed && pointers(state).includes(id))) return;
      this.retiring.add(id);
      try {
        const record = this.records().find((item) => item.artifactId === id);
        if (await exists(source)) {
          try {
            await (this.gc.rename ?? fs.rename)(source, dest);
            moved = true;
          } catch (error) {
            if (record && !seed) this.db.saveCapsuleChannel(state, [{ ...record, gcPending: true }]);
            throw error;
          }
        }
        if (seed) return;
        // 磁盘回收不得抹掉隔离记录，否则下一轮轮询又会下载同一坏包。
        if (record?.failedVersions.length) this.db.saveCapsuleChannel(state, [{ ...record, gcPending: true }]);
        else if (record) this.db.saveCapsuleChannel(state, [], id);
      } finally {
        this.retiring.delete(id);
      }
    }));
    if (moved) await this.discard(dest);
  }

  collect() {
    if (!this.collecting) {
      this.collecting = this.sweep().finally(() => { this.collecting = undefined; });
    }
    return this.collecting;
  }

  /** 单条路径异常留待下轮重试，不阻断同一渠道的其余清理。 */
  private async cleanEntry(file: string, clean: () => Promise<void>) {
    try {
      await clean();
    } catch (error) {
      console.warn('胶囊目录回收失败，将在空闲时重试', path.basename(file), (error as NodeJS.ErrnoException)?.code);
    }
  }

  private async sweep() {
    const ids = new Set(this.records().map((record) => record.artifactId));
    for (const name of await fs.readdir(this.paths.artifacts)) {
      if (/^[a-f0-9]{64}$/.test(name)) ids.add(name);
    }
    // 只删除启动时拍下的旧路径，不能在空闲清理时重新扫描正在下载的临时文件。
    for (const file of this.stale) {
      await this.cleanEntry(file, async () => {
        await this.discard(file);
        if (!(await exists(file))) this.stale.delete(file);
      });
    }
    for (const name of await fs.readdir(this.paths.trash)) {
      const file = path.join(this.paths.trash, name);
      await this.cleanEntry(file, () => this.discard(file));
    }
    for (const id of ids) await this.cleanEntry(id, () => this.retire(id));
  }
}
