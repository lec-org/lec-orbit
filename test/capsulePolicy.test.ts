import { describe, expect, test } from 'bun:test';
import { createPublicKey } from 'node:crypto';
import vector from '../server/scripts/capsule/policy-vector.json';
import { checkCompatibility, compareSemVer, evaluateIncomingPolicy, selectBootCandidate } from '../electron/capsules/capsulePolicy';
import { verifyCapsulePolicy } from '../electron/capsules/capsuleVerifier';
import type {
  CapsuleArtifact, CapsuleCandidate, CapsuleFailureRecord, CapsulePolicy, CapsuleSelectionInput, VerifiedCapsulePolicy,
} from '../electron/capsules/capsuleTypes';

const keys = new Map([[vector.keyId, createPublicKey(vector.publicKeyPem)]]);
const scope = { environment: 'staging', channel: 'lec-doc' } as const;
const [a, b, rollback] = vector.samples.map(({ envelope }) => verifyCapsulePolicy(envelope, keys, scope));
const A = a.policy.target;
const B = b.policy.target;
const C = { ...B, revision: 3, artifactId: 'c'.repeat(64) };
const host = { orbitVersion: '1.0.0', bridgeProtocols: [1], apiContracts: [1] };
const candidate = (artifact: CapsuleArtifact, source: CapsuleCandidate['source'] = 'installed'): CapsuleCandidate =>
  ({ ...scope, artifact, source, integrityVerified: true });
const base: CapsuleSelectionInput = {
  seed: a, persisted: b, host, candidates: [candidate(A, 'seed'), candidate(B)], lastKnownGoodId: B.artifactId,
};
const select = (patch: Partial<CapsuleSelectionInput>) => selectBootCandidate({ ...base, ...patch });

// 纯策略测试直接构造验签后的快照，签名字节校验另由跨仓向量覆盖。
function snapshot(patch: Partial<CapsulePolicy>): VerifiedCapsulePolicy {
  return { ...b, policy: { ...b.policy, policySeq: 3, target: C, ...patch }, payloadSha256: 'f'.repeat(64) };
}
const failure: CapsuleFailureRecord = {
  artifactId: B.artifactId, orbitVersion: host.orbitVersion, bridgeProtocol: 1, policySeq: 2,
  reason: 'compatibility', count: 2, firstFailedAt: 1, lastFailedAt: 2, quarantined: true,
};

describe('宿主兼容性', () => {
  test('SemVer 标准预发布顺序、构建元数据、大整数和非法版本', () => {
    const order = [
      '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2',
      '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.1.0', '2.0.0',
      '9007199254740992.0.0', '9007199254740993.0.0',
    ];
    for (let i = 1; i < order.length; i++) {
      expect(compareSemVer(order[i - 1], order[i])).toBe(-1);
      expect(compareSemVer(order[i], order[i - 1])).toBe(1);
    }
    expect(compareSemVer('1.0.0-rc.1+001', '1.0.0-rc.1+beta')).toBe(0);
    for (const value of ['v1.0.0', '01.0.0', '1.0', '1.0.0.0', '1.0.0-01', '1.0.0+a..b', '1.0.0-']) {
      expect(() => compareSemVer(value, '1.0.0')).toThrow();
    }
  });

  test('闭区间两端均放行，区分宿主过旧、过新和契约不支持', () => {
    const at = (orbitVersion: string) => checkCompatibility(A, { ...host, orbitVersion });
    expect(at('1.0.0-rc.1')).toBe('too-old');
    expect(at('1.0.0+mac')).toBe('compatible');
    expect(at('2.0.0')).toBe('compatible');
    expect(at('2.0.1')).toBe('too-new');
    expect(at('1.0')).toBe('invalid-version');
    expect(checkCompatibility({ ...A, maxOrbitVersion: undefined }, { ...host, orbitVersion: '9.0.0' })).toBe('compatible');
    expect(checkCompatibility(A, { ...host, bridgeProtocols: [2] })).toBe('bridge');
    expect(checkCompatibility(A, { ...host, apiContracts: [2] })).toBe('api');
  });
});

describe('可信策略优先级与防重放', () => {
  test('跨仓 A → B → A，回滚沿用原修订号，种子下限使用序号', () => {
    expect(evaluateIncomingPolicy(a, {})).toBe('accept');
    expect(evaluateIncomingPolicy(b, { seed: a })).toBe('accept');
    expect(evaluateIncomingPolicy(rollback, { seed: a, persisted: b })).toBe('accept');
    expect(rollback.policy.target).toEqual(A);
    for (const state of [{ seed: rollback, persisted: b }, { seed: b, persisted: rollback }]) {
      expect(evaluateIncomingPolicy(b, state)).toBe('replay');
      expect(evaluateIncomingPolicy(rollback, state)).toBe('idempotent');
      expect(evaluateIncomingPolicy({ ...rollback, payloadSha256: b.payloadSha256 }, state)).toBe('conflict');
    }
    expect(evaluateIncomingPolicy(snapshot({ target: A }), { persisted: b })).toBe('downgrade');
    expect(evaluateIncomingPolicy(snapshot({ environment: 'production' }), { persisted: b })).toBe('scope');
    expect(evaluateIncomingPolicy(snapshot({ issuedAt: '2000-01-01T00:00:00Z' }), { persisted: b })).toBe('accept');
  });

  test('可信来源同序冲突、非法降级或缺少策略时拒绝盲选', () => {
    for (const state of [
      { seed: b, persisted: { ...b, payloadSha256: a.payloadSha256 } },
      { seed: b, persisted: snapshot({ target: A }) }, { seed: undefined, persisted: undefined },
    ]) expect(select(state)).toMatchObject({ kind: 'recovery', reason: 'untrusted', shouldDownload: false });
  });

  test('升级后的新签名种子优先，较新热更也可覆盖老种子，回滚使用原摘要', () => {
    expect(select({
      seed: b, persisted: a, candidates: [candidate(A), candidate(B, 'seed')], lastKnownGoodId: A.artifactId,
    })).toMatchObject({ kind: 'local', reason: 'target', candidate: { source: 'seed', artifact: B } });
    expect(select({})).toMatchObject({ kind: 'local', candidate: { source: 'installed', artifact: B } });
    expect(select({ persisted: rollback })).toMatchObject({ kind: 'local', candidate: { artifact: A } });
    expect(select({ persisted: undefined })).toMatchObject({ kind: 'local', candidate: { artifact: A } });
    expect(select({ seed: rollback, persisted: b })).toMatchObject({ kind: 'local', candidate: { artifact: A } });
  });

  test('修订号 10 回滚到 9，原来不健康但完整可用的本地目标也能复用', () => {
    const nine = { ...A, revision: 9 };
    const ten = { ...B, revision: 10 };
    const seed = snapshot({ policySeq: 10, target: ten });
    const persisted = snapshot({ policySeq: 11, target: nine, action: 'rollback' });
    expect(evaluateIncomingPolicy(persisted, { seed })).toBe('accept');
    expect(select({ seed, persisted, candidates: [candidate(ten, 'seed'), candidate(nine)] }))
      .toMatchObject({ kind: 'local', reason: 'target', candidate: { artifact: nine } });
  });

  test('种子 B 回滚至 A 后再 publish A 调整模式，凭已验签回滚证明放行并维持防降级/防重放', () => {
    const republishA = snapshot({ policySeq: 4, action: 'publish', mode: 'background', target: A });
    const publishC = snapshot({ policySeq: 5, action: 'publish', target: C });
    const badPublishA = snapshot({ policySeq: 5, action: 'publish', target: A });
    const repairRollbackA = snapshot({ policySeq: 5, action: 'rollback', target: A });
    // 无回滚证明时，种子 B(rev 2) 与缓存 publish A(rev 1) 冲突，拒绝盲选。
    expect(select({ seed: b, persisted: republishA, candidates: [candidate(B, 'seed'), candidate(A)] }))
      .toMatchObject({ kind: 'recovery', reason: 'untrusted', shouldDownload: false });
    // 冲突态仍允许严格高于两者序号且对两者都合法的修复策略，同时拦截重放与非法降级。
    expect(evaluateIncomingPolicy(republishA, { seed: b, persisted: republishA })).toBe('downgrade');
    expect(evaluateIncomingPolicy(b, { seed: b, persisted: republishA })).toBe('replay');
    expect(evaluateIncomingPolicy(badPublishA, { seed: b, persisted: republishA })).toBe('downgrade');
    expect(evaluateIncomingPolicy(publishC, { seed: b, persisted: republishA })).toBe('accept');
    expect(evaluateIncomingPolicy(repairRollbackA, { seed: b, persisted: republishA })).toBe('accept');
    // 携带合法回滚证明 rollback(seq=3, rev=1) 后，republishA(seq=4, rev=1) 通过校验并可继续接收 C(seq=5)。
    expect(select({
      seed: b, persisted: republishA, rollbackProof: rollback,
      candidates: [candidate(B, 'seed'), candidate(A)],
    })).toMatchObject({ kind: 'local', reason: 'target', candidate: { artifact: A } });
    expect(evaluateIncomingPolicy(publishC, { seed: b, persisted: republishA, rollbackProof: rollback })).toBe('accept');
    expect(evaluateIncomingPolicy(rollback, { seed: b, persisted: republishA, rollbackProof: rollback })).toBe('replay');
    // 伪造/过期/同阶/跨作用域证明不能授权降级。
    const olderRollback = snapshot({ policySeq: 1, action: 'rollback', target: A });
    const nonRollback = snapshot({ policySeq: 3, action: 'publish', target: A });
    const shallowRollback = snapshot({ policySeq: 3, action: 'rollback', target: B });
    const crossScopeRollback = snapshot({ policySeq: 3, action: 'rollback', target: A, environment: 'production' });
    for (const badProof of [olderRollback, nonRollback, shallowRollback, crossScopeRollback]) {
      expect(select({
        seed: b, persisted: republishA, rollbackProof: badProof,
        candidates: [candidate(B, 'seed'), candidate(A)],
      })).toMatchObject({ kind: 'recovery', reason: 'untrusted', shouldDownload: false });
    }
  });
});

describe('启动准入、健康回退与隔离', () => {
  test('后台目标未就绪时选健康包，未完成启动优先健康指针，忽略无关暂存包', () => {
    expect(select({ persisted: snapshot({}) })).toMatchObject({
      kind: 'local', reason: 'last-known-good', shouldDownload: true, candidate: { artifact: B },
    });
    expect(select({
      lastKnownGoodId: A.artifactId,
      pendingBoot: { attemptId: '1', mountId: '1', artifactId: B.artifactId, startedAt: 0, stage: 'H2' },
    })).toMatchObject({ kind: 'local', candidate: { artifact: A } });
    expect(select({ persisted: snapshot({}), lastKnownGoodId: null })).toMatchObject({ kind: 'local', reason: 'seed' });
    expect(select({
      seed: b, persisted: snapshot({}), candidates: [candidate(B, 'seed'), candidate(A)], lastKnownGoodId: A.artifactId,
    })).toMatchObject({ kind: 'local', reason: 'seed', shouldDownload: true });
  });

  test('目标不兼容停止下载，撤销和最低版本仍约束所有候选', () => {
    for (const [patch, reason] of [
      [{ minOrbitVersion: '1.0.1' }, 'too-old'], [{ minOrbitVersion: '0.1.0', maxOrbitVersion: '0.9.0' }, 'too-new'],
      [{ apiContract: 2 }, 'api'], [{ bridgeProtocol: 2 }, 'bridge'],
    ] as const) {
      const target = { ...C, ...patch };
      expect(select({ persisted: snapshot({ target }) })).toMatchObject({
        kind: 'local', candidate: { artifact: B }, targetCompatibility: reason, shouldDownload: false,
      });
      expect(select({ persisted: snapshot({ target, revokedArtifactIds: [B.artifactId], minAllowedRevision: 2 }) }))
        .toMatchObject({ kind: 'recovery', targetCompatibility: reason, shouldDownload: false });
    }
  });

  test('强制目标缺失、隔离、损坏或不兼容时均不回退，远端需用户主动选择', () => {
    const force = snapshot({ mode: 'force' });
    expect(select({ persisted: force })).toMatchObject({ kind: 'recovery', reason: 'force', shouldDownload: true });
    expect(select({ persisted: snapshot({ mode: 'force', minAllowedRevision: 3, revokedArtifactIds: [A.artifactId] }) }))
      .toMatchObject({ kind: 'recovery', reason: 'force' });
    expect(select({ persisted: snapshot({ mode: 'force', target: { ...C, minOrbitVersion: '1.1.0' } }) }))
      .toMatchObject({ kind: 'recovery', shouldDownload: false, targetCompatibility: 'too-old' });
    for (const patch of [
      { failedVersions: [{ ...failure, artifactId: A.artifactId }] },
      { candidates: [{ ...candidate(A, 'seed'), integrityVerified: false }, candidate(B)] },
      { failedAttempts: [A.artifactId] },
    ]) expect(select({ persisted: rollback, ...patch })).toMatchObject({ kind: 'recovery', shouldDownload: false });
  });

  test('失败摘要排除后依次选最近健康、上一健康和种子，单次最多恢复两次', () => {
    const input = {
      persisted: snapshot({}), failedAttempts: [C.artifactId], previousGoodId: A.artifactId,
      candidates: [...base.candidates, candidate(C)],
    };
    expect(select(input)).toMatchObject({ reason: 'last-known-good', shouldDownload: false });
    expect(select({ ...input, failedAttempts: [C.artifactId, B.artifactId] })).toMatchObject({ reason: 'previous-good' });
    expect(select({ ...input, failedVersions: [failure], previousGoodId: null })).toMatchObject({ reason: 'seed' });
    expect(select({ ...input, failedAttempts: [C.artifactId, B.artifactId, A.artifactId] }))
      .toMatchObject({ kind: 'recovery', reason: 'attempt-limit' });
  });

  test('同摘要同宿主不因策略升序解除隔离，仅兼容故障在宿主或协议变化时可复测一次', () => {
    const persisted = snapshot({ target: B });
    expect(select({ persisted, failedVersions: [failure] })).toMatchObject({
      kind: 'local', reason: 'seed', shouldDownload: false,
    });
    const upgraded = { ...host, orbitVersion: '1.0.1' };
    expect(select({ host: upgraded, failedVersions: [failure] })).toMatchObject({ reason: 'target', retest: true });
    expect(select({ failedVersions: [{ ...failure, bridgeProtocol: 2 }] })).toMatchObject({ reason: 'target', retest: true });
    expect(select({ host: upgraded, failedVersions: [
      failure, { ...failure, orbitVersion: upgraded.orbitVersion, quarantined: false, retestAttempted: true },
    ] })).toMatchObject({ reason: 'seed' });
    expect(select({ host: upgraded, failedVersions: [{ ...failure, reason: 'crash' }] })).toMatchObject({ reason: 'seed' });
    expect(select({ failedVersions: [{ ...failure, quarantined: false, count: 1 }] })).toMatchObject({ reason: 'target' });
    expect(select({ failedVersions: [{ ...failure, quarantined: false, count: 1, reason: 'integrity' }] }))
      .toMatchObject({ reason: 'seed', shouldDownload: false });
    expect(select({ persisted: snapshot({}), candidates: [candidate(C)], failedVersions: [failure] }))
      .toMatchObject({ reason: 'target', retest: false });
  });

  test('候选必须同环境、元数据与目标一致、完整且兼容', () => {
    for (const invalid of [
      { ...candidate(B), integrityVerified: false }, { ...candidate(B), environment: 'production' as const },
      candidate({ ...B, revision: 1 }), candidate({ ...B, filesSha256: A.filesSha256 }), candidate(B, 'seed'),
    ]) expect(select({ candidates: [invalid, candidate(A, 'seed')] })).toMatchObject({ reason: 'seed' });
    expect(select({ persisted: snapshot({}), candidates: [candidate({ ...B, apiContract: 2 })] }))
      .toMatchObject({ kind: 'recovery' });
  });
});
