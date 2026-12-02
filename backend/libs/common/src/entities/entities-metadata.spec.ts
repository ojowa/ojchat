import { DataSource } from 'typeorm';
import {
  allEntities,
  Like,
  Pass,
  DailyLike,
  Block,
  Match,
  Boost,
  Profile,
  ProfileInterest,
  UserPreference,
} from './index';

/**
 * Regression guard for the entity metadata.
 *
 * A malformed `@Index` decorator (for example `@Index('NAME', { unique: true })`
 * without the column list) does not fail the TypeScript compiler and the unit
 * tests mock the repositories, so nothing catches it — but TypeORM throws
 * `this.givenColumnNames is not a function` while building the metadata and
 * the backend crashes on boot.
 *
 * This test builds the real metadata exactly like the application does, so a
 * broken decorator fails here instead of in production.
 */
describe('entity metadata', () => {
  let ds: DataSource;

  beforeAll(async () => {
    ds = new DataSource({
      type: 'postgres',
      // Never connected to — only the metadata is built.
      url: 'postgres://metadata:check@localhost:5432/metadata_check',
      entities: allEntities,
    });
    await (ds as any).buildMetadatas();
  });

  it('builds the metadata for every entity', () => {
    expect(ds.entityMetadatas.length).toBe(allEntities.length);
  });

  it.each([
    [Like, 'IDX_likes_user_liked', ['userId', 'likedUserId']],
    [Pass, 'IDX_passes_user_passed', ['userId', 'passedUserId']],
    [DailyLike, 'IDX_daily_likes_user_date', ['userId', 'date']],
    [Block, 'IDX_blocks_users', ['blockerId', 'blockedId']],
  ])('declares %s as a unique index on the right columns', (entity, name, columns) => {
    const metadata = ds.getMetadata(entity as any);
    const index = metadata.indices.find((i) => i.name === name);

    expect(index).toBeDefined();
    expect(index!.isUnique).toBe(true);
    expect(index!.columns.map((c) => c.databaseName)).toEqual(columns);
  });

  /**
   * The swipe id columns must be `uuid`, exactly like `users.id`.
   *
   * The live database was created outside the initial schema migration and
   * kept `character varying` id columns, which the service papered over with
   * explicit `::varchar` casts. That works for parameter comparisons but not
   * for column-to-column comparisons — the feed's `NOT EXISTS` anti-joins
   * compare `likes."likedUserId"` with `users.id` directly, which fails with
   * "operator does not exist: character varying = uuid".
   *
   * migrations/1795760000000-AlignSwipeIdTypesToUuid.ts repairs the live
   * database; this test makes sure the entity metadata agrees with it.
   */
  it.each([
    [Like, ['userId', 'likedUserId']],
    [Pass, ['userId', 'passedUserId']],
    [Block, ['blockerId', 'blockedId']],
    [DailyLike, ['userId']],
    [Match, ['user1Id', 'user2Id', 'conversationId']],
    [Boost, ['userId']],
  ])('types the id columns of %s as uuid', (entity, columns) => {
    const metadata = ds.getMetadata(entity as any);

    for (const column of columns as string[]) {
      const found = metadata.columns.find((c) => c.propertyName === column);
      expect(found).toBeDefined();
      expect(found!.type).toBe('uuid');
    }
  });

  it.each([
    [Profile, 'userId'],
    [UserPreference, 'userId'],
  ])('types feed relation ids on %s as uuid', (entity, column) => {
    const metadata = ds.getMetadata(entity as any);
    const found = metadata.columns.find((c) => c.propertyName === column);

    expect(found).toBeDefined();
    expect(found!.type).toBe('uuid');
  });

  it('uses UUID types for profile-interest relation ids', () => {
    const metadata = ds.getMetadata(ProfileInterest);

    for (const propertyName of ['profileId', 'interestId']) {
      const column = metadata.columns.find((item) => item.propertyName === propertyName);
      expect(column).toBeDefined();
      expect(column!.type).toBe('uuid');
    }
  });
});
