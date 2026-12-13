import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/** 发布时锁定渠道注册行，保证尚无历史的首次发布同样串行。 */
@Entity({ name: 'capsule_channels' })
export class CapsuleChannelEntity {
  @PrimaryColumn({ type: 'text' })
  channel: string;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'boolean', default: false })
  enabled: boolean;

  @Column({ name: 'allowed_key_ids', type: 'text', array: true })
  allowedKeyIds: string[];

  @Column({ name: 'supported_bridge_protocols', type: 'integer', array: true })
  supportedBridgeProtocols: number[];

  @Column({ name: 'supported_api_contracts', type: 'integer', array: true })
  supportedApiContracts: number[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
