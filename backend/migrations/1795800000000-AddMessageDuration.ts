import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddMessageDuration1795800000000 implements MigrationInterface {
  name = 'AddMessageDuration1795800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "duration" integer`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "messages" DROP COLUMN IF EXISTS "duration"`);
  }
}
