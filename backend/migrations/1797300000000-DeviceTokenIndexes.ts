import { MigrationInterface, QueryRunner } from 'typeorm';

export class DeviceTokenIndexes1797300000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('device_tokens'))) return;

    // The unique index cannot be built while duplicate tokens exist — the
    // registration race fixed in NotificationsService.registerDevice could
    // insert the same token twice. Keep the most recently updated row per
    // token and drop the stale duplicates.
    await queryRunner.query(
      `DELETE FROM "device_tokens"
       WHERE "id" NOT IN (
         SELECT DISTINCT ON ("token") "id"
         FROM "device_tokens"
         ORDER BY "token", "updated_at" DESC, "created_at" DESC
       )`,
    );

    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_device_tokens_token" ON "device_tokens" ("token")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_device_tokens_user_id_active" ON "device_tokens" ("user_id", "active")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_device_tokens_user_id_active"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_device_tokens_token"`);
  }
}
