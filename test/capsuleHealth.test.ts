import { expect, mock, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CapsuleHealth } from '../electron/capsules/capsuleHealth';
import type { CapsuleManager } from '../electron/capsules/capsuleManager';
import type { CapsulePendingBoot } from '../electron/capsules/capsuleTypes';
import { prepareLecDocSeed } from '../scripts/prepare-lec-doc-seed';
import { b, capsuleClock as clock, first, rollback, second, setup, trust } from './helpers/capsule';

const origin = 'http://127.0.0.1:1234';
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
function watch(health: CapsuleHealth, boot: CapsulePendingBoot) {
  const wc = Object.assign(new EventEmitter(), { getURL: () => origin + '/' });
  const ready = mock(() => {});
  const failed = mock((_message: string, _restore: boolean, _gone: boolean) => {});
  health.watch(boot, wc as never, origin, { ready, failed });
  return { wc, ready, failed };
}

function unit(online = true) {
  const time = clock();
  const manager = {
    advance: mock(async () => {}), confirmHealthy: mock(async () => {}), recordFailure: mock(async () => {}),
  };
  const health = new CapsuleHealth(manager, time, () => online);
  const boot = { mountId: '甲', attemptId: '一', artifactId: first, startedAt: 0, stage: 'H0' } as const;
  return { health, manager, time, boot, ...watch(health, boot) };
}

async function open(manager: CapsuleManager, excluded: string[] = []) {
  const result = await manager.prepareMount(excluded);
  if (result.kind !== 'local') throw new Error('没有可用的本地挂载');
  return result.mount.boot;
}

test('H0 到 H3 分离，提前就绪不能跳过入口加载，观察结束才在事务中晋升', async () => {
  const time = clock();
  const { manager, store } = await setup(undefined, time);
  await manager.checkForUpdate();
  const boot = await open(manager);
  const health = new CapsuleHealth(manager, time);
  const { ready, wc } = watch(health, boot);
  expect(store.state().pendingBoot?.stage).toBe('H0');
  time.tick(9999);
  health.reportReady(boot);
  expect(ready).not.toHaveBeenCalled();
  wc.emit('did-finish-load');
  await store.serial(() => {});
  expect(ready).toHaveBeenCalledTimes(1);
  expect(store.state().pendingBoot?.stage).toBe('H2');
  time.tick(14999);
  expect(store.state().lastKnownGoodId).toBeNull();
  time.tick(1);
  await store.serial(() => {});
  expect(store.state()).toMatchObject({ pendingBoot: null, activeArtifactId: first, lastKnownGoodId: first });
  health.dispose();
});

test('H1 十秒和 H2 二十秒各自超时，旧代次和子框架失败不影响当前尝试', async () => {
  for (const loaded of [false, true]) {
    const { time, manager, boot, wc, health, failed } = unit();
    wc.emit('did-fail-load', {}, -2, '加载失败', origin, false);
    wc.emit('did-fail-load', {}, -3, 'ERR_ABORTED', origin, true);
    health.reportReady({ attemptId: '过期' });
    time.tick(9999);
    if (loaded) {
      wc.emit('did-finish-load');
      time.tick(19999);
    }
    expect(failed).not.toHaveBeenCalled();
    time.tick(1);
    await flush();
    expect(manager.recordFailure).toHaveBeenCalledWith(boot, 'timeout');
    expect(failed).toHaveBeenCalledTimes(1);
    health.dispose();
  }
});

test('13 睡眠、切到后台和授权暂停可叠加，恢复仅消耗当前阶段剩余时间', () => {
  const { time, manager, health, wc, boot } = unit();
  time.tick(9000);
  health.setPaused('sleep', true);
  health.setPaused('background', true);
  time.tick(20000);
  health.setPaused('sleep', false);
  time.tick(30000);
  health.setPaused('background', false);
  time.tick(999);
  wc.emit('did-finish-load');
  time.tick(19000);
  health.setPaused('authorization', true);
  time.tick(200000);
  health.setPaused('authorization', false);
  time.tick(999);
  health.reportReady(boot);
  time.tick(14000);
  health.setPaused('authorization', true);
  time.tick(300000);
  health.setPaused('authorization', false);
  time.tick(999);
  expect(manager.confirmHealthy).not.toHaveBeenCalled();
  time.tick(1);
  expect(manager.confirmHealthy).toHaveBeenCalledWith(boot);
  expect(manager.recordFailure).not.toHaveBeenCalled();
});

test('服务故障、断网、授权跳转、内存不足、主动关闭不计入坏包', () => {
  for (const reason of ['HTTP 401', '403', 'API 500', 'Yjs 连接失败', '断网', 'SSO 重定向', '网络中断']) {
    const { health, manager, boot, time } = unit();
    health.reportBootFailed({ ...boot, reason });
    time.tick(60000);
    expect(manager.recordFailure).not.toHaveBeenCalled();
  }
  const offline = unit(false);
  offline.time.tick(10000);
  expect(offline.manager.recordFailure).not.toHaveBeenCalled();
  const oom = unit();
  oom.wc.emit('render-process-gone', {}, { reason: 'oom' });
  expect(oom.failed).toHaveBeenCalledWith(expect.stringContaining('内存'), false, true);
  expect(oom.manager.recordFailure).not.toHaveBeenCalled();
  const closed = unit();
  closed.health.cancel();
  closed.wc.emit('render-process-gone', {}, { reason: 'crashed' });
  closed.time.tick(30000);
  expect(closed.manager.recordFailure).not.toHaveBeenCalled();
  expect(closed.failed).not.toHaveBeenCalled();
});

test('12、20 观察期崩溃回到健康种子，十分钟内第二次根边界失败后隔离，轮询和重启不会重复下载', async () => {
  const time = clock();
  const { manager, source, store, resources, publish, restart } = await setup(undefined, time);
  await prepareLecDocSeed(await publish(), resources, trust);
  const good = await open(manager);
  await manager.confirmHealthy(good);
  await manager.releaseMount(good.mountId);
  source.policy = b;
  const health = new CapsuleHealth(manager, time);
  for (const reason of ['崩溃', '根边界']) {
    await manager.checkForUpdate();
    const boot = await open(manager);
    expect(boot.artifactId).toBe(second);
    const { wc } = watch(health, boot);
    wc.emit('did-finish-load');
    if (reason === '崩溃') {
      health.reportReady(boot);
      time.tick(5000);
      wc.emit('render-process-gone', {}, { reason: 'crashed' });
    } else health.reportBootFailed({ ...boot, reason: '根边界渲染异常' });
    await store.serial(() => {});
    time.tick(15000);
    expect(store.state().lastKnownGoodId).toBe(first);
    await manager.releaseMount(boot.mountId);
    const recovered = await open(manager, health.failedAttempts);
    expect(recovered.artifactId).toBe(first);
    await manager.releaseMount(recovered.mountId);
    await store.collect();
    health.newOpening();
  }
  expect(store.records().find((item) => item.artifactId === second)?.failedVersions[0])
    .toMatchObject({ count: 2, quarantined: true, reason: 'render', orbitVersion: '1.1.0', bridgeProtocol: 1, policySeq: 2 });
  const downloads = source.downloads;
  const next = restart();
  for (let i = 0; i < 3; i++) await next.checkForUpdate();
  expect(source.downloads).toBe(downloads);
  expect((await open(next)).artifactId).toBe(first);
});

test('超过十分钟重新累计，确定性懒加载损坏无须等第二次失败', async () => {
  const time = clock();
  const { manager, store, resources, publish } = await setup(undefined, time);
  await prepareLecDocSeed(await publish(), resources, trust);
  const health = new CapsuleHealth(manager, time);
  // 故障记录和后台回收共用提交队列；只等一次 setImmediate 仍可能读到上一次的记录。
  const latestFailure = () => store.serial(() => store.records()[0].failedVersions[0]);
  for (let i = 0; i < 2; i++) {
    const boot = await open(manager);
    watch(health, boot);
    time.tick(10000);
    expect(await latestFailure()).toMatchObject({ count: 1, reason: 'timeout', quarantined: false });
    await manager.releaseMount(boot.mountId);
    time.tick(600001);
  }
  const boot = await open(manager);
  watch(health, boot);
  health.invalidAsset(boot.mountId);
  expect(await latestFailure()).toMatchObject({ count: 1, reason: 'integrity', quarantined: true });
});

test('每次打开至多两次自动恢复，迟到就绪不会使失败尝试晋升', async () => {
  const { health, boot, manager, time } = unit();
  for (let i = 0; i < 3; i++) {
    const next = { ...boot, attemptId: String(i), artifactId: String(i) };
    const { failed } = watch(health, next);
    health.reportBootFailed(next);
    health.reportReady(next);
    time.tick(100000);
    await flush();
    expect(failed).toHaveBeenCalledWith(expect.any(String), i < 2, false);
  }
  expect(health.failedAttempts).toEqual(['0', '1', '2']);
  expect(manager.confirmHealthy).not.toHaveBeenCalled();
  health.newOpening();
  expect(health.failedAttempts).toEqual([]);
});

test('未完成启动重启优先恢复允许的健康版本，单次中断不隔离，强制回滚不能绕过撤销', async () => {
  const { manager, source, store, restart } = await setup();
  await manager.checkForUpdate();
  const firstBoot = await open(manager);
  await manager.confirmHealthy(firstBoot);
  await manager.releaseMount(firstBoot.mountId);
  source.policy = b;
  await manager.checkForUpdate();
  const pending = await open(manager);
  expect(pending.artifactId).toBe(second);
  const next = restart(true);
  const resumed = await open(next);
  expect(resumed.artifactId).toBe(first);
  expect(store.records().every((record) => !record.failedVersions.length)).toBe(true);
  await next.releaseMount(resumed.mountId);
  const recent = await open(next);
  await next.confirmHealthy(recent);
  await next.releaseMount(recent.mountId);
  source.policy = rollback;
  await next.checkForUpdate();
  expect(await next.prepareMount([first])).toMatchObject({ kind: 'recovery', reason: 'force', shouldDownload: false });
});

test('H0 已安装入口被篡改立即隔离，重复检查不重装', async () => {
  const { manager, store, source } = await setup();
  await manager.checkForUpdate();
  await fs.writeFile(path.join(store.paths.artifact(first), 'dist/index.html'), '损坏');
  expect(await manager.prepareMount()).toMatchObject({ kind: 'recovery', shouldDownload: false });
  expect(store.records()[0].failedVersions[0]).toMatchObject({ quarantined: true, reason: 'integrity' });
  await manager.checkForUpdate();
  expect(source.downloads).toBe(1);
});

test('上游或协作失败期间 H2 超时不归因，主动退出同步清除未完成记录', async () => {
  const { time, manager, wc, health, boot, failed } = unit();
  wc.emit('did-finish-load');
  health.serviceFailed(boot.mountId);
  time.tick(20000);
  expect(failed).toHaveBeenCalledWith(expect.stringContaining('协作'), false, false);
  expect(manager.recordFailure).not.toHaveBeenCalled();
  const live = await setup();
  await live.manager.checkForUpdate();
  await open(live.manager);
  live.manager.dispose();
  expect(live.store.state()).toMatchObject({ pendingBoot: null, activeArtifactId: null });
});

test('H3 授权返回不得沿用上个页面的就绪消息，新首绘后继续剩余观察时间', () => {
  const { time, manager, wc, health, boot, ready } = unit();
  wc.emit('did-finish-load');
  health.reportReady(boot);
  time.tick(10000);
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  health.setPaused('authorization', true);
  time.tick(120000);
  health.setPaused('authorization', false);
  wc.emit('did-finish-load');
  time.tick(6000);
  expect(ready).toHaveBeenCalledTimes(1);
  expect(manager.confirmHealthy).not.toHaveBeenCalled();
  health.reportReady(boot);
  time.tick(4999);
  expect(manager.confirmHealthy).not.toHaveBeenCalled();
  time.tick(1);
  expect(manager.confirmHealthy).toHaveBeenCalledTimes(1);
});

test('取消未提交的导航恢复上一页和剩余观察时间，提交新页后禁止复用旧首绘', () => {
  const { time, manager, wc, health, boot, ready, failed } = unit();
  const navigate = () => wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  wc.emit('did-stop-loading');
  expect(ready).not.toHaveBeenCalled();
  wc.emit('did-finish-load');
  health.reportReady(boot);
  time.tick(10_000);
  navigate();
  navigate();
  wc.emit('did-stop-loading');
  expect(ready).toHaveBeenCalledTimes(2);
  time.tick(4_999);
  expect(manager.confirmHealthy).not.toHaveBeenCalled();
  time.tick(1);
  expect(manager.confirmHealthy).toHaveBeenCalledTimes(1);
  navigate();
  wc.emit('did-stop-loading');
  time.tick(30_000);
  expect(ready).toHaveBeenCalledTimes(3);
  expect(failed).not.toHaveBeenCalled();
  expect(manager.confirmHealthy).toHaveBeenCalledTimes(1);
  navigate();
  wc.emit('did-navigate');
  wc.emit('did-stop-loading');
  wc.emit('did-finish-load');
  expect(ready).toHaveBeenCalledTimes(3);
  health.reportReady(boot);
  expect(ready).toHaveBeenCalledTimes(4);
  health.dispose();
});

test('健康挂载整页导航重新检查入口与首绘，成功不重复晋升，入口超时不隔离健康包', () => {
  const { health, time, wc, boot, manager, ready, failed } = unit();
  wc.emit('did-finish-load');
  health.reportReady(boot);
  time.tick(15_000);
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  time.tick(30_000);
  expect(failed).not.toHaveBeenCalled();
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  wc.emit('did-finish-load');
  expect(ready).toHaveBeenCalledTimes(1);
  health.reportReady(boot);
  time.tick(30_000);
  expect(ready).toHaveBeenCalledTimes(2);
  expect(manager.advance).toHaveBeenCalledTimes(2);
  expect(manager.confirmHealthy).toHaveBeenCalledTimes(1);
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  time.tick(10_000);
  expect(failed).toHaveBeenCalledWith(expect.stringContaining('入口加载超时'), false, false);
  expect(manager.recordFailure).not.toHaveBeenCalled();
  health.dispose();
});

test('本地登录只暂停 H3，未上报首绘的本地壳仍受 H2 超时约束', async () => {
  const { health, time, wc, boot, manager } = unit();
  health.setPaused('login', true);
  wc.emit('did-finish-load');
  time.tick(20_000);
  await flush();
  expect(manager.recordFailure).toHaveBeenCalledWith(boot, 'timeout');
});

test('外部授权不接受提前就绪，返回本地后须重新上报', () => {
  const { health, time, wc, boot, manager, ready } = unit();
  health.setPaused('authorization', true);
  health.reportReady(boot);
  time.tick(60_000);
  health.setPaused('authorization', false);
  wc.emit('did-finish-load');
  expect(ready).not.toHaveBeenCalled();
  expect(manager.recordFailure).not.toHaveBeenCalled();
  health.reportReady(boot);
  expect(ready).toHaveBeenCalledTimes(1);
  health.dispose();
});

test('健康挂载连续整页导航取代未完成加载时重置完整 H1 预算', () => {
  const { health, time, wc, boot, ready, failed } = unit();
  wc.emit('did-finish-load');
  health.reportReady(boot);
  time.tick(15_000);
  // 首次导航进入 H1 并消耗 9 秒，尚未 did-finish-load
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  time.tick(9_000);
  expect(failed).not.toHaveBeenCalled();
  // 被第二次完整导航取代后应重新获得完整 10 秒 H1 预算
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  time.tick(5_000);
  expect(failed).not.toHaveBeenCalled();
  wc.emit('did-finish-load');
  health.reportReady(boot);
  expect(ready).toHaveBeenCalledTimes(2);
  // 新一次完整导航若 10 秒仍未完成才会触发超时
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  time.tick(9_999);
  expect(failed).not.toHaveBeenCalled();
  time.tick(1);
  expect(failed).toHaveBeenCalledWith(expect.stringContaining('入口加载超时'), false, false);
  health.dispose();
});
