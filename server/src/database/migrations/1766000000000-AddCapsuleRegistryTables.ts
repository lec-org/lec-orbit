import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddCapsuleRegistryTables1766000000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE IF NOT EXISTS capsule_channels (
      channel text PRIMARY KEY,
      name text NOT NULL,
      enabled boolean NOT NULL DEFAULT false,
      allowed_key_ids text[] NOT NULL,
      supported_bridge_protocols integer[] NOT NULL,
      supported_api_contracts integer[] NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await runner.query(`CREATE TABLE IF NOT EXISTS capsule_releases (
      environment text NOT NULL,
      channel text NOT NULL REFERENCES capsule_channels(channel),
      policy_seq bigint NOT NULL,
      revision bigint NOT NULL,
      artifact_id text NOT NULL,
      signed_policy text NOT NULL,
      payload_sha256 text NOT NULL,
      action text NOT NULL,
      mode text NOT NULL,
      git_sha text NOT NULL,
      operator text NOT NULL,
      deployment_name text NOT NULL,
      image_digest text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (environment, channel, policy_seq)
    )`);
    // 已有表也补齐约束。PostgreSQL 的 ADD CONSTRAINT 需先按当前表检查是否存在。
    for (const [name, expression] of [
      ['ck_capsule_policy_seq', 'policy_seq > 0'],
      ['ck_capsule_revision', 'revision >= 1 AND revision <= policy_seq'],
      ['ck_capsule_action', "action IN ('publish', 'rollback')"],
      ['ck_capsule_mode', "mode IN ('background', 'force')"],
    ]) {
      await runner.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint
          WHERE conrelid = 'capsule_releases'::regclass AND conname = '${name}') THEN
          ALTER TABLE capsule_releases ADD CONSTRAINT ${name} CHECK (${expression});
        END IF;
      END; $$`);
    }
    await runner.query(`CREATE INDEX IF NOT EXISTS idx_capsule_release_history
      ON capsule_releases (environment, channel, artifact_id, policy_seq)`);
    await runner.query(`INSERT INTO capsule_channels
      (channel, name, enabled, allowed_key_ids, supported_bridge_protocols, supported_api_contracts)
      VALUES ('lec-doc', '云文档', true,
        ARRAY['production-v1', 'production-v2', 'staging-v1', 'staging-v2'], ARRAY[1], ARRAY[1])
      ON CONFLICT (channel) DO NOTHING`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE IF EXISTS capsule_releases');
    await runner.query('DROP TABLE IF EXISTS capsule_channels');
  }
}
