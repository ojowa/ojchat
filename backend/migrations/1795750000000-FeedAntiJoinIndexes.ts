import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Fix #6 — feed anti-join indexes (audit B1 + B2 + B5).
 *
 * The feed no longer materialises its exclusion sets in Node. Every one of
 * them is now an indexed probe:
 *
 *   likes  → IDX_likes_user_liked   (userId, likedUserId)   [unique, fix #4]
 *   passes → IDX_passes_user_passed  (userId, passedUserId)  [unique, fix #4]
 *   blocks → IDX_blocks_users        (blockerId, blockedId)  [unique, fix #4]
 *            IDX_blocks_blocked       (blockedId)             [fix #5]
 *   photos → IDX_photos_profile       (profileId)             [fix #5]
 *   profiles → UQ (userId)            [unique]
 *
 * Those were all verified present on the live database, so this migration
 * only adds the one index that was genuinely missing.
 *
 * The existing `IDX_users_feed` is `(status, gender, dateOfBirth) WHERE
 * status = 'active' AND "incognitoMode" = false`. It is a perfect match when
 * the viewer filters by gender (`showMe` != 'everyone'): equality on status,
 * equality on gender, then a range scan on dateOfBirth.
 *
 * But when the viewer wants to see EVERYONE (`showMe = 'everyone'`, the
 * default) there is no gender predicate, so `gender` — the second column of
 * that index — is unconstrained and `dateOfBirth` can no longer be used as an
 * index range: the planner has to walk every active, non-incognito user and
 * filter by date. The most common feed query was the one the index did not
 * cover.
 *
 * This migration adds a second partial index ordered by dateOfBirth alone,
 * which the "everyone" path can use as a range scan directly.
 *
 * It also serves as the feed's sort key: the feed previously had NO
 * ORDER BY at all (unless passport mode was on), so LIMIT/OFFSET pagination
 * walked an arbitrary order — the same user could appear on two pages, or on
 * none. Ordering by dateOfBirth DESC makes the pagination deterministic and
 * comes straight out of this index, so no extra sort is needed.
 */
export class FeedAntiJoinIndexes1795750000000 implements MigrationInterface {
  name = 'FeedAntiJoinIndexes1795750000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // "Show me everyone" path: status/incognito are in the predicate, so the
    // index only holds the rows the feed actually scans, ordered by age.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_users_feed_dob"
      ON "users" ("dateOfBirth")
      WHERE "status" = 'active' AND "incognitoMode" = false
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_users_feed_dob"`);
  }
}
