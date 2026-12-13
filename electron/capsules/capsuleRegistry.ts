import { isCapsuleChannel } from '../../src/shared/capsule';
import { CapsuleHealth } from './capsuleHealth';
import { capsuleKeys } from './capsuleKeys';
import { CapsuleManager, systemClock, type CapsuleClock } from './capsuleManager';
import { validateChannelConfig } from './capsuleSeed';
import { CapsuleStore } from './capsuleStore';
import type { CapsuleChannelConfig, CapsulePersistencePort, CapsuleScope, TrustedKeyRing } from './capsuleTypes';
import { OrbitCapsuleSource, type CapsuleSource } from './sources/orbitCapsuleSource';

interface RegistryOptions {
  /** 由宿主固定当前环境，推送没有选择环境的权限。 */
  environment: CapsuleScope['environment'];
  persistence: CapsulePersistencePort;
  userData: string;
  resources?: string;
  orbitVersion: string;
  online?: () => boolean;
  clock?: CapsuleClock;
  createSource?: (scope: CapsuleScope) => CapsuleSource;
  keys?: (environment: CapsuleScope['environment'], channel: string) => TrustedKeyRing;
}

interface Registration {
  readonly source: CapsuleSource;
  readonly store: CapsuleStore;
  readonly manager: CapsuleManager;
  readonly health: CapsuleHealth;
  cancelHint?: () => void;
}

/** 只有宿主能注册渠道。每项独享检查队列、租约、挂载与健康观察。 */
export class CapsuleRegistry {
  private readonly entries = new Map<string, Registration>();
  private readonly resourceNames = new Set<string>();
  private readonly clock: CapsuleClock;
  private started = false;
  private disposed = false;

  constructor(private readonly options: RegistryOptions) {
    this.clock = options.clock ?? systemClock;
  }

  register(config: CapsuleChannelConfig, environment = this.options.environment) {
    if (this.disposed) throw new Error('胶囊注册表已关闭');
    validateChannelConfig(config);
    const { channel } = config;
    const key = environment + '/' + channel;
    if (this.entries.has(key)) throw new Error('胶囊渠道重复注册');
    const names = [config.distDirName.toLowerCase(), config.seedFileName.toLowerCase()];
    if (names.some((name) => this.resourceNames.has(name))) throw new Error('胶囊种子资源名冲突');

    const { userData, persistence, orbitVersion, resources, online, createSource, keys = capsuleKeys } = this.options;
    const store = new CapsuleStore(persistence, userData, { environment, channel });
    const source = createSource ? createSource(store.scope) : new OrbitCapsuleSource(store.scope);
    const manager = new CapsuleManager({
      store, source, keys: keys(environment, channel), signedSeed: resources, clock: this.clock,
      host: { ...config, orbitVersion },
    });
    const health = new CapsuleHealth(manager, this.clock, online);
    const entry = { source, store, manager, health };
    this.entries.set(key, entry);
    for (const name of names) this.resourceNames.add(name);
    if (this.started) manager.start();
    return entry;
  }

  get(channel: string, environment = this.options.environment): Omit<Registration, 'cancelHint'> | undefined {
    return this.entries.get(environment + '/' + channel);
  }

  start() {
    if (this.disposed || this.started) return;
    this.started = true;
    for (const { manager } of this.entries.values()) manager.start();
  }

  onSuspend() {
    for (const { health } of this.entries.values()) health.setPaused('sleep', true);
  }

  onResume() {
    for (const { health, manager } of this.entries.values()) {
      health.setPaused('sleep', false);
      manager.onResume();
    }
  }

  onNetworkRestored() {
    for (const { manager } of this.entries.values()) manager.onNetworkRestored();
  }

  /** 每个渠道在首条提示后合并一秒。仅验签结果可推进序号，乱序提示也不能覆盖本地状态。 */
  notifyUpdated(channel: string, policySeq: number) {
    if (!isCapsuleChannel(channel) || !Number.isSafeInteger(policySeq) || policySeq <= 0) return;
    const entry = this.entries.get(this.options.environment + '/' + channel);
    if (!entry || entry.cancelHint) return;
    entry.cancelHint = this.clock.schedule(1000, () => {
      void this.checkAfterHint(entry);
    });
  }

  /** 在途检查可能已取到旧信封，等待策略决策结束的这段时间仍合并所有提示。 */
  private async checkAfterHint(entry: Registration) {
    try { await entry.manager.waitForPolicyCheck(); } catch { /* 上一次失败仍要复查。 */ }
    entry.cancelHint = undefined;
    if (this.disposed) return;
    try { await entry.manager.checkForUpdate(); } catch { /* 错误由管理器上报，后台轮询继续补齐。 */ }
  }

  dispose() {
    this.disposed = true;
    for (const { cancelHint, health, manager } of this.entries.values()) {
      cancelHint?.();
      health.dispose();
      try { manager.dispose(); } catch { /* 单个渠道的存储故障不能阻止其余挂载释放。 */ }
    }
    this.entries.clear();
    this.resourceNames.clear();
  }
}
