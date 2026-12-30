import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddMiniAppVersionRequestedVisibility1766300000000 implements MigrationInterface {
  name = 'AddMiniAppVersionRequestedVisibility1766300000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE mini_app_versions ADD COLUMN IF NOT EXISTS requested_visibility TEXT',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE mini_app_versions DROP COLUMN IF EXISTS requested_visibility',
    );
  }
}
