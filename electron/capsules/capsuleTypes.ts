import type { KeyObject } from 'node:crypto';

export interface CapsuleScope {
  environment: 'production' | 'staging';
  channel: string;
}

/** 仅宿主可以声明资源位置和兼容范围。 */
export interface CapsuleChannelConfig {
  readonly channel: string;
  readonly distDirName: string;
  readonly seedFileName: string;
  readonly entryMarker?: string;
  readonly bridgeProtocols: readonly number[];
  readonly apiContracts: readonly number[];
}

export interface SignedCapsulePolicy {
  keyId: string;
  algorithm: 'Ed25519';
  /** 包含协议域前缀和原始 JSON 的无填充 Base64URL 字符串。 */
  payload: string;
  signature: string;
}

export interface CapsuleArtifact {
  revision: number;
  artifactId: string;
  gitSha: string;
  zipBytes: number;
  filesSha256: string;
  fileCount: number;
  uncompressedBytes: number;
  minOrbitVersion: string;
  maxOrbitVersion?: string;
  bridgeProtocol: number;
  apiContract: number;
}

export interface CapsulePolicy extends CapsuleScope {
  schemaVersion: 1;
  policySeq: number;
  issuedAt: string;
  action: 'publish' | 'rollback';
  mode: 'background' | 'force';
  target: CapsuleArtifact;
  revokedArtifactIds: string[];
  minAllowedRevision?: number;
  remoteAllowed: boolean;
}

export type TrustedKeyRing = ReadonlyMap<string, KeyObject>;

export interface VerifiedCapsulePolicy {
  envelope: SignedCapsulePolicy;
  policy: CapsulePolicy;
  /** 摘要覆盖协议域和原始策略字节，不受信封换钥影响。 */
  payloadSha256: string;
}

export interface CapsuleFileManifest {
  schemaVersion: 1;
  channel: string;
  files: Array<{ path: string; size: number; sha256: string }>;
}

export type CapsuleSeed =
  | { schemaVersion: 1; kind: 'signed'; policy: SignedCapsulePolicy; filesManifest: CapsuleFileManifest }
  | { schemaVersion: 1; kind: 'development'; channel: string; builtAt: string; gitSha?: string };

export interface CapsuleFailureRecord {
  artifactId: string;
  orbitVersion: string;
  bridgeProtocol: number;
  policySeq: number;
  reason: 'integrity' | 'compatibility' | 'timeout' | 'render' | 'crash';
  count: number;
  firstFailedAt: number;
  lastFailedAt: number;
  quarantined: boolean;
  /** 复测前持久化，防止同一宿主和桥协议反复领取复测机会。 */
  retestAttempted?: boolean;
}

export interface CapsulePendingBoot {
  attemptId: string;
  mountId: string;
  artifactId: string;
  startedAt: number;
  stage: 'H0' | 'H1' | 'H2';
}

export interface StoredCapsulePolicyEnvelope {
  envelope: SignedCapsulePolicy;
  rollbackProof: SignedCapsulePolicy;
}

export type StoredCapsulePolicy = SignedCapsulePolicy | StoredCapsulePolicyEnvelope;

export interface PersistedCapsuleTrust {
  persisted: VerifiedCapsulePolicy;
  rollbackProof?: VerifiedCapsulePolicy;
}

export interface CapsuleChannelState extends CapsuleScope {
  highestPolicySeq: number;
  acceptedPolicy: StoredCapsulePolicy | null;
  payloadSha256: string | null;
  etag: string | null;
  stagedArtifactId: string | null;
  activeArtifactId: string | null;
  lastKnownGoodId: string | null;
  previousGoodId: string | null;
  pendingBoot: CapsulePendingBoot | null;
  lastSuccessfulCheckAt: number | null;
  lastPolicyChangedAt: number | null;
  lastCheckError: string | null;
}

export interface CapsuleArtifactRecord extends CapsuleScope {
  artifactId: string;
  revision: number;
  signedPolicy: SignedCapsulePolicy;
  filesSha256: string;
  installedAt: number;
  healthyAt: number | null;
  failedVersions: CapsuleFailureRecord[];
  gcPending: boolean;
}

export interface CapsulePersistencePort {
  isPersistent(): boolean;
  getCapsuleChannel(scope: CapsuleScope): CapsuleChannelState | null;
  listCapsuleArtifacts(scope: CapsuleScope): CapsuleArtifactRecord[];
  /** 在同一同步事务内提交渠道状态、制品和可选删除项。 */
  saveCapsuleChannel(state: CapsuleChannelState, records?: CapsuleArtifactRecord[], removeId?: string): void;
}

export interface ActiveCapsuleMount {
  readonly mountId: string;
  readonly artifactId: string;
  readonly rootDir: string;
  activeRequests: number;
  draining: boolean;
}

export interface CapsuleHost {
  orbitVersion: string;
  bridgeProtocols: readonly number[];
  apiContracts: readonly number[];
}

export interface CapsuleCandidate extends CapsuleScope {
  source: 'seed' | 'installed';
  artifact: CapsuleArtifact;
  /** 本代挂载的历史签名、清单与入口复核结果。 */
  integrityVerified: boolean;
}

export type CapsuleCompatibility = 'compatible' | 'too-old' | 'too-new' | 'bridge' | 'api' | 'invalid-version';

export interface CapsuleTrustState {
  seed?: VerifiedCapsulePolicy;
  persisted?: VerifiedCapsulePolicy;
  rollbackProof?: VerifiedCapsulePolicy;
}

export interface CapsuleSelectionInput extends CapsuleTrustState {
  host: CapsuleHost;
  candidates: readonly CapsuleCandidate[];
  lastKnownGoodId?: string | null;
  previousGoodId?: string | null;
  pendingBoot?: CapsulePendingBoot | null;
  failedVersions?: readonly CapsuleFailureRecord[];
  /** 单次打开中已失败的摘要，按尝试顺序记录，允许重复。 */
  failedAttempts?: readonly string[];
}

interface CapsuleAdmission {
  policy: CapsulePolicy;
  targetCompatibility: CapsuleCompatibility;
  shouldDownload: boolean;
}

export type CapsuleSelectionResult =
  | { kind: 'recovery'; reason: 'untrusted'; shouldDownload: false }
  | (CapsuleAdmission & { kind: 'recovery'; reason: 'force' | 'unavailable' | 'attempt-limit' })
  | (CapsuleAdmission & {
      kind: 'local';
      candidate: CapsuleCandidate;
      reason: 'target' | 'last-known-good' | 'previous-good' | 'seed';
      retest: boolean;
    });
