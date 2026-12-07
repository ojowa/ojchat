import { MigrationInterface, QueryRunner } from 'typeorm';

export class PersistGatewayCallState1795810000000 implements MigrationInterface {
  name = 'PersistGatewayCallState1795810000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "call_sessions" ADD COLUMN IF NOT EXISTS "conversationId" character varying`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_call_sessions_callee_status_startedAt" ON "call_sessions" ("calleeId", "status", "startedAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_call_sessions_caller_status_startedAt" ON "call_sessions" ("callerId", "status", "startedAt")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_call_sessions_caller_status_startedAt"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_call_sessions_callee_status_startedAt"`);
    await queryRunner.query(`ALTER TABLE "call_sessions" DROP COLUMN IF EXISTS "conversationId"`);
  }
}
