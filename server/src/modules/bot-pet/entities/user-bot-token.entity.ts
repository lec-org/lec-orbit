import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'user_bot_tokens' })
@Index('uq_user_bot_tokens_hash', ['tokenHash'], { unique: true })
@Index('idx_user_bot_tokens_user_created', ['userId', 'createdAt'])
export class UserBotTokenEntity {
  @PrimaryColumn({ name: 'id', type: 'uuid' })
  id: string;

  @Column({ name: 'user_id', type: 'text' })
  userId: string;

  @Column({ name: 'name', type: 'text' })
  name: string;

  @Column({ name: 'token_hash', type: 'text' })
  tokenHash: string;

  @Column({ name: 'token_prefix', type: 'text' })
  tokenPrefix: string;

  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true })
  lastUsedAt: Date | null;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
