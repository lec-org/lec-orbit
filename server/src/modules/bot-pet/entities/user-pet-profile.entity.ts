import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'user_pet_profiles' })
export class UserPetProfileEntity {
  @PrimaryColumn({ name: 'user_id', type: 'text' })
  userId: string;

  @Column({ name: 'level', type: 'int', default: 1 })
  level: number;

  @Column({ name: 'exp', type: 'int', default: 0 })
  exp: number;

  @Column({ name: 'affection', type: 'int', default: 0 })
  affection: number;

  @Column({ name: 'satiety', type: 'int', default: 60 })
  satiety: number;

  @Column({ name: 'total_fed_coins', type: 'int', default: 0 })
  totalFedCoins: number;

  @Column({ name: 'feed_count', type: 'int', default: 0 })
  feedCount: number;

  @Column({ name: 'last_fed_at', type: 'timestamptz', nullable: true })
  lastFedAt: Date | null;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
