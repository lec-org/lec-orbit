import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { CapsuleChannelEntity } from './capsule-channel.entity.js';

/** PostgreSQL bigint 默认返回字符串，禁止精度丢失后参与排序和签发。 */
const sequence = {
  to: (value: number) => value,
  from(value: string): number {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1) throw new Error('胶囊序号超出安全整数范围');
    return n;
  },
};

@Entity({ name: 'capsule_releases' })
@Index('idx_capsule_release_history', ['environment', 'channel', 'artifactId', 'policySeq'])
export class CapsuleReleaseEntity {
  @PrimaryColumn({ type: 'text' })
  environment: string;

  @PrimaryColumn({ type: 'text' })
  channel: string;

  @ManyToOne(() => CapsuleChannelEntity, { nullable: false })
  @JoinColumn({ name: 'channel' })
  registration: CapsuleChannelEntity;

  @PrimaryColumn({ name: 'policy_seq', type: 'bigint', transformer: sequence })
  policySeq: number;

  @Column({ type: 'bigint', transformer: sequence })
  revision: number;

  @Column({ name: 'artifact_id', type: 'text' })
  artifactId: string;

  /** 保留原始信封的空白、字段顺序和编码。 */
  @Column({ name: 'signed_policy', type: 'text' })
  signedPolicy: string;

  @Column({ name: 'payload_sha256', type: 'text' })
  payloadSha256: string;

  @Column({ type: 'text' })
  action: 'publish' | 'rollback';

  @Column({ type: 'text' })
  mode: 'background' | 'force';

  @Column({ name: 'git_sha', type: 'text' })
  gitSha: string;

  @Column({ type: 'text' })
  operator: string;

  @Column({ name: 'deployment_name', type: 'text' })
  deploymentName: string;

  @Column({ name: 'image_digest', type: 'text' })
  imageDigest: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
