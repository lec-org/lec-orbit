import type {
  CapsuleArtifact, CapsuleCandidate, CapsuleCompatibility, CapsuleHost, CapsuleSelectionInput,
  CapsuleSelectionResult, CapsuleTrustState, VerifiedCapsulePolicy,
} from './capsuleTypes';

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function parseSemVer(value: string) {
  const match = value.length <= 256 && semver.exec(value);
  if (!match || match[4]?.split('.').some((part) => /^0\d+$/.test(part))) {
    throw new Error('无效的语义化版本号');
  }
  return { core: match.slice(1, 4), pre: match[4]?.split('.') };
}

/** 按 SemVer 排序，忽略构建标记，数字标识不经过浮点数转换。 */
export function compareSemVer(left: string, right: string): number {
  const a = parseSemVer(left);
  const b = parseSemVer(right);
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return BigInt(a.core[i]) < BigInt(b.core[i]) ? -1 : 1;
  }
  if (!a.pre || !b.pre) return Number(!!b.pre) - Number(!!a.pre);
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === y) continue;
    const numeric = /^\d+$/.test(x);
    if (numeric !== /^\d+$/.test(y)) return numeric ? -1 : 1;
    if (numeric) return BigInt(x) < BigInt(y) ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return Math.sign(a.pre.length - b.pre.length);
}

export function checkCompatibility(target: CapsuleArtifact, host: CapsuleHost): CapsuleCompatibility {
  try {
    if (compareSemVer(host.orbitVersion, target.minOrbitVersion) < 0) return 'too-old';
    if (target.maxOrbitVersion && compareSemVer(host.orbitVersion, target.maxOrbitVersion) > 0) return 'too-new';
  } catch {
    return 'invalid-version';
  }
  if (!host.bridgeProtocols.includes(target.bridgeProtocol)) return 'bridge';
  if (!host.apiContracts.includes(target.apiContract)) return 'api';
  return 'compatible';
}

type Decision = 'accept' | 'idempotent' | 'replay' | 'conflict' | 'downgrade' | 'scope';

function comparePolicies(current: VerifiedCapsulePolicy, incoming: VerifiedCapsulePolicy): Decision {
  const previous = current.policy;
  const next = incoming.policy;
  if (next.environment !== previous.environment || next.channel !== previous.channel) return 'scope';
  if (next.policySeq < previous.policySeq) return 'replay';
  if (next.policySeq === previous.policySeq) {
    return incoming.payloadSha256 === current.payloadSha256 ? 'idempotent' : 'conflict';
  }
  if (next.target.revision < previous.target.revision && next.action !== 'rollback') return 'downgrade';
  return 'accept';
}

function transitionDecision(
  older: VerifiedCapsulePolicy,
  latest: VerifiedCapsulePolicy,
  rollbackProof?: VerifiedCapsulePolicy,
): Decision {
  const direct = comparePolicies(older, latest);
  if (direct !== 'downgrade' || !rollbackProof || rollbackProof.policy.action !== 'rollback') return direct;
  // 合法回滚后再次以 publish 调整参数时，须存在位于两者之间的已验签 rollback 策略作为降版授权链。
  if (comparePolicies(older, rollbackProof) === 'accept') {
    const afterRollback = comparePolicies(rollbackProof, latest);
    if (afterRollback === 'accept' || afterRollback === 'idempotent') return 'accept';
  }
  return 'downgrade';
}

/** 种子与持久化信封都须已验签，两者矛盾时不能自行舍弃更高的可信下限。 */
export function trustedFloor({ seed, persisted, rollbackProof }: CapsuleTrustState) {
  if (!seed || !persisted) return seed ?? persisted;
  const [older, latest] = seed.policy.policySeq > persisted.policy.policySeq ? [persisted, seed] : [seed, persisted];
  const decision = transitionDecision(older, latest, rollbackProof);
  if (decision === 'accept' || decision === 'idempotent') return latest;
  return null;
}

export function evaluateIncomingPolicy(incoming: VerifiedCapsulePolicy, state: CapsuleTrustState): Decision {
  const current = trustedFloor(state);
  if (current === null) {
    // 种子与持久化策略冲突时，仅放行严格高于两者序号且对两者都合法的已签名修复策略。
    const decisions = [comparePolicies(state.seed!, incoming), comparePolicies(state.persisted!, incoming)];
    if (decisions.every((item) => item === 'accept')) return 'accept';
    for (const kind of ['scope', 'replay', 'downgrade', 'conflict'] as const) {
      if (decisions.includes(kind)) return kind;
    }
    return 'conflict';
  }
  if (!current) return 'accept';
  return comparePolicies(current, incoming);
}

function isolation(artifact: CapsuleArtifact, input: CapsuleSelectionInput): 'blocked' | 'retest' | 'clear' {
  const failures = input.failedVersions?.filter((item) => item.artifactId === artifact.artifactId) ?? [];
  const sameHost = (item: typeof failures[number]) =>
    item.orbitVersion === input.host.orbitVersion && item.bridgeProtocol === artifact.bridgeProtocol;
  const isolated = failures.filter((item) => item.quarantined || item.reason === 'integrity');
  if (!isolated.length) return 'clear';
  if (isolated.some((item) => item.reason !== 'compatibility' || sameHost(item))) return 'blocked';
  if (failures.some((item) => sameHost(item) && item.retestAttempted)) return 'blocked';
  return 'retest';
}

function matchesArtifact(actual: CapsuleArtifact, expected: CapsuleArtifact): boolean {
  return actual.artifactId === expected.artifactId && actual.revision === expected.revision &&
    actual.filesSha256 === expected.filesSha256 && actual.fileCount === expected.fileCount &&
    actual.uncompressedBytes === expected.uncompressedBytes && actual.zipBytes === expected.zipBytes &&
    actual.minOrbitVersion === expected.minOrbitVersion && actual.maxOrbitVersion === expected.maxOrbitVersion &&
    actual.bridgeProtocol === expected.bridgeProtocol && actual.apiContract === expected.apiContract &&
    actual.gitSha === expected.gitSha;
}

/** 只消费已验证的状态快照。不自动进入远端模式，恢复页仍需用户明确选择。 */
export function selectBootCandidate(input: CapsuleSelectionInput): CapsuleSelectionResult {
  const policy = trustedFloor(input)?.policy;
  if (!policy) return { kind: 'recovery', reason: 'untrusted', shouldDownload: false };
  const { target } = policy;
  const attempts = input.failedAttempts ?? [];
  const allowed = (artifact: CapsuleArtifact) =>
    !policy.revokedArtifactIds.includes(artifact.artifactId) &&
    artifact.revision >= (policy.minAllowedRevision ?? 1) &&
    !attempts.includes(artifact.artifactId) && isolation(artifact, input) !== 'blocked' &&
    checkCompatibility(artifact, input.host) === 'compatible';

  const candidates = input.candidates.filter((item) => {
    if (item.environment !== policy.environment || item.channel !== policy.channel || !item.integrityVerified) return false;
    if (item.source === 'seed' && (!input.seed || !matchesArtifact(item.artifact, input.seed.policy.target))) return false;
    if (item.artifact.artifactId === target.artifactId && !matchesArtifact(item.artifact, target)) return false;
    return allowed(item.artifact);
  });
  const byId = (id?: string | null) => candidates.find((item) => item.artifact.artifactId === id);
  const localTarget = byId(target.artifactId);
  const admission = {
    policy,
    targetCompatibility: checkCompatibility(target, input.host),
    shouldDownload: !localTarget && allowed(target) && !input.candidates.some((item) =>
      item.environment === policy.environment && item.channel === policy.channel &&
      item.artifact.artifactId === target.artifactId && !item.integrityVerified),
  };
  const local = (
    candidate: CapsuleCandidate, reason: Extract<CapsuleSelectionResult, { kind: 'local' }>['reason'],
  ): CapsuleSelectionResult => ({
    ...admission, kind: 'local', candidate, reason, retest: isolation(candidate.artifact, input) === 'retest',
  });

  // 初次启动和两次自动恢复都失败后，等待用户操作。
  if (attempts.length > 2) return { ...admission, kind: 'recovery', reason: 'attempt-limit', shouldDownload: false };
  if (policy.mode === 'force') {
    if (localTarget) return local(localTarget, 'target');
    return { ...admission, kind: 'recovery', reason: 'force' };
  }

  const last = byId(input.lastKnownGoodId);
  const previous = byId(input.previousGoodId);
  const seed = candidates.find((item) => item.source === 'seed');
  // 未完成启动优先恢复健康指针，单次异常退出不构成永久隔离。
  if (!input.pendingBoot && !attempts.length) {
    if (localTarget) return local(localTarget, 'target');
    // 更高的后台策略尚未就绪时，升级携带的新种子仍优先于旧缓存。
    const healthy = last ?? previous;
    if (seed && healthy && seed.artifact.revision > healthy.artifact.revision) return local(seed, 'seed');
  }
  if (last) return local(last, 'last-known-good');
  if (previous) return local(previous, 'previous-good');
  if (seed) return local(seed, 'seed');
  if (input.pendingBoot && !attempts.length && localTarget) return local(localTarget, 'target');
  return { ...admission, kind: 'recovery', reason: 'unavailable' };
}
