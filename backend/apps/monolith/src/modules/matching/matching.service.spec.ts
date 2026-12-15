import { Test } from '@nestjs/testing';
import { getRepositoryToken, getDataSourceToken } from '@nestjs/typeorm';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { MatchingService } from './matching.service';
import { MatchmakingEngine } from './ai/matchmaking.engine';
import { CompatibilityEngine } from './ai/compatibility.engine';
import { ScamDetector } from './ai/scam.detector';
import { IcebreakerGenerator } from './ai/icebreaker.generator';
import { CandidateGenerator } from './ai/candidate.generator';
import { ToxicityDetector } from './ai/toxicity.detector';
import { FakeProfileDetector } from './ai/fake-profile.detector';
import { MatchingEnhancementService } from './matching-enhancement.service';
import { DeckCacheService } from './deck-cache.service';
import { OutboxService } from './outbox.service';
import { MOMENT_EVENTS } from '@app/common/constants';
import {
  Block,
  Boost,
  DailyLike,
  Interest,
  Like,
  Match,
  Moment,
  MomentView,
  Notification,
  Pass,
  Photo,
  PhotoLike,
  Plan,
  Profile,
  ProfileInterest,
  ProfileView,
  Subscription,
  User,
  UserPreference,
  UserStatus,
} from '@app/common/entities';

const ACTOR_ID = '11111111-1111-1111-1111-111111111111';
const TARGET_ID = '22222222-2222-2222-2222-222222222222';
const STRANGER_ID = '33333333-3333-3333-3333-333333333333';

const makeUser = (id: string, overrides: Record<string, any> = {}) => ({
  id,
  fullName: `User ${id.slice(0, 4)}`,
  dateOfBirth: new Date('1995-06-15T00:00:00.000Z'),
  gender: 'female',
  status: UserStatus.ACTIVE,
  incognitoMode: false,
  ...overrides,
});

const makeProfile = (userId: string, overrides: Record<string, any> = {}) => ({
  id: `profile-${userId.slice(0, 4)}`,
  userId,
  firstName: 'Target',
  dateOfBirth: new Date('1995-06-15T00:00:00.000Z'),
  gender: 'female',
  isActive: true,
  ...overrides,
});

const repoMock = () => ({
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn().mockResolvedValue(null),
  findAndCount: jest.fn().mockResolvedValue([[], 0]),
  create: jest.fn((data: any) => ({ id: 'generated-id', ...data })),
  save: jest.fn(async (entity: any) => entity),
  remove: jest.fn(async (entity: any) => entity),
  increment: jest.fn().mockResolvedValue({ affected: 1 }),
  decrement: jest.fn().mockResolvedValue({ affected: 1 }),
  count: jest.fn().mockResolvedValue(0),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
});

/** Chainable TypeORM query-builder mock that records every fragment. */
const qbMock = (entities: any[] = []) => {
  const calls: {
    where: Array<[string, any?]>;
    andWhere: Array<[string, any?]>;
    orderBy: Array<[string, string?]>;
    addOrderBy: Array<[string, string?]>;
    innerJoin: any[][];
    addSelect: Array<[string, string?]>;
    setParameters: any[];
  } = {
    where: [],
    andWhere: [],
    orderBy: [],
    addOrderBy: [],
    innerJoin: [],
    addSelect: [],
    setParameters: [],
  };

  const qb: any = {
    calls,
    where: jest.fn((sql: string, params?: any) => {
      calls.where.push([sql, params]);
      return qb;
    }),
    andWhere: jest.fn((sql: string, params?: any) => {
      calls.andWhere.push([sql, params]);
      return qb;
    }),
    orderBy: jest.fn((sql: string, dir?: string) => {
      calls.orderBy.push([sql, dir]);
      return qb;
    }),
    addOrderBy: jest.fn((sql: string, dir?: string) => {
      calls.addOrderBy.push([sql, dir]);
      return qb;
    }),
    innerJoin: jest.fn((...args: any[]) => {
      calls.innerJoin.push(args);
      return qb;
    }),
    addSelect: jest.fn((sql: string, alias?: string) => {
      calls.addSelect.push([sql, alias]);
      return qb;
    }),
    setParameters: jest.fn((params: any) => {
      calls.setParameters.push(params);
      return qb;
    }),
    skip: jest.fn(() => qb),
    take: jest.fn(() => qb),
    getMany: jest.fn(async () => entities),
  };
  return qb;
};

describe('MatchingService swipe target validation (audit C5) + atomic swipes (C4)', () => {
  let service: MatchingService;
  let repos: Record<string, any>;
  let eventEmitter: { emit: jest.Mock; emitAsync: jest.Mock };
  let enhancementService: {
    trackBehavior: jest.Mock;
    updateEloOnMatch: jest.Mock;
    calculateOverallScore: jest.Mock;
  };
  let compatibilityEngine: { score: jest.Mock };

  /** The outbox queue (audit §4.9) — mocked so swipe tests can assert which
   *  side-effect rows were enqueued instead of asserting on the (now async)
   *  event emitter / enhancement service. */
  let outboxService: { enqueue: jest.Mock; findPending: jest.Mock };

  /**
   * The deck cache (audit B4).
   *
   * `enabled` is false by default, which is what happens in production when
   * REDIS_URL is not configured: every cache call is a no-op and the feed
   * reads straight from the database.
   */
  let deckCache: {
    enabled: boolean;
    getWindow: jest.Mock;
    replaceDeck: jest.Mock;
    append: jest.Mock;
    setPayloads: jest.Mock;
    removeCandidate: jest.Mock;
    removeCandidates: jest.Mock;
    getAllIds: jest.Mock;
    invalidatePair: jest.Mock;
    invalidate: jest.Mock;
    readPayloads: jest.Mock;
  };

  // Result sets for the raw statements executed inside the transaction.
  let existingLikeRows: any[];
  let quotaRows: any[];
  let matchRows: any[];
  let currentCounterRows: any[];
  let manager: { query: jest.Mock; findOne: jest.Mock };
  let dataSource: { transaction: jest.Mock; query: jest.Mock };

  const sqlCalls = () => manager.query.mock.calls.map((c) => c[0] as string);

  const build = async () => {
    repos = {
      User: repoMock(),
      Profile: repoMock(),
      Like: repoMock(),
      Pass: repoMock(),
      Match: repoMock(),
      DailyLike: repoMock(),
      Photo: repoMock(),
      UserPreference: repoMock(),
      Block: repoMock(),
      Interest: repoMock(),
      ProfileInterest: repoMock(),
      Boost: repoMock(),
      PhotoLike: repoMock(),
      Moment: repoMock(),
      MomentView: repoMock(),
      ProfileView: repoMock(),
      Plan: repoMock(),
      Subscription: repoMock(),
      Notification: repoMock(),
    };

    eventEmitter = { emit: jest.fn(), emitAsync: jest.fn().mockResolvedValue([]) };
    enhancementService = {
      trackBehavior: jest.fn().mockResolvedValue(undefined),
      updateEloOnMatch: jest.fn().mockResolvedValue(undefined),
      calculateOverallScore: jest.fn().mockResolvedValue(0.5),
    };
    outboxService = {
      enqueue: jest.fn().mockResolvedValue(undefined),
      findPending: jest.fn().mockResolvedValue([]),
    };
    compatibilityEngine = {
      score: jest.fn().mockResolvedValue({
        overallScore: 50,
        breakdown: {},
        sharedInterests: [],
        insights: [],
      }),
    };

    deckCache = {
      enabled: false,
      getWindow: jest.fn().mockResolvedValue({ ids: [], payloads: new Map() }),
      replaceDeck: jest.fn().mockResolvedValue(undefined),
      append: jest.fn().mockResolvedValue(undefined),
      setPayloads: jest.fn().mockResolvedValue(undefined),
      removeCandidate: jest.fn().mockResolvedValue(undefined),
      removeCandidates: jest.fn().mockResolvedValue(undefined),
      getAllIds: jest.fn().mockResolvedValue([]),
      invalidatePair: jest.fn().mockResolvedValue(undefined),
      invalidate: jest.fn().mockResolvedValue(undefined),
      readPayloads: jest.fn().mockResolvedValue(new Map()),
    };

    existingLikeRows = [];
    quotaRows = [{ id: 'dl-1', likesGiven: 1, superLikesGiven: 0 }];
    matchRows = [];
    currentCounterRows = [{ likesGiven: 10, superLikesGiven: 0 }];

    manager = {
      query: jest.fn(async (sql: string, params?: any[]) => {
        if (sql.includes('FOR UPDATE')) return [];
        if (sql.startsWith('SELECT "id" FROM "likes"')) return existingLikeRows;
        if (sql.includes('INSERT INTO "daily_likes"')) return quotaRows;
        if (sql.includes('INSERT INTO "likes"')) return [{ id: 'like-1' }];
        if (sql.includes('INSERT INTO "matches"')) return matchRows;
        if (sql.includes('INSERT INTO "passes"')) return [{ id: 'pass-1' }];
        if (sql.includes('SELECT "likesGiven"')) return currentCounterRows;
        return [];
      }),
      // Used inside the swipe transaction to look up the actor/target for
      // outbox payloads (names, ages, genders). Delegates to the mocked
      // repos.User.findOne which is configured in beforeEach.
      findOne: jest.fn(async (_entity: any, opts: any) => repos.User.findOne(opts)),
    };

    dataSource = {
      transaction: jest.fn(async (cb: any) => cb(manager)),
      query: jest.fn().mockResolvedValue([]),
    };

    const repoProviders = [
      User,
      Profile,
      Like,
      Pass,
      Match,
      DailyLike,
      Photo,
      UserPreference,
      Block,
      Interest,
      ProfileInterest,
      Boost,
      PhotoLike,
      Moment,
      MomentView,
      ProfileView,
      Plan,
      Subscription,
      Notification,
    ].map((entity) => ({
      provide: getRepositoryToken(entity),
      useValue: repos[entity.name],
    }));

    const moduleRef = await Test.createTestingModule({
      providers: [
        MatchingService,
        ...repoProviders,
        { provide: getDataSourceToken(), useValue: dataSource },
        { provide: EventEmitter2, useValue: eventEmitter },
        { provide: MatchmakingEngine, useValue: {} },
        {
          provide: CompatibilityEngine,
          useValue: compatibilityEngine,
        },
        { provide: ScamDetector, useValue: {} },
        { provide: IcebreakerGenerator, useValue: {} },
        { provide: CandidateGenerator, useValue: {} },
        { provide: ToxicityDetector, useValue: {} },
        { provide: FakeProfileDetector, useValue: {} },
        { provide: MatchingEnhancementService, useValue: enhancementService },
        { provide: DeckCacheService, useValue: deckCache },
        { provide: OutboxService, useValue: outboxService },
      ],
    }).compile();

    service = moduleRef.get(MatchingService);
  };

  beforeEach(async () => {
    await build();

    const actor = makeUser(ACTOR_ID);
    const target = makeUser(TARGET_ID);

    repos.User.find.mockResolvedValue([actor, target]);
    repos.User.findOne.mockImplementation(async ({ where }: any) => {
      if (where?.id === ACTOR_ID) return where?.incognitoMode ? null : actor;
      if (where?.id === TARGET_ID) return target;
      return null;
    });
    repos.Profile.findOne.mockResolvedValue(makeProfile(TARGET_ID));
    repos.Block.findOne.mockResolvedValue(null);
    repos.Match.findOne.mockResolvedValue(null);
    repos.Subscription.findOne.mockResolvedValue(null);
    repos.Boost.findOne.mockResolvedValue(null);
    repos.DailyLike.findOne.mockResolvedValue(null);
  });

  describe('like() — target validation', () => {
    it('rejects a target that does not exist', async () => {
      repos.User.find.mockResolvedValue([makeUser(ACTOR_ID)]);
      await expect(service.like(ACTOR_ID, TARGET_ID)).rejects.toBeInstanceOf(NotFoundException);
      expect(manager.query).not.toHaveBeenCalled();
    });

    it('rejects a target who blocked the caller', async () => {
      repos.Block.findOne.mockResolvedValue({ blockerId: TARGET_ID, blockedId: ACTOR_ID });
      await expect(service.like(ACTOR_ID, TARGET_ID)).rejects.toBeInstanceOf(ForbiddenException);
      expect(manager.query).not.toHaveBeenCalled();
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    });

    it('rejects a target the caller blocked', async () => {
      repos.Block.findOne.mockResolvedValue({ blockerId: ACTOR_ID, blockedId: TARGET_ID });
      await expect(service.like(ACTOR_ID, TARGET_ID)).rejects.toBeInstanceOf(ForbiddenException);
      expect(manager.query).not.toHaveBeenCalled();
    });

    it('rejects a banned target', async () => {
      repos.User.find.mockResolvedValue([
        makeUser(ACTOR_ID),
        makeUser(TARGET_ID, { status: UserStatus.BANNED }),
      ]);
      await expect(service.like(ACTOR_ID, TARGET_ID)).rejects.toBeInstanceOf(ForbiddenException);
      expect(manager.query).not.toHaveBeenCalled();
    });

    it('rejects a suspended target', async () => {
      repos.User.find.mockResolvedValue([
        makeUser(ACTOR_ID),
        makeUser(TARGET_ID, { status: UserStatus.SUSPENDED }),
      ]);
      await expect(service.like(ACTOR_ID, TARGET_ID)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('rejects a caller whose account is restricted', async () => {
      repos.User.find.mockResolvedValue([
        makeUser(ACTOR_ID, { status: UserStatus.BANNED }),
        makeUser(TARGET_ID),
      ]);
      await expect(service.like(ACTOR_ID, TARGET_ID)).rejects.toBeInstanceOf(ForbiddenException);
      expect(manager.query).not.toHaveBeenCalled();
    });

    it('rejects a target without an active profile', async () => {
      repos.Profile.findOne.mockResolvedValue(null);
      await expect(service.like(ACTOR_ID, TARGET_ID)).rejects.toBeInstanceOf(NotFoundException);
      expect(manager.query).not.toHaveBeenCalled();
    });

    it('rejects a self-like', async () => {
      await expect(service.like(ACTOR_ID, ACTOR_ID)).rejects.toBeInstanceOf(BadRequestException);
      expect(manager.query).not.toHaveBeenCalled();
    });

    it('rejects a malformed target id instead of hitting the database', async () => {
      await expect(service.like(ACTOR_ID, 'not-a-uuid')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(manager.query).not.toHaveBeenCalled();
    });
  });

  describe('like() — atomic quota and match creation', () => {
    it('reserves the quota and inserts the like in one transaction', async () => {
      const result = await service.like(ACTOR_ID, TARGET_ID);

      expect(result).toEqual({ liked: true, matched: false });
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);

      const calls = sqlCalls();
      expect(calls.some((sql) => sql.includes('INSERT INTO "likes"'))).toBe(true);
      expect(calls.some((sql) => sql.includes('INSERT INTO "daily_likes"'))).toBe(true);

      // The quota is reserved with a single conditional upsert — no
      // read-then-write race.
      const quotaCall = manager.query.mock.calls.find((c) =>
        (c[0] as string).includes('INSERT INTO "daily_likes"'),
      );
      expect(quotaCall?.[0]).toContain('ON CONFLICT ("userId", date) DO UPDATE');
      // The limit is enforced inside the same statement — no read-then-write.
      expect(quotaCall?.[0]).toContain(
        'WHERE "daily_likes"."likesGiven" + EXCLUDED."likesGiven" <= $5',
      );
    });

    it('serialises concurrent swipes by locking both participants', async () => {
      await service.like(ACTOR_ID, TARGET_ID);
      const lockCall = manager.query.mock.calls.find((c) =>
        (c[0] as string).includes('FOR UPDATE'),
      );
      expect(lockCall).toBeDefined();
      expect(lockCall?.[0]).toContain('ORDER BY "id"');
      expect(lockCall?.[1]).toEqual([ACTOR_ID, TARGET_ID]);
    });

    it('does not consume quota when the like already exists', async () => {
      existingLikeRows = [{ id: 'like-1' }];
      quotaRows = [];

      const result = await service.like(ACTOR_ID, TARGET_ID);

      expect(result).toEqual({ liked: true, matched: false });
      expect(sqlCalls().some((sql) => sql.includes('INSERT INTO "daily_likes"'))).toBe(false);
      expect(sqlCalls().some((sql) => sql.includes('INSERT INTO "likes"'))).toBe(false);
    });

    it('rejects the swipe when the atomic quota reservation is refused', async () => {
      quotaRows = [];
      currentCounterRows = [{ likesGiven: 10, superLikesGiven: 0 }];

      await expect(service.like(ACTOR_ID, TARGET_ID)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.like(ACTOR_ID, TARGET_ID)).rejects.toThrow('10/10');
      expect(sqlCalls().some((sql) => sql.includes('INSERT INTO "likes"'))).toBe(false);
    });

    it('creates the match when both likes exist and reports it once', async () => {
      matchRows = [{ id: 'match-1', conversationId: null }];

      const result = await service.like(ACTOR_ID, TARGET_ID);

      expect(result).toMatchObject({ liked: true, matched: true, matchId: 'match-1' });
      // Side effects are now recorded in the outbox (audit §4.9) and replayed
      // asynchronously — they never block the swipe response.
      expect(outboxService.enqueue).toHaveBeenCalled();
      const enqueued = outboxService.enqueue.mock.calls.flatMap((c) => c[0]);
      expect(enqueued).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event: 'match.created',
            payload: expect.objectContaining({ matchId: 'match-1' }),
          }),
          expect.objectContaining({ event: 'elo.update', payload: { userId: ACTOR_ID } }),
          expect.objectContaining({ event: 'elo.update', payload: { userId: TARGET_ID } }),
          expect.objectContaining({ event: 'deck.refill', payload: { userId: ACTOR_ID } }),
          expect.objectContaining({ event: 'deck.refill', payload: { userId: TARGET_ID } }),
        ]),
      );
      // The inline event emitter / enhancement calls are no longer awaited.
      expect(eventEmitter.emit).not.toHaveBeenCalledWith('match.created', expect.anything());
      expect(enhancementService.updateEloOnMatch).not.toHaveBeenCalled();
    });

    it('writes the match row in canonical order', async () => {
      matchRows = [{ id: 'match-1', conversationId: null }];

      await service.like(TARGET_ID, ACTOR_ID);

      const matchCall = manager.query.mock.calls.find((c) =>
        (c[0] as string).includes('INSERT INTO "matches"'),
      );
      const [, params] = matchCall as [string, any[]];
      expect(params[0]).toBe(ACTOR_ID < TARGET_ID ? ACTOR_ID : TARGET_ID);
      expect(params[1]).toBe(ACTOR_ID < TARGET_ID ? TARGET_ID : ACTOR_ID);
    });

    it('does not create a match when the mutual like is missing', async () => {
      matchRows = [];

      const result = await service.like(ACTOR_ID, TARGET_ID);

      expect(result).toEqual({ liked: true, matched: false });
      expect(outboxService.enqueue).toHaveBeenCalled();
      const enqueued = outboxService.enqueue.mock.calls.flatMap((c) => c[0]);
      expect(enqueued).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event: 'user.liked',
            payload: { likerId: ACTOR_ID, likedId: TARGET_ID },
          }),
          expect.objectContaining({
            event: 'notification.send',
            payload: expect.objectContaining({ userId: TARGET_ID, type: 'new_like' }),
          }),
          expect.objectContaining({
            event: 'behavior.track',
            payload: expect.objectContaining({ action: 'like' }),
          }),
          expect.objectContaining({ event: 'deck.refill', payload: { userId: ACTOR_ID } }),
        ]),
      );
      expect(eventEmitter.emit).not.toHaveBeenCalledWith('match.created', expect.anything());
    });

    it('notifies the target only for a new like', async () => {
      outboxService.enqueue.mockClear();
      await service.like(ACTOR_ID, TARGET_ID);
      const enqueued = outboxService.enqueue.mock.calls.flatMap((c) => c[0]);
      expect(enqueued).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event: 'notification.send',
            payload: expect.objectContaining({ userId: TARGET_ID, type: 'new_like' }),
          }),
        ]),
      );

      outboxService.enqueue.mockClear();
      existingLikeRows = [{ id: 'like-1' }];
      await service.like(ACTOR_ID, TARGET_ID);
      const enqueuedAgain = outboxService.enqueue.mock.calls.flatMap((c) => c[0]);
      expect(enqueuedAgain).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event: 'notification.send',
            payload: expect.objectContaining({ type: 'new_like' }),
          }),
        ]),
      );
    });
  });

  describe('pass()', () => {
    it('rejects a target that does not exist', async () => {
      repos.User.find.mockResolvedValue([makeUser(ACTOR_ID)]);
      await expect(service.pass(ACTOR_ID, TARGET_ID)).rejects.toBeInstanceOf(NotFoundException);
      expect(manager.query).not.toHaveBeenCalled();
    });

    it('rejects a blocked target', async () => {
      repos.Block.findOne.mockResolvedValue({ blockerId: TARGET_ID, blockedId: ACTOR_ID });
      await expect(service.pass(ACTOR_ID, TARGET_ID)).rejects.toBeInstanceOf(ForbiddenException);
      expect(manager.query).not.toHaveBeenCalled();
    });

    it('records a pass idempotently', async () => {
      const result = await service.pass(ACTOR_ID, TARGET_ID);
      expect(result).toEqual({ passed: true });

      const passCall = manager.query.mock.calls.find((c) =>
        (c[0] as string).includes('INSERT INTO "passes"'),
      );
      expect(passCall?.[0]).toContain('ON CONFLICT DO NOTHING');
    });
  });

  describe('superlike()', () => {
    it('rejects a blocked target', async () => {
      repos.Block.findOne.mockResolvedValue({ blockerId: TARGET_ID, blockedId: ACTOR_ID });
      await expect(service.superlike(ACTOR_ID, TARGET_ID)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(manager.query).not.toHaveBeenCalled();
    });

    it('rejects a malformed target id', async () => {
      await expect(service.superlike(ACTOR_ID, 'nope')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('reserves the super like quota and inserts the like', async () => {
      const result = await service.superlike(ACTOR_ID, TARGET_ID);
      expect(result).toEqual({ superLiked: true, matched: false });

      const quotaCall = manager.query.mock.calls.find((c) =>
        (c[0] as string).includes('INSERT INTO "daily_likes"'),
      );
      expect(quotaCall?.[1]?.[2]).toBe(0); // likesGiven delta
      expect(quotaCall?.[1]?.[3]).toBe(1); // superLikesGiven delta

      const likeCall = manager.query.mock.calls.find((c) =>
        (c[0] as string).includes('INSERT INTO "likes"'),
      );
      expect(likeCall?.[0]).toContain('true');
    });

    it('rejects when the super like limit is reached', async () => {
      quotaRows = [];
      currentCounterRows = [{ likesGiven: 0, superLikesGiven: 1 }];

      await expect(service.superlike(ACTOR_ID, TARGET_ID)).rejects.toThrow('1/1');
    });
  });

  describe('getFeed() — distance filter (audit C3 + B5)', () => {
    const ORIGIN = { lat: 6.5244, lng: 3.3792 }; // Lagos

    let qb: ReturnType<typeof qbMock>;

    const distanceClause = () =>
      qb.calls.andWhere.find(([sql]: [string, any?]) => sql.includes('ST_DWithin'));

    beforeEach(() => {
      qb = qbMock([makeUser(TARGET_ID)]);
      repos.User.createQueryBuilder = jest.fn(() => qb);

      // The viewer's own profile (the origin of the radius).
      repos.Profile.findOne.mockResolvedValue(
        makeProfile(ACTOR_ID, { latitude: ORIGIN.lat, longitude: ORIGIN.lng }),
      );
      // The candidate's profile.
      repos.Profile.find.mockResolvedValue([
        makeProfile(TARGET_ID, { latitude: 6.7, longitude: 3.38 }), // ~20 km away
      ]);
    });

    it('enforces the distance preference with an indexed ST_DWithin filter', async () => {
      repos.UserPreference.findOne.mockResolvedValue({
        userId: ACTOR_ID,
        ageMin: 18,
        ageMax: 50,
        maxDistanceKm: 25,
        showMe: 'everyone',
        globalDiscovery: false,
      });

      await service.getFeed(ACTOR_ID);

      const clause = distanceClause();
      expect(clause).toBeDefined();
      expect(clause?.[0]).toContain('ST_DWithin');
      // The radius is handed to the database in metres.
      expect(clause?.[1]).toMatchObject({
        originLat: ORIGIN.lat,
        originLng: ORIGIN.lng,
        radiusMeters: 25_000,
      });
    });

    it('casts nullable age and PostGIS parameters to concrete PostgreSQL types', async () => {
      repos.UserPreference.findOne.mockResolvedValue({
        userId: ACTOR_ID,
        ageMin: 18,
        ageMax: 50,
        maxDistanceKm: 25,
        showMe: 'everyone',
        globalDiscovery: false,
      });

      await service.getFeed(ACTOR_ID);

      const distance = distanceClause();
      const preferences = qb.calls.andWhere.find(([sql]: [string, any?]) =>
        sql.includes('cp."userId" = u.id'),
      );
      expect(distance?.[0]).toContain('CAST(:originLat AS double precision)');
      expect(distance?.[0]).toContain('CAST(:radiusMeters AS double precision)');
      expect(preferences?.[0]).toContain('CAST(:viewerAge AS integer) IS NULL');
    });

    it('joins the profile so the location is available to the filter', async () => {
      repos.UserPreference.findOne.mockResolvedValue({
        userId: ACTOR_ID,
        maxDistanceKm: 25,
        showMe: 'everyone',
      });

      await service.getFeed(ACTOR_ID);

      expect(qb.calls.innerJoin.length).toBeGreaterThan(0);
      const [entity, alias, condition] = qb.calls.innerJoin[0];
      expect(entity).toBe(Profile);
      expect(alias).toBe('p');
      expect(condition).toContain('u.id');
    });

    it('does not filter by distance when the user opted into global discovery', async () => {
      repos.UserPreference.findOne.mockResolvedValue({
        userId: ACTOR_ID,
        maxDistanceKm: 25,
        showMe: 'everyone',
        globalDiscovery: true,
      });

      await service.getFeed(ACTOR_ID);

      expect(distanceClause()).toBeUndefined();
    });

    it('does not filter by distance when the viewer has no location', async () => {
      repos.Profile.findOne.mockResolvedValue(makeProfile(ACTOR_ID));
      repos.UserPreference.findOne.mockResolvedValue({
        userId: ACTOR_ID,
        maxDistanceKm: 25,
        showMe: 'everyone',
      });

      await service.getFeed(ACTOR_ID);

      expect(distanceClause()).toBeUndefined();
    });

    it('measures the radius from the passport location while passport mode is on', async () => {
      repos.UserPreference.findOne.mockResolvedValue({
        userId: ACTOR_ID,
        maxDistanceKm: 25,
        showMe: 'everyone',
        passportEnabled: true,
        passportLatitude: 9.0765,
        passportLongitude: 7.3986,
      });

      await service.getFeed(ACTOR_ID);

      expect(distanceClause()?.[1]).toMatchObject({
        originLat: 9.0765,
        originLng: 7.3986,
      });
    });

    it('orders by distance to the passport using the profile location', async () => {
      repos.UserPreference.findOne.mockResolvedValue({
        userId: ACTOR_ID,
        showMe: 'everyone',
        passportEnabled: true,
        passportLatitude: 9.0765,
        passportLongitude: 7.3986,
      });

      await service.getFeed(ACTOR_ID);

      // The expression is selected under an alias and ordered by that alias:
      // TypeORM resolves a raw ORDER BY expression as `alias.property`, which
      // fails for a function call.
      const [expression, alias] = qb.calls.addSelect[0];
      expect(expression).toContain('ST_Distance');
      // `users` has no latitude/longitude columns — the old query used
      // u.longitude/u.latitude and made every passport feed request fail.
      expect(expression).toContain('p."location"');
      expect(expression).not.toContain('u.longitude');
      expect(expression).not.toContain('u.latitude');
      expect(alias).toBe('passport_distance');
      expect(qb.calls.orderBy[0]?.[0]).toBe('passport_distance');
      expect(qb.calls.orderBy[0]?.[1]).toBe('ASC');
    });

    it('returns a coarse distance bucket and never the exact coordinates', async () => {
      repos.UserPreference.findOne.mockResolvedValue({
        userId: ACTOR_ID,
        maxDistanceKm: 50,
        showMe: 'everyone',
      });

      const result = await service.getFeed(ACTOR_ID);

      expect(result.candidates).toHaveLength(1);
      const profile = result.candidates[0].profile;
      expect(profile?.distance).toBe('10-25 km');
      expect(profile).not.toHaveProperty('latitude');
      expect(profile).not.toHaveProperty('longitude');
    });
  });

  describe('getFeed() — cold-start newbie boost + radius fallback (audit §4.10)', () => {
    const ORIGIN = { lat: 6.5244, lng: 3.3792 };

    let qb: ReturnType<typeof qbMock>;

    beforeEach(() => {
      qb = qbMock([]);
      repos.User.createQueryBuilder = jest.fn(() => qb);
      repos.Profile.findOne.mockResolvedValue(
        makeProfile(ACTOR_ID, {
          latitude: ORIGIN.lat,
          longitude: ORIGIN.lng,
          country: 'NG',
        }),
      );
      repos.UserPreference.findOne.mockResolvedValue({
        userId: ACTOR_ID,
        ageMin: 18,
        ageMax: 50,
        maxDistanceKm: 25,
        showMe: 'everyone',
        globalDiscovery: false,
      });
    });

    it('marks expandSearch when no candidates exist after all radius stages', async () => {
      qb.getMany = jest.fn(async () => []);

      const result = await service.getFeed(ACTOR_ID);

      expect(result.candidates).toEqual([]);
      expect(result.meta.expandSearch).toBe(true);
    });

    it('expands the radius to 1.5× when the first stage is short', async () => {
      // Stage 1 (normal radius): empty → triggers the wider stage.
      // Stage 2 (1.5× radius): returns the candidate.
      qb.getMany.mockResolvedValueOnce([]).mockResolvedValue([makeUser(TARGET_ID)]);

      await service.getFeed(ACTOR_ID);

      const radiusClauses = qb.calls.andWhere.filter(([sql]: [string]) =>
        sql.includes('ST_DWithin'),
      );
      expect(radiusClauses.length).toBeGreaterThanOrEqual(1);
      // The widened stage uses RADIUS_EXPAND × radiusKm = 1.5 × 25 km = 37 500 m.
      expect(radiusClauses[radiusClauses.length - 1]?.[1]).toMatchObject({
        radiusMeters: 37_500,
      });
    });

    it('boosts newbie candidates above non-newbies with equal scores', async () => {
      const newbie = makeUser('newbie-id-1', {
        createdAt: new Date(), // within NEWBIE_DAYS
      });
      const veteran = makeUser('veteran-id-1', {
        createdAt: new Date('2010-01-01T00:00:00.000Z'), // well outside NEWBIE_DAYS
      });
      qb.getMany = jest.fn(async () => [newbie, veteran]);
      repos.Profile.find.mockResolvedValue([
        makeProfile('newbie-id-1'),
        makeProfile('veteran-id-1'),
      ]);

      const result = await service.getFeed(ACTOR_ID);

      expect(result.candidates.map((c) => c.user.id)).toEqual(['newbie-id-1', 'veteran-id-1']);
    });
  });

  describe('getFeed() — anti-joins instead of in-memory exclusion sets (audit B1 + B2)', () => {
    let qb: ReturnType<typeof qbMock>;

    const allSql = () =>
      [
        ...qb.calls.where.map(([sql]: [string, any?]) => sql),
        ...qb.calls.andWhere.map(([sql]: [string, any?]) => sql),
      ].join('\n');

    const whereClause = (needle: string) =>
      [...qb.calls.where, ...qb.calls.andWhere].find(([sql]: [string, any?]) =>
        sql.includes(needle),
      );

    beforeEach(() => {
      qb = qbMock([makeUser(TARGET_ID)]);
      repos.User.createQueryBuilder = jest.fn(() => qb);
      repos.Profile.findOne.mockResolvedValue(makeProfile(ACTOR_ID));
      repos.Profile.find.mockResolvedValue([makeProfile(TARGET_ID)]);
      repos.UserPreference.findOne.mockResolvedValue({
        userId: ACTOR_ID,
        ageMin: 18,
        ageMax: 50,
        maxDistanceKm: 50,
        showMe: 'everyone',
      });
    });

    it('never loads the exclusion sets into memory', async () => {
      await service.getFeed(ACTOR_ID);

      // The old implementation loaded every like, pass and block of the
      // viewer with an unbounded find() and spliced them into a NOT IN list.
      expect(repos.Like.find).not.toHaveBeenCalled();
      expect(repos.Pass.find).not.toHaveBeenCalled();
      expect(repos.Block.find).not.toHaveBeenCalled();
      expect(allSql()).not.toContain('NOT IN');
      expect(allSql()).not.toContain('excludeIds');
    });

    it('excludes liked, passed and blocked users with indexed NOT EXISTS probes', async () => {
      await service.getFeed(ACTOR_ID);

      const liked = whereClause('NOT EXISTS')!;
      expect(liked).toBeDefined();

      const sql = allSql();
      // Likes the viewer already gave.
      expect(sql).toContain(
        'NOT EXISTS (SELECT 1 FROM "likes" l WHERE l."userId" = :selfId AND l."likedUserId" = u.id)',
      );
      // Users the viewer already passed.
      expect(sql).toContain(
        'NOT EXISTS (SELECT 1 FROM "passes" ps WHERE ps."userId" = :selfId AND ps."passedUserId" = u.id)',
      );
      // Users the viewer blocked.
      expect(sql).toContain(
        'NOT EXISTS (SELECT 1 FROM "blocks" b WHERE b."blockerId" = :selfId AND b."blockedId" = u.id)',
      );
      // Users who blocked the viewer.
      expect(sql).toContain(
        'NOT EXISTS (SELECT 1 FROM "blocks" b2 WHERE b2."blockedId" = :selfId AND b2."blockerId" = u.id)',
      );
      // The viewer is never their own candidate.
      expect(sql).toContain('u.id <> :selfId');
    });

    it('never builds an IN list of user ids', async () => {
      repos.UserPreference.findOne.mockResolvedValue({
        userId: ACTOR_ID,
        showMe: 'everyone',
        showVerifiedOnly: true,
        showProfilesWithPhotosOnly: true,
        relationshipGoal: 'long_term',
      });
      repos.Subscription.findOne.mockResolvedValue({
        userId: ACTOR_ID,
        status: 'active',
        plan: { name: 'gold', dailyLikes: 50, dailySuperLikes: 5 },
      });

      await service.getFeed(ACTOR_ID);

      const sql = allSql();
      // The three full-table loads are gone: verified, relationship goal and
      // "has photos" are now predicates on the already-joined profile row.
      expect(sql).not.toContain('IN (:');
      expect(sql).toContain('p."verified" = :verified');
      expect(sql).toContain('p."relationshipGoal" = :relationshipGoal');
      expect(sql).toContain('EXISTS (SELECT 1 FROM "photos" ph WHERE ph."profileId" = p.id)');
      // ...and the full-table loads themselves are never executed.
      expect(repos.Profile.find).not.toHaveBeenCalledWith(
        expect.objectContaining({ where: { verified: true } }),
      );
    });

    it('orders the feed deterministically so pagination cannot repeat or skip users', async () => {
      await service.getFeed(ACTOR_ID);

      // Without an ORDER BY, LIMIT/OFFSET walked an arbitrary order.
      expect(qb.calls.orderBy.length + qb.calls.addOrderBy.length).toBeGreaterThan(0);
      const orders = [...qb.calls.orderBy, ...qb.calls.addOrderBy].map(([sql, dir]) => [sql, dir]);
      expect(orders.some(([sql, dir]) => sql.includes('dateOfBirth') && dir === 'DESC')).toBe(true);
    });

    it('scopes the boost lookup to the current page instead of scanning every boost', async () => {
      repos.Boost.findOne.mockResolvedValue({ userId: ACTOR_ID, isActive: true });
      repos.Boost.find.mockResolvedValue([{ userId: TARGET_ID }]);

      await service.getFeed(ACTOR_ID);

      const boostCall = repos.Boost.find.mock.calls[0]?.[0];
      expect(boostCall?.where?.userId).toBeDefined();
      // The old query filtered on isActive/expiresAt only — every active boost
      // on the platform was loaded to test the membership of 20 ids.
      expect(JSON.stringify(boostCall?.where)).toContain(TARGET_ID);
    });
  });

  describe('getFeed() — the Redis deck cache (audit B4 + §4.8)', () => {
    let qb: ReturnType<typeof qbMock>;

    const allSql = () =>
      [
        ...qb.calls.where.map(([sql]: [string, any?]) => sql),
        ...qb.calls.andWhere.map(([sql]: [string, any?]) => sql),
      ].join('\n');

    beforeEach(() => {
      qb = qbMock([makeUser(TARGET_ID)]);
      repos.User.createQueryBuilder = jest.fn(() => qb);
      repos.Profile.findOne.mockResolvedValue(makeProfile(ACTOR_ID));
      repos.Profile.find.mockResolvedValue([makeProfile(TARGET_ID)]);
      repos.UserPreference.findOne.mockResolvedValue({
        userId: ACTOR_ID,
        ageMin: 18,
        ageMax: 50,
        maxDistanceKm: 50,
        showMe: 'everyone',
      });
      deckCache.enabled = true;
    });

    it('falls back to the database when Redis is not configured', async () => {
      deckCache.enabled = false;

      await service.getFeed(ACTOR_ID);

      expect(deckCache.getWindow).not.toHaveBeenCalled();
      expect(deckCache.replaceDeck).not.toHaveBeenCalled();
      // The database path is the original implementation.
      expect(qb.skip).toHaveBeenCalledWith(0);
      expect(qb.take).toHaveBeenCalledWith(20);
    });

    it('serves the deck without scoring the candidates again', async () => {
      deckCache.getWindow.mockResolvedValue({
        ids: [TARGET_ID],
        payloads: new Map([
          [TARGET_ID, { compatibility: { overallScore: 0.9, breakdown: {} }, overallScore: 0.95 }],
        ]),
      });

      const result = await service.getFeed(ACTOR_ID);

      // The compatibility engine is the expensive part of the feed (~12
      // queries per candidate). A cached payload means it is not called.
      expect(compatibilityEngine.score).not.toHaveBeenCalled();
      expect(enhancementService.calculateOverallScore).not.toHaveBeenCalled();

      expect(result.candidates).toHaveLength(1);
      expect(result.candidates[0].overallScore).toBe(0.95);
      expect((result.candidates[0].compatibility as any).overallScore).toBe(0.9);
    });

    it('scores only the candidates whose payload is not cached', async () => {
      deckCache.getWindow.mockResolvedValue({
        ids: [TARGET_ID],
        payloads: new Map(),
      });

      await service.getFeed(ACTOR_ID);

      expect(compatibilityEngine.score).toHaveBeenCalledTimes(1);
      expect(compatibilityEngine.score).toHaveBeenCalledWith(ACTOR_ID, TARGET_ID);
      // ...and the freshly computed score is written back to the cache.
      expect(deckCache.setPayloads).toHaveBeenCalled();
    });

    it('re-validates every cached candidate against the database (stale-queue guard)', async () => {
      deckCache.getWindow.mockResolvedValue({
        ids: [TARGET_ID, STRANGER_ID],
        payloads: new Map(),
      });
      // The guard query only sees the target — the stranger is no longer
      // visible (blocked, swiped, deactivated, ...).
      qb.getMany = jest.fn(async () => [makeUser(TARGET_ID)]);

      const result = await service.getFeed(ACTOR_ID);

      // The invisible candidate is dropped from the deck ...
      expect(deckCache.removeCandidates).toHaveBeenCalledWith(ACTOR_ID, [STRANGER_ID]);
      // ... and is not served.
      expect(result.candidates.map((c: any) => c.user.id)).toEqual([TARGET_ID]);
    });

    it('runs the guard with exactly the same filters as the candidate query', async () => {
      deckCache.getWindow.mockResolvedValue({
        ids: [TARGET_ID],
        payloads: new Map(),
      });

      await service.getFeed(ACTOR_ID);

      const sql = allSql();
      // The guard uses the same anti-joins, the same account-state filter
      // and the same age window as the candidate query.
      expect(sql).toContain(
        'NOT EXISTS (SELECT 1 FROM "likes" l WHERE l."userId" = :selfId AND l."likedUserId" = u.id)',
      );
      expect(sql).toContain(
        'NOT EXISTS (SELECT 1 FROM "blocks" b2 WHERE b2."blockedId" = :selfId AND b2."blockerId" = u.id)',
      );
      expect(sql).toContain('u.status = :status');
      expect(sql).toContain('u.id IN (:...candidateIds)');
    });

    it('falls back to the database when the deck is cold and refills off-path', async () => {
      deckCache.getWindow.mockResolvedValueOnce({ ids: [], payloads: new Map() });
      qb.getMany = jest.fn(async () => [makeUser(TARGET_ID)]);

      const result = await service.getFeed(ACTOR_ID);

      // Answers from the database path (deck was cold, nothing cached to serve).
      expect(result.candidates.map((c: any) => c.user.id)).toEqual([TARGET_ID]);

      // The cold-deck refill fires in the background (off the request path,
      // audit §4.9) — it must not block this response.
      await Promise.resolve();
      await Promise.resolve();
      expect(deckCache.replaceDeck).toHaveBeenCalledWith(ACTOR_ID, expect.any(Array));
    });

    it('never caches more than the deck size', async () => {
      // Exercise refillDeck directly: it must ask for a bounded window, not
      // the whole table, so a refill never drags on forever.
      const ctx = { userId: ACTOR_ID } as any;
      (service as any).buildCandidateQuery = jest.fn(() => qb);
      qb.skip.mockReturnValue(qb);
      qb.take.mockReturnValue(qb);
      qb.getMany = jest.fn(async () => [makeUser(TARGET_ID)]);

      await (service as any).refillDeck(ctx);

      expect(qb.take).toHaveBeenCalledWith(DeckCacheService.DECK_SIZE);
      expect(deckCache.replaceDeck).toHaveBeenCalledWith(ACTOR_ID, [TARGET_ID]);
    });

    it('removes the swiped candidate from the viewer deck', async () => {
      await service.like(ACTOR_ID, TARGET_ID);
      expect(deckCache.removeCandidate).toHaveBeenCalledWith(ACTOR_ID, TARGET_ID);

      await service.pass(ACTOR_ID, TARGET_ID);
      expect(deckCache.removeCandidate).toHaveBeenCalledWith(ACTOR_ID, TARGET_ID);

      await service.superlike(ACTOR_ID, TARGET_ID);
      expect(deckCache.removeCandidate).toHaveBeenCalledWith(ACTOR_ID, TARGET_ID);
    });

    it('invalidates both decks when a match is ended', async () => {
      repos.Match.findOne.mockResolvedValue({
        id: 'match-1',
        user1Id: ACTOR_ID,
        user2Id: TARGET_ID,
      });

      await service.unmatch(ACTOR_ID, 'match-1');

      expect(deckCache.invalidatePair).toHaveBeenCalledWith(ACTOR_ID, TARGET_ID);
    });

    it('emits match.unmatch so both devices can purge the thread (audit H4)', async () => {
      repos.Match.findOne.mockResolvedValue({
        id: 'match-1',
        user1Id: ACTOR_ID,
        user2Id: TARGET_ID,
        conversationId: 'conversation-1',
      });

      await service.unmatch(ACTOR_ID, 'match-1');

      expect(eventEmitter.emit).toHaveBeenCalledWith('match.unmatch', {
        matchId: 'match-1',
        userId: ACTOR_ID,
        user1Id: ACTOR_ID,
        user2Id: TARGET_ID,
        conversationId: 'conversation-1',
      });
    });

    it('drops the deck when a swipe is undone', async () => {
      repos.Like.findOne.mockResolvedValue({
        id: 'like-1',
        userId: ACTOR_ID,
        likedUserId: TARGET_ID,
        createdAt: new Date('2026-01-01'),
        isSuperLike: false,
      });
      repos.Pass.findOne.mockResolvedValue(null);

      await service.undo(ACTOR_ID);

      expect(deckCache.invalidate).toHaveBeenCalledWith(ACTOR_ID);
    });
  });

  describe('deleteMoment()', () => {
    it('deletes moment views before soft deleting the moment', async () => {
      const momentId = 'moment-1';
      const deletionOrder: string[] = [];
      repos.Moment.findOne.mockResolvedValue({ id: momentId, userId: ACTOR_ID });
      repos.MomentView.delete = jest.fn(async () => {
        deletionOrder.push('views');
        return { affected: 1 };
      });
      repos.Moment.softDelete = jest.fn(async () => {
        deletionOrder.push('moment');
        return { affected: 1 };
      });

      await expect(service.deleteMoment(ACTOR_ID, momentId)).resolves.toEqual({ deleted: true });

      expect(repos.MomentView.delete).toHaveBeenCalledWith({ momentId });
      expect(deletionOrder).toEqual(['views', 'moment']);
    });

    describe('createMoment()', () => {
      it('pushes a newly created moment to active matches once each', async () => {
        repos.Match.find.mockResolvedValue([
          { user1Id: ACTOR_ID, user2Id: TARGET_ID },
          { user1Id: STRANGER_ID, user2Id: ACTOR_ID },
          { user1Id: ACTOR_ID, user2Id: TARGET_ID },
        ]);

        const savedMoment = await service.createMoment(ACTOR_ID, 'https://cdn.example/moment.jpg');

        expect(savedMoment.id).toBe('generated-id');
        expect(eventEmitter.emit).toHaveBeenCalledWith(MOMENT_EVENTS.CREATED, {
          momentId: 'generated-id',
          userId: ACTOR_ID,
          recipientIds: [TARGET_ID, STRANGER_ID],
        });
      });
    });
  });
});
