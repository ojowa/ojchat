import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddKeyToMedia1795790000000 implements MigrationInterface {
  name = 'AddKeyToMedia1795790000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media" ADD COLUMN IF NOT EXISTS "key" character varying`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "media" DROP COLUMN IF EXISTS "key"`);
  }
}
