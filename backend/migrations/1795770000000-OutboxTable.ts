import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Fix #8 — outbox queue table for asynchronous side effects (§4.9).
 *
 * Side effects of swipes (Elo updates, behavior tracking, notifications,
 * match setup, deck refills) are written here inside the swipe transaction
 * and drained in the background, so the swipe commits → HTTP 200 in <50ms.
 */
export class OutboxTable1795770000000 implements MigrationInterface {
  name = 'OutboxTable1795770000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "outbox" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "event" character varying NOT NULL,
        "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "status" character varying NOT NULL DEFAULT 'pending',
        "attempts" integer NOT NULL DEFAULT 0,
        "max_attempts" integer NOT NULL DEFAULT 5,
        "error" character varying,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "processed_at" TIMESTAMP WITH TIME ZONE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_outbox_status_created_at"
        ON "outbox" ("status", "created_at")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_outbox_status_created_at"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "outbox"`);
  }
}
