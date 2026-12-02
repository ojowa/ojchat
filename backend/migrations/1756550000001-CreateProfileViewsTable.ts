import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateProfileViewsTable1756550000001 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "profile_views" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "profileId" character varying NOT NULL,
        "viewerId" character varying NOT NULL,
        "viewedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_profile_views" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_profile_views_profile_viewer"
      ON "profile_views" ("profileId", "viewerId")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_profile_views_profile_id"
      ON "profile_views" ("profileId")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_profile_views_viewer_id"
      ON "profile_views" ("viewerId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_profile_views_viewer_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_profile_views_profile_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_profile_views_profile_viewer"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "profile_views"`);
  }
}
