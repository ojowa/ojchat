import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Fix #6 — align the swipe id columns with `users.id` (schema drift repair).
 *
 * The initial schema migration (1724000000000) declares every user id column
 * as `uuid`, and `users.id` is a `uuid`. But the live database predates that
 * migration and was created outside it — `CREATE TABLE IF NOT EXISTS` silently
 * skipped the existing tables — so the swipe tables kept `character varying`
 * id columns:
 *
 *   likes.userId / likedUserId      varchar
 *   passes.userId / passedUserId    varchar
 *   blocks.blockerId / blockedId    varchar
 *   matches.user1Id / user2Id       varchar
 *   matches.conversationId          varchar
 *   daily_likes.userId              varchar
 *   boosts.userId                   varchar
 *
 * The drift was papered over with explicit `::varchar` casts in the service
 * SQL, which works for parameter comparisons but NOT for column-to-column
 * comparisons:
 *
 *   "operator does not exist: character varying = uuid"
 *
 * That is exactly what the new feed anti-joins need — `l."likedUserId" =
 * u.id` compares two columns — so the types have to match for the rewrite to
 * be possible at all. This is the same repair already applied to
 * profiles."userId" (1795720000000-FixProfilesUserIdType).
 *
 * Every existing value was verified to be a valid uuid before running, and
 * the migration re-checks inside the database and aborts rather than
 * corrupting data if that is ever no longer true.
 *
 * Once the columns are `uuid`, the `::varchar` casts in the service are
 * removed — an explicit varchar cast cannot be assigned to a uuid column.
 */
export class AlignSwipeIdTypesToUuid1795760000000 implements MigrationInterface {
  name = 'AlignSwipeIdTypesToUuid1795760000000';

  private static readonly COLUMNS: Array<[string, string]> = [
    ['likes', 'userId'],
    ['likes', 'likedUserId'],
    ['passes', 'userId'],
    ['passes', 'passedUserId'],
    ['blocks', 'blockerId'],
    ['blocks', 'blockedId'],
    ['matches', 'user1Id'],
    ['matches', 'user2Id'],
    ['matches', 'conversationId'],
    ['daily_likes', 'userId'],
    ['boosts', 'userId'],
  ];

  async up(queryRunner: QueryRunner): Promise<void> {
    // The canonical match index is an EXPRESSION index on
    // LEAST("user1Id","user2Id"), GREATEST(...). Postgres re-validates index
    // expressions while the underlying columns are being retyped, and
    // LEAST(uuid, character varying) is not a valid expression — so the
    // index has to be dropped first and recreated afterwards.
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_matches_canonical"`);

    await queryRunner.query(`
      DO $$
      DECLARE
        r record;
        bad integer;
      BEGIN
        FOR r IN
          SELECT * FROM (VALUES
            ('likes', 'userId'),
            ('likes', 'likedUserId'),
            ('passes', 'userId'),
            ('passes', 'passedUserId'),
            ('blocks', 'blockerId'),
            ('blocks', 'blockedId'),
            ('matches', 'user1Id'),
            ('matches', 'user2Id'),
            ('matches', 'conversationId'),
            ('daily_likes', 'userId'),
            ('boosts', 'userId')
          ) AS v(tbl, col)
        LOOP
          -- Skip columns that are already uuid (the migration is idempotent).
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = r.tbl
              AND column_name = r.col
              AND data_type <> 'uuid'
          ) THEN
            EXECUTE format(
              'SELECT COUNT(*)::int FROM %I WHERE %I IS NOT NULL AND %I !~ ''^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$''',
              r.tbl, r.col, r.col
            ) INTO bad;

            IF bad > 0 THEN
              RAISE EXCEPTION
                'Cannot align %.% to uuid: % value(s) are not valid uuids',
                r.tbl, r.col, bad;
            END IF;

            EXECUTE format(
              'ALTER TABLE %I ALTER COLUMN %I TYPE uuid USING %I::uuid',
              r.tbl, r.col, r.col
            );
          END IF;
        END LOOP;
      END $$;
    `);

    // Recreate the canonical uniqueness index on the now-uuid columns.
    // Same definition as migrations/1795730000000-CanonicalMatchUniqueness.ts.
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_matches_canonical"
      ON "matches" (LEAST("user1Id", "user2Id"), GREATEST("user1Id", "user2Id"))
      WHERE "isActive" = true
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Same reason as in up(): the expression index cannot survive the retype.
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_matches_canonical"`);

    await queryRunner.query(`
      DO $$
      DECLARE
        r record;
      BEGIN
        FOR r IN
          SELECT * FROM (VALUES
            ('likes', 'userId'),
            ('likes', 'likedUserId'),
            ('passes', 'userId'),
            ('passes', 'passedUserId'),
            ('blocks', 'blockerId'),
            ('blocks', 'blockedId'),
            ('matches', 'user1Id'),
            ('matches', 'user2Id'),
            ('matches', 'conversationId'),
            ('daily_likes', 'userId'),
            ('boosts', 'userId')
          ) AS v(tbl, col)
        LOOP
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = r.tbl
              AND column_name = r.col
              AND data_type = 'uuid'
          ) THEN
            EXECUTE format(
              'ALTER TABLE %I ALTER COLUMN %I TYPE character varying USING %I::varchar',
              r.tbl, r.col, r.col
            );
          END IF;
        END LOOP;
      END $$;
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_matches_canonical"
      ON "matches" (LEAST("user1Id", "user2Id"), GREATEST("user1Id", "user2Id"))
      WHERE "isActive" = true
    `);
  }
}
