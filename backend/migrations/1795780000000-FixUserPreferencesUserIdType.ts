import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The feed compares user_preferences.userId directly with users.id. Keep the
 * column UUID-typed even on databases created outside the initial migration.
 */
export class FixUserPreferencesUserIdType1795780000000 implements MigrationInterface {
  name = 'FixUserPreferencesUserIdType1795780000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      DECLARE
        current_type text;
        invalid_count integer;
      BEGIN
        SELECT data_type INTO current_type
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'user_preferences'
          AND column_name = 'userId';

        IF current_type IS NULL THEN
          RAISE EXCEPTION 'Cannot align user_preferences.userId: column does not exist';
        END IF;

        IF current_type <> 'uuid' THEN
          EXECUTE 'SELECT COUNT(*)::int
            FROM "user_preferences"
            WHERE "userId" IS NOT NULL
              AND "userId" !~ ''^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'''
            INTO invalid_count;

          IF invalid_count > 0 THEN
            RAISE EXCEPTION
              'Cannot align user_preferences.userId to uuid: % value(s) are not valid uuids',
              invalid_count;
          END IF;

          EXECUTE 'ALTER TABLE "user_preferences"
            ALTER COLUMN "userId" TYPE uuid USING "userId"::uuid';
        END IF;
      END $$;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "user_preferences"
      ALTER COLUMN "userId" TYPE character varying USING "userId"::varchar
    `);
  }
}
