import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddIsReadToProfileViews1756550000002 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "profile_views" ADD COLUMN "isRead" boolean NOT NULL DEFAULT false
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_profile_views_isRead"
      ON "profile_views" ("isRead")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_profile_views_isRead"`);
    await queryRunner.query(`ALTER TABLE "profile_views" DROP COLUMN "isRead"`);
  }
}
