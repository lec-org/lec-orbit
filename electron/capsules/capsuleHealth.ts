import { systemClock, type CapsuleClock, type CapsuleManager } from './capsuleManager';
import type { CapsuleFailureRecord, CapsulePendingBoot } from './capsuleTypes';

type Pause = 'sleep' | 'background' | 'authorization' | 'login';
type Stage = 'H1' | 'H2' | 'H3' | 'healthy' | 'failed';
type Fault = CapsuleFailureRecord['reason'];

/** 只依赖视图的加载与渲染事件，宿主负责提供当前挂载对应的视图。 */
interface CapsuleView {
  getURL(): string;
  on: NodeJS.EventEmitter['on'];
  off: NodeJS.EventEmitter['off'];
}

interface Observer {
  /** 只在本地入口和当前尝试的就绪消息都到达后展示。 */
  ready(): void;
  /** 进程退出后无需握手，仍可交互的编辑器必须先确认。 */
  failed(message: string, canRestore: boolean, gone: boolean): void;
}

const limits = { H1: 10_000, H2: 20_000, H3: 15_000 };
const serviceFailure = /\b(401|403|5\d\d)\b|offline|network|internet|fetch failed|failed to fetch|yjs|provider.*disconnect|sso|auth|oom|断网|离线|网络|登录|授权|协作|权限|内存不足/i;

/** 每次只观察一个挂载。暂停原因独立计数，骨架遮挡不影响前台计时。 */
export class CapsuleHealth {
  private readonly pauses = new Set<Pause>();
  private cancelTimer?: () => void;
  private deadline = 0;
  private remaining = 0;
  private boot?: CapsulePendingBoot;
  private observer?: Observer;
  private detach?: () => void;
  private stage: Stage = 'H1';
  // 晋升属于挂载，入口加载和首绘计时属于每次整页导航。
  private promoted = false;
  private readyReported = false;
  private loaded = false;
  private serviceUnavailable = false;
  private observationLeft = limits.H3;
  private failures: string[] = [];

  constructor(
    private readonly manager: Pick<CapsuleManager, 'advance' | 'confirmHealthy' | 'recordFailure'>,
    private readonly clock: Pick<CapsuleClock, 'now' | 'schedule'> = systemClock,
    private readonly online: () => boolean = () => true,
  ) {}

  get failedAttempts() { return [...this.failures]; }
  newOpening() { this.failures = []; }

  setPaused(reason: Pause, paused: boolean) {
    if (paused === this.pauses.has(reason)) return;
    if (paused) {
      this.pauses.add(reason);
      if (this.cancelTimer && this.timerPaused()) {
        this.remaining = Math.max(0, this.deadline - this.clock.now());
        this.stopTimer();
      }
    } else {
      this.pauses.delete(reason);
      this.resume();
    }
  }

  /** 本地登录壳仍需按时加载并上报首绘，只有登录后的前台时间计入稳定观察。 */
  private timerPaused() {
    return this.pauses.has('authorization') || this.pauses.has('sleep') || this.pauses.has('background') ||
      (this.stage === 'H3' && this.pauses.has('login'));
  }

  private stopTimer() {
    this.cancelTimer?.();
    this.cancelTimer = undefined;
  }

  private resume() {
    const { boot, stage } = this;
    if (!boot || this.timerPaused() || this.cancelTimer || stage === 'failed' || stage === 'healthy') return;
    this.deadline = this.clock.now() + this.remaining;
    this.cancelTimer = this.clock.schedule(this.remaining, () => {
      if (boot !== this.boot || this.stage !== stage || this.timerPaused()) return;
      this.cancelTimer = undefined;
      if (stage === 'H3') {
        this.stage = 'healthy';
        this.promoted = true;
        void this.manager.confirmHealthy(boot).catch(() => {
          if (this.boot === boot) this.fail('应用健康状态未能确认，请安全刷新');
        });
        return;
      }
      if (!this.online()) return this.fail('网络已断开，请联网后重试');
      if (this.serviceUnavailable) return this.fail('登录或协作服务暂时不可用，请稍后重试');
      this.fail(stage === 'H1' ? '应用入口加载超时' : '应用启动超时', 'timeout');
    });
  }

  private enter(stage: keyof typeof limits) {
    this.stopTimer();
    this.stage = stage;
    this.remaining = stage === 'H3' ? this.observationLeft : limits[stage];
    this.resume();
  }

  /** H0 通过后才会拿到挂载。只订阅该视图的事件，取消时同步解绑。 */
  watch(boot: CapsulePendingBoot, wc: CapsuleView, localOrigin: string, observer: Observer) {
    this.cancel();
    this.boot = boot;
    this.observer = observer;
    const local = (url: string) => URL.parse(url)?.origin === localOrigin;
    // 整页导航可以在提交前被取消，此时原页面不会再发 load 或 ready。
    let previousPageReady = false;
    const committed = () => { previousPageReady = false; };
    const stopped = () => {
      if (!previousPageReady || this.boot !== boot || this.stage !== 'H1' || !local(wc.getURL())) return;
      previousPageReady = false;
      this.loaded = this.readyReported = true;
      if (this.promoted) {
        this.stopTimer();
        this.stage = 'healthy';
      } else {
        this.enter('H3');
      }
      observer.ready();
    };
    const navigating = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
      if (this.boot !== boot || !details.isMainFrame || details.isSameDocument || this.stage === 'failed') return;
      previousPageReady ||= this.stage === 'H3' || this.stage === 'healthy';
      this.readyReported = false;
      this.loaded = false;
      // 观察期进入授权页面后，新的本地文档仍需完成加载和首绘，再继续剩余观察时间。
      if (this.stage === 'H3') {
        this.observationLeft = this.cancelTimer ? Math.max(0, this.deadline - this.clock.now()) : this.remaining;
      }
      // 已晋升挂载每次非同文档主框架导航（包括前一次仍在 H1/H2 时被新导航取代）均重置 H1 预算。
      if (this.promoted || this.stage === 'H3' || this.stage === 'healthy') {
        this.enter('H1');
      }
    };
    const loaded = () => {
      committed();
      if (this.boot !== boot || !local(wc.getURL()) || this.stage === 'failed') return;
      this.loaded = true;
      if (this.stage === 'H1') {
        if (!this.promoted) this.advance('H1');
        this.enter('H2');
      }
      if (this.readyReported) this.reportReady(boot);
    };
    const failed = (_event: unknown, code: number, description: string, url: string, main: boolean) => {
      if (this.boot !== boot || !main || code === -3 || description.includes('ERR_ABORTED')) return;
      if (!local(url) || this.pauses.has('authorization')) return this.fail('登录服务暂时不可用，请重试');
      if (serviceFailure.test(description) || code <= -100 || !this.online()) {
        return this.fail('网络或应用服务暂时不可用，请重试');
      }
      this.fail('应用本地入口加载失败', 'render');
    };
    const gone = (_event: unknown, details: { reason: string }) => {
      if (this.boot !== boot || details.reason === 'clean-exit') return;
      // 先前握手被编辑器否决后若进程又退出，旧视图已无法交互，不再等待确认。
      if (this.stage === 'failed') return observer.failed('应用渲染进程已退出，请重试', false, true);
      if (details.reason === 'oom') return this.fail('内存不足，请释放内存后重试', undefined, true);
      const fault = details.reason === 'crashed' && !this.pauses.has('authorization');
      this.fail('应用渲染进程退出', fault ? 'crash' : undefined, true);
    };
    wc.on('did-start-navigation', navigating);
    wc.on('did-navigate', committed);
    wc.on('did-stop-loading', stopped);
    wc.on('did-finish-load', loaded);
    wc.on('did-fail-load', failed);
    wc.on('render-process-gone', gone);
    this.detach = () => {
      wc.off('did-start-navigation', navigating);
      wc.off('did-navigate', committed);
      wc.off('did-stop-loading', stopped);
      wc.off('did-finish-load', loaded);
      wc.off('did-fail-load', failed);
      wc.off('render-process-gone', gone);
    };
    this.enter('H1');
  }

  private advance(stage: 'H1' | 'H2') {
    const boot = this.boot!;
    void this.manager.advance(boot, stage).catch(() => {
      if (this.boot === boot) this.fail('应用启动记录保存失败，请重试');
    });
  }

  reportReady({ attemptId }: { attemptId: string }) {
    if (this.boot?.attemptId !== attemptId || this.stage === 'failed' || this.pauses.has('authorization')) return;
    // 首绘有时早于窗口 load，不能据此跳过 H1。
    this.readyReported = true;
    if (!this.loaded || this.stage === 'H1') return;
    if (this.stage === 'H2') {
      if (this.promoted) {
        this.stopTimer();
        this.stage = 'healthy';
      } else {
        this.advance('H2');
        this.enter('H3');
      }
    }
    this.observer?.ready();
  }

  reportBootFailed({ attemptId, reason = '' }: { attemptId: string; reason?: string }) {
    if (this.boot?.attemptId !== attemptId || this.pauses.has('authorization')) return;
    if (serviceFailure.test(reason) || !this.online()) return this.fail('应用服务暂时不可用，请稍后重试');
    this.fail('应用启动失败', 'render');
  }

  /** 上游异常仅影响超时归因，不打断可正常显示的离线壳，也不掩盖本地字节损坏。 */
  serviceFailed(mountId: string) {
    if (this.boot?.mountId === mountId) this.serviceUnavailable = true;
  }

  invalidAsset(mountId: string) {
    if (this.boot?.mountId === mountId) this.fail('应用资源校验失败', 'integrity');
  }

  private fail(message: string, fault?: Fault, gone = false) {
    const { boot, observer } = this;
    if (!boot || !observer || this.stage === 'failed') return;
    this.stopTimer();
    const attributable = fault && (!this.promoted || fault === 'integrity');
    this.stage = 'failed';
    if (!attributable) return observer.failed(message, false, gone);
    this.failures.push(boot.artifactId);
    void this.manager.recordFailure(boot, fault).then(() => {
      if (this.boot === boot) observer.failed(message, this.failures.length <= 2, gone);
    }, () => {
      if (this.boot === boot) observer.failed('无法保存故障记录，请重试', false, gone);
    });
  }

  cancel() {
    this.stopTimer();
    this.detach?.();
    this.detach = undefined;
    this.observer = undefined;
    this.boot = undefined;
    this.promoted = false;
    this.readyReported = false;
    this.loaded = false;
    this.serviceUnavailable = false;
    this.observationLeft = limits.H3;
    this.pauses.delete('authorization');
    this.pauses.delete('login');
  }

  dispose() {
    this.cancel();
    this.pauses.clear();
    this.newOpening();
  }
}
