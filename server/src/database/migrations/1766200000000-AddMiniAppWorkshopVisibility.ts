import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddMiniAppWorkshopVisibility1766200000000 implements MigrationInterface {
  name = 'AddMiniAppWorkshopVisibility1766200000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      "ALTER TABLE mini_apps ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'public'",
    );
    await queryRunner.query(
      "ALTER TABLE mini_apps ADD COLUMN IF NOT EXISTS publish_mode TEXT NOT NULL DEFAULT 'review'",
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_mini_apps_visibility ON mini_apps (visibility)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_mini_apps_visibility');
    await queryRunner.query('ALTER TABLE mini_apps DROP COLUMN IF EXISTS publish_mode');
    await queryRunner.query('ALTER TABLE mini_apps DROP COLUMN IF EXISTS visibility');
  }
}
