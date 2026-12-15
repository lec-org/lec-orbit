import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddUserBotTokensAndPetProfiles1766100000000 implements MigrationInterface {
  name = 'AddUserBotTokensAndPetProfiles1766100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS user_bot_tokens (
        id uuid PRIMARY KEY,
        user_id text NOT NULL,
        name text NOT NULL,
        token_hash text NOT NULL,
        token_prefix text NOT NULL,
        last_used_at timestamptz,
        revoked_at timestamptz,
        created_at timestamptz NOT NULL
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_user_bot_tokens_hash ON user_bot_tokens (token_hash)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_user_bot_tokens_user_created ON user_bot_tokens (user_id, created_at DESC)
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS user_pet_profiles (
        user_id text PRIMARY KEY,
        level int NOT NULL DEFAULT 1,
        exp int NOT NULL DEFAULT 0,
        affection int NOT NULL DEFAULT 0,
        satiety int NOT NULL DEFAULT 60,
        total_fed_coins int NOT NULL DEFAULT 0,
        feed_count int NOT NULL DEFAULT 0,
        last_fed_at timestamptz,
        updated_at timestamptz NOT NULL
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS user_pet_profiles');
    await queryRunner.query('DROP TABLE IF EXISTS user_bot_tokens');
  }
}
