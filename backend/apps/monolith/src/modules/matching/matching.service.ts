import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { InjectRepository, InjectDataSource } from '@nestjs/typeorm';
import { Repository, In, MoreThan, LessThan, IsNull, DataSource, EntityManager } from 'typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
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
  Outbox,
  UserStatus,
} from '@app/common/entities';
import { MATCH_EVENTS, MOMENT_EVENTS } from '@app/common/constants';
import { OutboxService } from './outbox.service';
import {
  redactProfile,
  redactUserSummary,
  distanceBucket,
  haversineDistanceKm,
  RedactedProfile,
  RedactedUserSummary,
} from '@app/common/privacy';
import { MatchmakingEngine } from './ai/matchmaking.engine';
import { CompatibilityEngine, CompatibilityResult } from './ai/compatibility.engine';
import { ScamDetector } from './ai/scam.detector';
import { IcebreakerGenerator } from './ai/icebreaker.generator';
import { CandidateGenerator } from './ai/candidate.generator';
import { ToxicityDetector } from './ai/toxicity.detector';
import { FakeProfileDetector } from './ai/fake-profile.detector';
import { MatchingEnhancementService } from './matching-enhancement.service';
import { DeckCacheService, DeckPayload } from './deck-cache.service';

/**
 * Account states that must not be able to act on the platform, and whose
 * profiles must not be reachable.
 *
 * `PENDING_VERIFICATION` is deliberately excluded: registration creates the
 * account in that state and only the email OTP promotes it to `ACTIVE`, so
 * treating it as restricted would lock out legitimately registered accounts
 * that have not completed verification yet.
 */
const RESTRICTED_STATUSES = new Set<UserStatus>([
  UserStatus.SUSPENDED,
  UserStatus.BANNED,
  UserStatus.DEACTIVATED,
]);

/**
 * Fix #10 (§4.10) — cold-start newbie boost + radius fallback.
 *
 * NEWBIE_DAYS   — an account created within this window is a "newbie" whose
 *                 profile gets a visibility boost so it receives early likes.
 * NEWBIE_BOOST  — points added to a newbie candidate's blended score.
 * RADIUS_EXPAND — first radius-expansion multiplier (1× → 1.5× → country).
 */
const NEWBIE_DAYS = 7;
const NEWBIE_BOOST = 0.2;
const RADIUS_EXPAND = 1.5;

function isNewbieUser(user: { createdAt?: Date | null } | null): boolean {
  if (!user?.createdAt) return false;
  const ageDays = (Date.now() - new Date(user.createdAt).getTime()) / (1000 * 60 * 60 * 24);
  return ageDays >= 0 && ageDays <= NEWBIE_DAYS;
}

/**
 * Everything the feed needs that does not depend on the requested page.
 *
 * The deck path and the database path share this, so a cached deck is always
 * filtered by exactly the same rules as a freshly computed one.
 */
export interface FeedContext {
  userId: string;
  pref: UserPreference | null;
  myProfile: Profile | null;
  /** Viewer's gender, for two-way preference filtering (§4.6). */
  viewerGender: string | null;
  /** Viewer's age in years, for two-way preference filtering (§4.6). */
  viewerAge: number | null;
  /** Viewer's country, for country-wide radius fallback (§4.10). */
  viewerCountry: string | null;
  /** The viewer is a newbie (account created within NEWBIE_DAYS). */
  isNewbie: boolean;
  /** Radius multiplier: `1` normal, `RADIUS_EXPAND` first fallback, `null` country-wide. */
  radiusMultiplier: number | null;
  distanceOrigin: { lat: number; lng: number } | null;
  radiusKm: number;
  applyDistanceFilter: boolean;
  isPremium: boolean;
  maxDobStr: string;
  minDobStr: string;
  activeBoost: Boost | null;
}

/** A feed candidate before it has been scored. */
export interface FeedCandidate {
  user: RedactedUserSummary;
  profile: RedactedProfile | null;
  compatibility?: CompatibilityResult;
  overallScore?: number;
}

@Injectable()
export class MatchingService {
  private readonly logger = new Logger(MatchingService.name);

  constructor(
    @InjectRepository(User) private userRepo: Repository<User>,
    @InjectRepository(Profile) private profileRepo: Repository<Profile>,
    @InjectRepository(Like) private likeRepo: Repository<Like>,
    @InjectRepository(Pass) private passRepo: Repository<Pass>,
    @InjectRepository(Match) private matchRepo: Repository<Match>,
    @InjectRepository(DailyLike) private dailyLikeRepo: Repository<DailyLike>,
    @InjectRepository(Photo) private photoRepo: Repository<Photo>,
    @InjectRepository(UserPreference) private prefRepo: Repository<UserPreference>,
    @InjectRepository(Block) private blockRepo: Repository<Block>,
    @InjectRepository(Interest) private interestRepo: Repository<Interest>,
    @InjectRepository(ProfileInterest) private profileInterestRepo: Repository<ProfileInterest>,
    @InjectRepository(Boost) private boostRepo: Repository<Boost>,
    @InjectRepository(PhotoLike) private photoLikeRepo: Repository<PhotoLike>,
    @InjectRepository(Moment) private momentRepo: Repository<Moment>,
    @InjectRepository(MomentView) private momentViewRepo: Repository<MomentView>,
    @InjectRepository(ProfileView) private profileViewRepo: Repository<ProfileView>,
    @InjectRepository(Plan) private planRepo: Repository<Plan>,
    @InjectRepository(Subscription) private subscriptionRepo: Repository<Subscription>,
    @InjectRepository(Notification) private notifRepo: Repository<Notification>,
    @InjectDataSource() private dataSource: DataSource,
    private readonly eventEmitter: EventEmitter2,
    private readonly outboxService: OutboxService,
    private readonly matchmakingEngine: MatchmakingEngine,
    private readonly compatibilityEngine: CompatibilityEngine,
    private readonly scamDetector: ScamDetector,
    private readonly icebreakerGenerator: IcebreakerGenerator,
    private readonly candidateGenerator: CandidateGenerator,
    private readonly toxicityDetector: ToxicityDetector,
    private readonly fakeProfileDetector: FakeProfileDetector,
    private readonly enhancementService: MatchingEnhancementService,
    private readonly deckCache: DeckCacheService,
  ) {}

  private validateUserId(userId: string) {
    if (
      !userId ||
      userId === '' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)
    ) {
      throw new BadRequestException('Valid user ID is required');
    }
  }

  /**
   * Validate the target of a swipe (like / pass / super like) before any row
   * is written.
   *
   * Without this check any caller could `POST /matching/like/<any-id>` and
   * create likes/passes for users who blocked them, who are suspended or
   * deleted, or who do not exist at all — orphan rows, notification spam and a
   * direct-API way around the product's visibility rules (audit C5).
   *
   * Discovery preferences (age range, gender, "verified only", …) are
   * deliberately NOT enforced here: they are discovery filters, not access
   * control, and rejecting them would break the legitimate
   * "search a person -> open their profile -> like them" flow. Two-way
   * preference filtering is handled separately (audit item #9).
   */
  private async validateSwipeTarget(actorId: string, targetId: string): Promise<void> {
    this.validateUserId(actorId);
    this.validateUserId(targetId);

    if (actorId === targetId) {
      throw new BadRequestException('Cannot interact with yourself');
    }

    // One round trip for both parties.
    const users = await this.userRepo.find({ where: { id: In([actorId, targetId]) } });
    const actor = users.find((u) => u.id === actorId);
    const target = users.find((u) => u.id === targetId);

    if (!actor) throw new NotFoundException('User not found');
    if (!target) throw new NotFoundException('This user no longer exists');

    // A restricted account cannot act on the platform.
    if (RESTRICTED_STATUSES.has(actor.status)) {
      throw new ForbiddenException('Your account is not active');
    }

    // The target must still be reachable.
    if (RESTRICTED_STATUSES.has(target.status)) {
      throw new ForbiddenException('This profile is not available');
    }

    // A block in either direction ends all interaction — in particular you
    // cannot like or pass someone who blocked you.
    const block = await this.blockRepo.findOne({
      where: [
        { blockerId: actorId, blockedId: targetId },
        { blockerId: targetId, blockedId: actorId },
      ],
    });
    if (block) {
      throw new ForbiddenException('You cannot interact with this user');
    }

    // There has to be an active profile to swipe on.
    const profile = await this.profileRepo.findOne({ where: { userId: targetId } });
    if (!profile || !profile.isActive) {
      throw new NotFoundException('This profile is not available');
    }
  }

  async getUserPlanInfo(userId: string) {
    const subscription = await this.subscriptionRepo.findOne({
      where: { userId, status: 'active' },
      relations: ['plan'],
    });
    const plan = subscription?.plan;
    const dailyLikesLimit = plan?.dailyLikes ?? 10;
    const dailySuperLikesLimit = plan?.dailySuperLikes ?? 1;

    const today = new Date().toISOString().split('T')[0];
    const dailyLike = await this.dailyLikeRepo.findOne({ where: { userId, date: today as any } });

    return {
      planId: plan?.name || 'free',
      planName: plan?.displayName || 'Free',
      dailyLikes: dailyLike?.likesGiven ?? 0,
      dailyLikesLimit,
      dailySuperLikes: dailyLike?.superLikesGiven ?? 0,
      dailySuperLikesLimit,
      isPremium: !!subscription && subscription.status === 'active' && plan?.name !== 'free',
      hasBoost: !!(await this.boostRepo.findOne({
        where: { userId, isActive: true, expiresAt: MoreThan(new Date()) },
      })),
      hasIncognito: !!(await this.userRepo.findOne({ where: { id: userId, incognitoMode: true } })),
    };
  }

  /**
   * The feed.
   *
   * Two paths, one set of rules:
   *
   *  - **Deck path** (audit B4 + §4.8) — when Redis is configured the feed is
   *    served from a per-user ranked deck. The expensive part of the feed is
   *    the compatibility scoring: ~12 queries per candidate, measured at
   *    ~3.4 s per candidate against the remote Postgres. The deck stores the
   *    candidate order *and* the computed score, so a candidate is scored
   *    ONCE instead of once per request.
   *  - **Database path** — the original implementation, unchanged. It is the
   *    fallback whenever Redis is not configured, is unreachable, or the deck
   *    cannot answer the request.
   *
   * Both paths run through the same query builder, so a cached candidate can
   * never be visible under rules that a fresh query would have rejected.
   */
  async getFeed(userId: string, page = 1, limit = 20) {
    this.validateUserId(userId);
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const baseCtx = await this.resolveFeedContext(userId);

    if (this.deckCache.enabled) {
      const served = await this.serveFromDeck(baseCtx, page, limit);
      if (served) return served;
    }

    return await this.serveWithRadiusFallback(baseCtx, page, limit);
  }

  /**
   * Serve a feed page with radius fallback (§4.10).
   *
   * Stages: normal radius (1×) → expanded radius (RADIUS_EXPAND×) →
   * country-wide. Each wider stage only runs when the previous one returned
   * fewer candidates than requested, so a user in a sparse area still gets a
   * full page instead of a dead end. When every stage is exhausted and nothing
   * is found, `meta.expandSearch` is set so the client can offer an
   * "expand search" action.
   *
   * Only page 1 triggers the wider stages; deeper pages use a single query so
   * pagination stays stable.
   */
  private async serveWithRadiusFallback(
    ctx: FeedContext,
    page: number,
    limit: number,
  ): Promise<{
    candidates: FeedCandidate[];
    meta: { page: number; limit: number; hasMore: boolean; expandSearch: boolean };
  }> {
    const stages: Array<number | null> = page === 1 ? [1, RADIUS_EXPAND, null] : [1];

    const allCandidates: FeedCandidate[] = [];
    const seenIds = new Set<string>();
    let expandSearch = false;

    for (const multiplier of stages) {
      if (allCandidates.length >= limit) break;

      const stageCtx = {
        ...ctx,
        radiusMultiplier: multiplier,
        applyDistanceFilter: multiplier != null ? ctx.applyDistanceFilter : false,
      };

      const remaining = limit - allCandidates.length;
      const { candidates } = await this.serveFromDatabase(stageCtx, page, remaining);

      // De-duplicate across radius stages in application code (a candidate
      // inside the normal radius is also inside the 1.5× radius). This keeps
      // the SQL free of unbounded `NOT IN` lists (audit B1).
      for (const c of candidates) {
        if (!seenIds.has(c.user.id) && allCandidates.length < limit) {
          seenIds.add(c.user.id);
          allCandidates.push(c);
        }
      }

      if (candidates.length === 0) continue; // try a wider stage
      if (allCandidates.length >= limit) break;
    }

    if (allCandidates.length === 0) expandSearch = true;

    return {
      candidates: allCandidates.slice(0, limit),
      meta: {
        page,
        limit,
        hasMore: allCandidates.length >= limit,
        expandSearch,
      },
    };
  }

  /**
   * Serve a page straight from the database.
   *
   * `excludeIds` (candidates already handed out by an earlier radius stage)
   * are skipped so the multi-stage fallback never repeats a profile.
   */
  private async serveFromDatabase(
    ctx: FeedContext,
    page: number,
    limit: number,
  ): Promise<{
    candidates: FeedCandidate[];
    myInterestIds: Set<string>;
    newbieCandidateIds: Set<string>;
  }> {
    const users = await this.buildCandidateQuery(ctx)
      .skip((page - 1) * limit)
      .take(limit)
      .getMany();

    const { candidates, myInterestIds } = await this.hydrateCandidates(ctx, users);
    const newbieCandidateIds = new Set(users.filter((u) => isNewbieUser(u)).map((u) => u.id));
    const enriched = await this.scoreCandidates(ctx.userId, candidates);
    const ranked = await this.rankCandidates(ctx, enriched, myInterestIds, newbieCandidateIds);

    return { candidates: ranked, myInterestIds, newbieCandidateIds };
  }

  /**
   * Resolve everything the feed needs that does not depend on the page.
   *
   * The deck path and the database path share this, so a cached deck is
   * always filtered by exactly the same rules as a freshly computed one.
   */
  private async resolveFeedContext(userId: string): Promise<FeedContext> {
    const pref = await this.prefRepo.findOne({ where: { userId } });
    const ageMin = pref?.ageMin ?? 18;
    const ageMax = pref?.ageMax ?? 50;
    const now = new Date();
    const maxDobStr = `${now.getFullYear() - ageMin}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const minDobStr = `${now.getFullYear() - ageMax - 1}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    // ---------------------------------------------------------------------
    // Distance origin (audit C3 + B5)
    //
    // The radius is measured from where the user is browsing from: the
    // passport location while passport mode is on, otherwise their own
    // profile location. `globalDiscovery` is the explicit opt-out ("show me
    // everyone"), so no radius is applied for those users.
    // ---------------------------------------------------------------------
    const myProfile = await this.profileRepo.findOne({ where: { userId } });

    // Viewer's own gender and age, needed for two-way preference filtering
    // (§4.6): a candidate's discovery prefs must also admit the viewer.
    const viewer = await this.userRepo.findOne({
      where: { id: userId },
      select: ['id', 'gender', 'dateOfBirth', 'createdAt'],
    });
    const viewerGender = viewer?.gender ?? null;
    const viewerAge = viewer?.dateOfBirth
      ? Math.floor(
          (Date.now() - new Date(viewer.dateOfBirth).getTime()) / (365.25 * 24 * 60 * 60 * 1000),
        )
      : null;
    // Viewer is a newbie (account created within NEWBIE_DAYS) — newbie
    // candidates get a visibility boost in the feed (§4.10 cold start).
    const viewerIsNewbie = isNewbieUser(viewer);
    const viewerCountry = myProfile?.country ?? null;

    const passportOrigin =
      pref?.passportEnabled && pref.passportLatitude != null && pref.passportLongitude != null
        ? { lat: Number(pref.passportLatitude), lng: Number(pref.passportLongitude) }
        : null;

    const profileOrigin =
      myProfile?.latitude != null && myProfile?.longitude != null
        ? { lat: Number(myProfile.latitude), lng: Number(myProfile.longitude) }
        : null;

    const distanceOrigin = passportOrigin ?? profileOrigin;
    const radiusKm = Number(pref?.maxDistanceKm ?? 50);
    const applyDistanceFilter =
      !!distanceOrigin && !pref?.globalDiscovery && Number.isFinite(radiusKm) && radiusKm > 0;

    const sub = await this.subscriptionRepo.findOne({
      where: { userId, status: 'active' },
      relations: ['plan'],
    });
    const isPremium = !!sub && sub.plan?.name !== 'free';

    const activeBoost = await this.boostRepo.findOne({
      where: { userId, isActive: true, expiresAt: MoreThan(now) },
    });

    return {
      userId,
      pref,
      myProfile,
      viewerGender,
      viewerAge,
      viewerCountry,
      isNewbie: viewerIsNewbie,
      radiusMultiplier: 1,
      distanceOrigin,
      radiusKm,
      applyDistanceFilter,
      isPremium,
      maxDobStr,
      minDobStr,
      activeBoost,
    };
  }

  /**
   * The candidate query.
   *
   * Every hard filter lives here — age range, gender, distance, block/like/
   * pass exclusions, account state and the premium-only filters. It has
   * three callers:
   *
   *  - the database path (the whole candidate set),
   *  - the deck refill (the same query over a larger window),
   *  - the stale-queue guard (the same query, restricted to the ids that are
   *    already in the deck).
   *
   * Because all three go through this one builder, a cached candidate can
   * never be visible under rules that a fresh query would have rejected.
   */
  private buildCandidateQuery(
    ctx: FeedContext,
    opts: { ids?: string[]; excludeIds?: string[]; order?: boolean } = {},
  ) {
    const { userId, pref } = ctx;

    let qb = this.userRepo
      .createQueryBuilder('u')
      // Every feed candidate needs a profile row (it carries the location,
      // photos and interests), so join it up front instead of loading users
      // first and discarding them in JS.
      .innerJoin(Profile, 'p', 'p."userId" = u.id AND p."isActive" = true')
      .where('u.id <> :selfId', { selfId: userId })
      // Anti-joins instead of `NOT IN (:...excludeIds)` (audit B1).
      //
      // Each probe is a correlated NOT EXISTS that the planner can satisfy
      // with a single index lookup:
      //   likes  → IDX_likes_user_liked  (userId, likedUserId)
      //   passes → IDX_passes_user_passed (userId, passedUserId)
      //   blocks → IDX_blocks_users (blockerId, blockedId) and
      //            IDX_blocks_blocked (blockedId)
      //
      // The two block directions are separate NOT EXISTS probes on purpose:
      // one OR-condition would force a BitmapOr over both indexes and is
      // much less predictable than two single-index lookups.
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM "likes" l WHERE l."userId" = :selfId AND l."likedUserId" = u.id)',
        { selfId: userId },
      )
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM "passes" ps WHERE ps."userId" = :selfId AND ps."passedUserId" = u.id)',
        { selfId: userId },
      )
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM "blocks" b WHERE b."blockerId" = :selfId AND b."blockedId" = u.id)',
        { selfId: userId },
      )
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM "blocks" b2 WHERE b2."blockedId" = :selfId AND b2."blockerId" = u.id)',
        { selfId: userId },
      )
      .andWhere('u.status = :status', { status: 'active' })
      .andWhere('u.dateOfBirth <= :maxDob', { maxDob: ctx.maxDobStr })
      .andWhere('u.dateOfBirth >= :minDob', { minDob: ctx.minDobStr })
      .andWhere('u.incognitoMode = :incognito', { incognito: false });

    // The stale-queue guard: the very same query, restricted to the
    // candidates that are already in the deck.
    if (opts.ids?.length) {
      qb = qb.andWhere('u.id IN (:...candidateIds)', { candidateIds: opts.ids });
    }

    // Candidates that are already in the deck must not be handed out a
    // second time when the deck is topped up from the database. Unlike the
    // unbounded exclusion sets of fix #6 this list is bounded by
    // DECK_SIZE (100).
    if (opts.excludeIds?.length) {
      qb = qb.andWhere('u.id NOT IN (:...excludedIds)', { excludedIds: opts.excludeIds });
    }

    // The distance preference used to be ignored entirely — users saw (and
    // were seen by) people outside their radius. `ST_DWithin` is an indexed
    // pre-filter on the GIST index over profiles.location.
    // Candidates who never shared a location are kept (their distance is
    // simply unknown) instead of silently disappearing from every feed.
    //
    // Fix #10 radius fallback (§4.10): when `radiusMultiplier` is set the
    // radius is expanded (`1× → RADIUS_EXPAND×`); when it is `null` we are in
    // the country-wide stage and skip the distance filter entirely.
    if (ctx.applyDistanceFilter && ctx.distanceOrigin && ctx.radiusMultiplier !== null) {
      qb = qb.andWhere(
        `(p."location" IS NULL OR ST_DWithin(p."location", ST_SetSRID(ST_MakePoint(CAST(:originLng AS double precision), CAST(:originLat AS double precision)), 4326)::geography, CAST(:radiusMeters AS double precision)))`,
        {
          originLng: ctx.distanceOrigin.lng,
          originLat: ctx.distanceOrigin.lat,
          radiusMeters: ctx.radiusKm * ctx.radiusMultiplier * 1000,
        },
      );
    }

    // Country-wide fallback (radius stage 3): match the viewer's country so a
    // user in a sparse area still sees candidates instead of a dead end.
    if (ctx.radiusMultiplier === null && ctx.viewerCountry) {
      qb = qb.andWhere('p."country" = :viewerCountry', { viewerCountry: ctx.viewerCountry });
    }

    // Two-way hard filtering (audit §4.6): the candidate's own discovery
    // preferences must also admit the viewer. `globalDiscovery` opts the
    // candidate out. This closes the "I see people who don't want to see me"
    // leak — the viewer's own prefs (age window + showMe gender) are enforced
    // above, and this clause enforces the viewer against the candidate's prefs.
    qb = qb.andWhere(
      `EXISTS (
        SELECT 1 FROM "user_preferences" cp
        WHERE cp."userId" = u.id
          AND (
            cp."globalDiscovery" = true
            OR (
              (cp."showMe" = 'everyone' OR cp."showMe" = :viewerGender)
              AND (CAST(:viewerAge AS integer) IS NULL
                OR CAST(:viewerAge AS integer) BETWEEN cp."ageMin" AND cp."ageMax")
            )
          )
      )`,
      {
        viewerGender: ctx.viewerGender,
        viewerAge: ctx.viewerAge,
      },
    );

    if (pref?.showMe && pref.showMe !== 'everyone') {
      qb = qb.andWhere('u.gender = :gender', { gender: pref.showMe });
    }

    if (pref?.showVerifiedOnly && ctx.isPremium) {
      // `p` is already joined on profiles.userId, so this is a predicate on a
      // row the query already has. It used to load EVERY verified profile's
      // userId into memory and send it as an IN(...) list — a full-table
      // scan and a list that grows with the platform (audit B2).
      qb = qb.andWhere('p."verified" = :verified', { verified: true });
    }

    if (pref?.relationshipGoal && pref.relationshipGoal !== 'any' && ctx.isPremium) {
      // Same as above: the relationship goal lives on the joined profile row,
      // so there is no need to materialise every matching profile id.
      qb = qb.andWhere('p."relationshipGoal" = :relationshipGoal', {
        relationshipGoal: pref.relationshipGoal,
      });
    }

    if (pref?.showProfilesWithPhotosOnly && ctx.isPremium) {
      // An indexed EXISTS against the candidate's own profile instead of a
      // full scan of the photos table (IDX_photos_profile on photos.profileId).
      qb = qb.andWhere('EXISTS (SELECT 1 FROM "photos" ph WHERE ph."profileId" = p.id)');
    }

    if (opts.order !== false) {
      if (
        pref?.passportEnabled &&
        pref.passportLatitude != null &&
        pref.passportLongitude != null
      ) {
        // The location lives on `profiles`, not on `users` — the old query used
        // `u.longitude`/`u.latitude`, which does not exist and made every
        // passport-enabled feed request fail with a 500.
        //
        // The expression is selected under an alias and ordered by that alias:
        // TypeORM resolves a raw ORDER BY expression as `alias.property`, which
        // fails for a function call — and it breaks the paginated "distinct ids"
        // query TypeORM builds for joins.
        qb = qb
          .addSelect(
            `ST_Distance(
              p."location",
              ST_SetSRID(
                ST_MakePoint(
                  CAST(:passportLng AS double precision),
                  CAST(:passportLat AS double precision)
                ),
                4326
              )::geography
            )`,
            'passport_distance',
          )
          .orderBy('passport_distance', 'ASC')
          // Tiebreaker so rows at the same distance still have a stable order
          // and pagination cannot repeat or skip a candidate.
          .addOrderBy('u.dateOfBirth', 'DESC');
        qb.setParameters({
          passportLng: Number(pref.passportLongitude),
          passportLat: Number(pref.passportLatitude),
        });
      } else {
        // The feed had NO ORDER BY at all unless passport mode was on, so
        // LIMIT/OFFSET pagination walked an arbitrary order: the same user
        // could show up on two pages, or on none, and a refresh reshuffled the
        // deck. Ordering by dateOfBirth DESC makes the pagination deterministic
        // and is served straight from IDX_users_feed_dob (or IDX_users_feed when
        // a gender filter is present), so it costs no extra sort.
        //
        // NB: orderBy() takes an alias.property path, not a raw SQL fragment —
        // `u."dateOfBirth"` is looked up as a property named `"dateOfBirth"`
        // and blows up with "Cannot read properties of undefined".
        qb = qb.orderBy('u.dateOfBirth', 'DESC');
      }
    }

    return qb;
  }

  /**
   * Serve a page from the cached deck.
   *
   * Returns null when the deck cannot answer the request, in which case the
   * caller falls back to the database.
   */
  private async serveFromDeck(ctx: FeedContext, page: number, limit: number) {
    const offset = (page - 1) * limit;
    // Read a few candidates beyond the page so the stale-queue guard can
    // drop invisible candidates without leaving the page short.
    const windowSize = limit + DeckCacheService.STALE_BUFFER;

    const window = await this.deckCache.getWindow(ctx.userId, offset, windowSize);
    if (window.ids.length === 0) {
      // Cold deck — refill off the request path (audit §4.9): fire the refill
      // in the background and answer from the database path below. The refill
      // warms the deck for the next request without blocking this response.
      void this.refillDeck(ctx);
      return null;
    }

    // ---- stale-queue guard (audit §4.8) --------------------------------
    // The deck is only ever a hint. A cached candidate may have become
    // invisible since it was cached: the viewer may have liked/passed/blocked
    // them, they may have blocked the viewer, their account may have been
    // deactivated, or the viewer may have changed their preferences. Every
    // cached candidate is therefore re-validated with the very same query —
    // and the very same filters — that produced it.
    const visible = await this.filterVisible(ctx, window.ids);
    const stale = window.ids.filter((id) => !visible.has(id));
    if (stale.length > 0) {
      await this.deckCache.removeCandidates(ctx.userId, stale);
    }

    const servedIds = window.ids.filter((id) => visible.has(id)).slice(0, limit);
    if (servedIds.length === 0) {
      // Everything in the window is stale — refill off the request path and
      // fall back to the database for this page.
      void this.refillDeck(ctx);
      return null;
    }

    const users = await this.loadUsers(servedIds);
    const { candidates, myInterestIds } = await this.hydrateCandidates(ctx, users);
    const newbieCandidateIds = new Set(users.filter((u) => isNewbieUser(u)).map((u) => u.id));
    const enriched = await this.scoreCandidates(ctx.userId, candidates, window.payloads);
    const ranked = await this.rankCandidates(ctx, enriched, myInterestIds, newbieCandidateIds);

    return {
      candidates: ranked,
      meta: {
        page,
        limit,
        hasMore: users.length === limit,
        expandSearch: false,
      },
    };
  }

  /**
   * Refill the deck from the database.
   *
   * The query is the *same* candidate query the database path uses, so the
   * deck can never contain a candidate the database would have rejected.
   *
   * The candidates are NOT scored here: scoring is ~3.4 s per candidate, so
   * it is paid lazily — the first time a candidate is actually served — and
   * then cached for the lifetime of the deck.
   */
  private async refillDeck(ctx: FeedContext): Promise<void> {
    try {
      const users = await this.buildCandidateQuery(ctx)
        .skip(0)
        .take(DeckCacheService.DECK_SIZE)
        .getMany();

      await this.deckCache.replaceDeck(
        ctx.userId,
        users.map((u) => u.id),
      );
    } catch {
      // A failed refill must never break the feed — the database path is
      // still there as a fallback.
    }
  }

  /**
   * Drain the outbox queue: replay pending side-effect rows with retry.
   *
   * Called fire-and-forget after every swipe and on a schedule by
   * `OutboxCronService`. Each row is processed once; failures are retried up
   * to `maxAttempts` before the row is marked `failed`. Rows are never
   * deleted, so nothing is ever lost and the drain is idempotent-safe.
   * A row is marked `processed` only after its listeners finish (P2-5 uses
   * `emitAsync`), so a crash or a listener throw mid-send leaves it pending
   * for a retry instead of silently dropping the side effect.
   */
  async drainOutbox(limit = 25): Promise<void> {
    const pending = await this.outboxService.findPending(limit);
    for (const item of pending) {
      try {
        await this.processOutboxItem(item);
        await this.outboxService.markProcessed(item);
      } catch (err) {
        await this.outboxService.markFailed(item, err);
      }
    }
  }

  /**
   * Replay a single outbox row. Every consumer is idempotent:
   * - `match.created` → creates the conversation + match notifications
   * - `user.liked` / `super_like.sent` → social graph bookkeeping
   * - `notification.send` → notification row + push
   * - `elo.update` → Elo score adjustment
   * - `behavior.track` → behavior row + target Elo adjustment
   * - `deck.refill` → warm the viewer's deck off the request path
   *
   * Event listeners are awaited through `emitAsync()` (P2-5), so the caller
   * only marks the row `processed` after the side effects — including the
   * FCM send — actually finished; a throw lands in the failure path below.
   */
  private async processOutboxItem(item: { event: string; payload: any }): Promise<void> {
    switch (item.event) {
      case 'match.created':
        await this.eventEmitter.emitAsync('match.created', item.payload);
        break;
      case 'user.liked':
        await this.eventEmitter.emitAsync('user.liked', item.payload);
        break;
      case 'super_like.sent':
        await this.eventEmitter.emitAsync('super_like.sent', item.payload);
        break;
      case 'notification.send':
        await this.eventEmitter.emitAsync('notification.send', item.payload);
        break;
      case 'elo.update':
        await this.enhancementService.updateEloOnMatch(item.payload.userId);
        break;
      case 'behavior.track':
        await this.enhancementService.trackBehavior(item.payload);
        break;
      case 'deck.refill':
        await this.refillDeckForUser(item.payload.userId);
        break;
      default:
        this.logger.warn(`Unknown outbox event: ${item.event}`);
    }
  }

  /**
   * Warm a user's deck off the request path (audit §4.9 / §4.8).
   *
   * Resolves the viewer's feed context and refills the deck from the same
   * candidate query the database path uses, so the deck can never contain a
   * candidate the database would reject. Used by the outbox drain after a
   * swipe and by `OutboxCronService`.
   */
  async refillDeckForUser(userId: string): Promise<void> {
    try {
      const ctx = await this.resolveFeedContext(userId);
      await this.refillDeck(ctx);
    } catch (err) {
      this.logger.warn(`Deck refill failed for ${userId}`, err);
    }
  }

  /**
   * The stale-queue guard (audit §4.8).
   *
   * Re-validates cached candidates against the database. It runs the very
   * same query — and therefore the very same filters — that produced the
   * deck, restricted to the ids that are in it.
   */
  private async filterVisible(ctx: FeedContext, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set<string>();

    const rows = await this.buildCandidateQuery(ctx, { ids, order: false }).getMany();
    return new Set(rows.map((r) => r.id));
  }

  /** Load the users of a page, preserving the order of `ids`. */
  private async loadUsers(ids: string[]): Promise<User[]> {
    if (ids.length === 0) return [];

    const users = await this.userRepo.find({ where: { id: In(ids) } });
    const byId = new Map(users.map((u) => [u.id, u]));

    // The deck order is the ranking — the database returns rows in whatever
    // order the planner finds cheapest.
    return ids.map((id) => byId.get(id)).filter((u): u is User => !!u);
  }

  /**
   * Load the profiles, photos and interests for a page of candidates and
   * redact them.
   *
   * One set of batch queries for the whole page — no per-candidate queries.
   */
  private async hydrateCandidates(ctx: FeedContext, users: User[]) {
    const userIds = users.map((u) => u.id);

    const profiles =
      userIds.length > 0 ? await this.profileRepo.find({ where: { userId: In(userIds) } }) : [];
    const profileIds = profiles.map((p) => p.id);
    const photos =
      profileIds.length > 0
        ? await this.photoRepo.find({
            where: { profileId: In(profileIds) },
            order: { order: 'ASC' },
          })
        : [];
    const profileInterests =
      profileIds.length > 0
        ? await this.profileInterestRepo.find({ where: { profileId: In(profileIds) } })
        : [];
    const interestIds = [...new Set(profileInterests.map((pi) => pi.interestId))];
    const interests =
      interestIds.length > 0
        ? await this.interestRepo.find({ where: { id: In(interestIds) } })
        : [];

    // NOTE (fixed in remediation step #9): the viewer's own interests are
    // now loaded so the interest-overlap ranking term in rankCandidates can
    // actually be non-zero. Previously `profileInterests` only contained the
    // candidates' interests, so this filter never matched the viewer's
    // profile id and the term was always 0.
    const myProfileInterests = ctx.myProfile?.id
      ? await this.profileInterestRepo.find({ where: { profileId: ctx.myProfile.id } })
      : [];
    const myInterestIds = new Set(myProfileInterests.map((pi) => pi.interestId));

    const profileMap = new Map(profiles.map((p) => [p.userId, p]));
    const photoMap = new Map<string, Photo[]>();
    for (const photo of photos) {
      const list = photoMap.get(photo.profileId) || [];
      list.push(photo);
      photoMap.set(photo.profileId, list);
    }
    const interestMap = new Map<string, { id: string; name: string; category?: string }[]>();
    for (const pi of profileInterests) {
      const interest = interests.find((i) => i.id === pi.interestId);
      if (interest) {
        const list = interestMap.get(pi.profileId) || [];
        list.push({ id: interest.id, name: interest.name, category: interest.category });
        interestMap.set(pi.profileId, list);
      }
    }

    const candidates = userIds
      .filter((uid) => profileMap.has(uid)) // skip users with no profile row (unshowable)
      .map((uid) => {
        const u = users.find((usr) => usr.id === uid)!;
        const profile = profileMap.get(u.id);
        const profilePhotos = profile ? photoMap.get(profile.id) || [] : [];
        const profileInterestsList = profile ? interestMap.get(profile.id) || [] : [];

        // The radius was already enforced by the database; this only turns the
        // already-filtered page into a coarse bucket for the UI.
        const distanceKm =
          ctx.distanceOrigin && profile?.latitude != null && profile?.longitude != null
            ? haversineDistanceKm(
                ctx.distanceOrigin.lat,
                ctx.distanceOrigin.lng,
                Number(profile.latitude),
                Number(profile.longitude),
              )
            : null;

        return {
          // Privacy (C2): the client gets age, never the exact date of birth,
          // and never the raw profile entity (which carries exact GPS
          // coordinates, employer and school).
          user: redactUserSummary(u),
          profile: profile
            ? redactProfile(profile, {
                photos: profilePhotos,
                interests: profileInterestsList,
                distance: distanceBucket(distanceKm),
              })
            : null,
        };
      });

    return { candidates, myInterestIds };
  }

  /**
   * Score the candidates.
   *
   * The compatibility engine runs ~12 queries per candidate, which is by far
   * the most expensive part of the feed. The deck caches the result per
   * candidate, so a candidate is scored ONCE and then reused until the deck
   * expires — instead of being re-scored on every single request.
   */
  private async scoreCandidates(
    userId: string,
    candidates: FeedCandidate[],
    cachedPayloads?: Map<string, DeckPayload>,
  ) {
    const fresh = new Map<string, DeckPayload>();

    const enriched = await Promise.all(
      candidates.map(async (c) => {
        const cached = cachedPayloads?.get(c.user.id);
        if (cached && cached.compatibility !== undefined) {
          return {
            ...c,
            compatibility: cached.compatibility as CompatibilityResult,
            overallScore: cached.overallScore,
          };
        }

        try {
          const compatibility = await this.compatibilityEngine.score(userId, c.user.id);
          const overallScore = await this.enhancementService.calculateOverallScore(
            userId,
            c.user.id,
            compatibility.overallScore,
          );
          fresh.set(c.user.id, { compatibility, overallScore });
          return { ...c, compatibility, overallScore };
        } catch {
          return c;
        }
      }),
    );

    // Remember the freshly computed scores so the next request is free.
    // A no-op when Redis is not configured.
    if (fresh.size > 0) {
      await this.deckCache.setPayloads(userId, fresh);
    }

    return enriched;
  }

  /**
   * Rank the page: boosted profiles first, then by the blended score.
   */
  private async rankCandidates(
    ctx: FeedContext,
    enriched: FeedCandidate[],
    myInterestIds: Set<string>,
    newbieCandidateIds: Set<string> = new Set(),
  ) {
    const userIds = enriched.map((c) => c.user.id);

    // Only users on THIS page can be reordered by a boost, so the lookup is
    // scoped to them. It used to scan every active boost in the whole table
    // on every feed request, purely to test membership of 20 ids.
    const boostedUserIds =
      ctx.activeBoost && userIds.length > 0
        ? (
            await this.boostRepo.find({
              where: {
                userId: In(userIds),
                isActive: true,
                expiresAt: MoreThan(new Date()),
              },
              select: ['userId'],
            })
          ).map((b) => b.userId)
        : [];

    const candidateUserIds = enriched.map((c) => c.user.id);
    const candidateSubs =
      candidateUserIds.length > 0
        ? await this.subscriptionRepo.find({
            where: candidateUserIds.map((id) => ({ userId: id, status: 'active' })),
            relations: ['plan'],
          })
        : [];
    const planTierMap = new Map<string, number>();
    for (const sub of candidateSubs) {
      const tier =
        sub.plan?.name === 'platinum'
          ? 4
          : sub.plan?.name === 'gold'
            ? 3
            : sub.plan?.name === 'premium'
              ? 2
              : 1;
      planTierMap.set(sub.userId, tier);
    }

    enriched.sort((a, b) => {
      const aBoosted = boostedUserIds.includes(a.user.id) ? 1 : 0;
      const bBoosted = boostedUserIds.includes(b.user.id) ? 1 : 0;
      if (aBoosted !== bBoosted) return bBoosted - aBoosted;

      const aInterestOverlap =
        myInterestIds.size > 0
          ? (a.profile?.interests?.filter((i: any) => myInterestIds.has(i.id)).length || 0) /
            myInterestIds.size
          : 0;
      const bInterestOverlap =
        myInterestIds.size > 0
          ? (b.profile?.interests?.filter((i: any) => myInterestIds.has(i.id)).length || 0) /
            myInterestIds.size
          : 0;

      const aPlanBonus = (planTierMap.get(a.user.id) || 0) * 0.03;
      const bPlanBonus = (planTierMap.get(b.user.id) || 0) * 0.03;

      const aNewbie = newbieCandidateIds.has(a.user.id) ? NEWBIE_BOOST : 0;
      const bNewbie = newbieCandidateIds.has(b.user.id) ? NEWBIE_BOOST : 0;

      const aScore =
        ((a as any).overallScore || 0) + aInterestOverlap * 0.15 + aPlanBonus + aNewbie;
      const bScore =
        ((b as any).overallScore || 0) + bInterestOverlap * 0.15 + bPlanBonus + bNewbie;
      return bScore - aScore;
    });

    return enriched;
  }

  /**
   * Serialise concurrent swipes between the same two users.
   *
   * The mutual-like detection needs both like rows to be visible at the same
   * time. Without a lock, A and B can each insert their like and each check
   * for the other's like *before* the other side commits — both see a
   * half-state, neither creates the match and the "It's a Match!" is silently
   * lost. Locking both participant rows (in a deterministic order, so no
   * deadlock) means the second transaction only proceeds once the first has
   * committed, and therefore always sees both likes.
   */
  private async lockSwipeParticipants(
    manager: EntityManager,
    userId: string,
    targetId: string,
  ): Promise<void> {
    await manager.query(
      `SELECT "id" FROM "users" WHERE "id" IN ($1, $2) ORDER BY "id" FOR UPDATE`,
      [userId, targetId],
    );
  }

  /**
   * Atomically reserve one unit of the daily swipe quota.
   *
   * The old implementation read the counter, compared it with the plan limit
   * and incremented it in three separate statements: two concurrent swipes
   * could both pass the check and both increment, so the plan limit was
   * exceeded. Worse, the create-if-missing path raced on the
   * (userId, date) uniqueness and produced an unhandled 500.
   *
   * This is a single statement: the row is created or updated, and the update
   * only happens while the counter is still below the limit. When the limit
   * is reached no row is returned and the caller gets a 400.
   */
  private async consumeSwipeQuota(
    manager: EntityManager,
    userId: string,
    kind: 'like' | 'superlike',
    limits: { dailyLikesLimit: number; dailySuperLikesLimit: number },
  ): Promise<void> {
    const today = new Date().toISOString().split('T')[0];
    const likesDelta = kind === 'like' ? 1 : 0;
    const superLikesDelta = kind === 'superlike' ? 1 : 0;

    const rows = await manager.query(
      `INSERT INTO "daily_likes" ("userId", date, "likesGiven", "superLikesGiven")
       SELECT $1::uuid, $2::date, $3::int, $4::int
       WHERE $3::int <= $5::int AND $4::int <= $6::int
       ON CONFLICT ("userId", date) DO UPDATE
         SET "likesGiven" = "daily_likes"."likesGiven" + EXCLUDED."likesGiven",
             "superLikesGiven" = "daily_likes"."superLikesGiven" + EXCLUDED."superLikesGiven"
       WHERE "daily_likes"."likesGiven" + EXCLUDED."likesGiven" <= $5::int
         AND "daily_likes"."superLikesGiven" + EXCLUDED."superLikesGiven" <= $6::int
       RETURNING "id", "likesGiven", "superLikesGiven"`,
      [
        userId,
        today,
        likesDelta,
        superLikesDelta,
        limits.dailyLikesLimit,
        limits.dailySuperLikesLimit,
      ],
    );

    if (!rows.length) {
      const current = await manager.query(
        `SELECT "likesGiven", "superLikesGiven" FROM "daily_likes" WHERE "userId" = $1 AND date = $2`,
        [userId, today],
      );
      const likesGiven = current[0]?.likesGiven ?? 0;
      const superLikesGiven = current[0]?.superLikesGiven ?? 0;

      if (kind === 'superlike') {
        throw new BadRequestException(
          `Daily super like limit reached (${superLikesGiven}/${limits.dailySuperLikesLimit}). Upgrade your plan for more super likes.`,
        );
      }
      throw new BadRequestException(
        `Daily like limit reached (${likesGiven}/${limits.dailyLikesLimit}). Upgrade your plan for more likes.`,
      );
    }
  }

  /**
   * Create the match between two users — atomically and at most once.
   *
   * The insert only happens when BOTH like rows exist, and it is a no-op when
   * the match already exists (the canonical unique index turns the second
   * concurrent insert into a no-op instead of a duplicate match row with a
   * duplicate conversation and duplicate notifications).
   */
  private async createMatchIfMutual(
    manager: EntityManager,
    userAId: string,
    userBId: string,
  ): Promise<{ id: string; conversationId: string | null } | null> {
    // Canonical order — the row is always stored with the smaller id first.
    const [user1Id, user2Id] = userAId < userBId ? [userAId, userBId] : [userBId, userAId];

    const rows = await manager.query(
      `INSERT INTO "matches" ("user1Id", "user2Id", "matchedAt", "isActive", "matchedVia")
       SELECT $1::uuid, $2::uuid, NOW(), true, 'like'
       WHERE EXISTS (SELECT 1 FROM "likes" WHERE "userId" = $2::uuid AND "likedUserId" = $1::uuid)
         AND EXISTS (SELECT 1 FROM "likes" WHERE "userId" = $1::uuid AND "likedUserId" = $2::uuid)
       ON CONFLICT DO NOTHING
       RETURNING "id", "conversationId"`,
      [user1Id, user2Id],
    );

    return rows[0] ?? null;
  }

  async like(likerId: string, likedId: string) {
    await this.validateSwipeTarget(likerId, likedId);

    const planInfo = await this.getUserPlanInfo(likerId);

    // Quota reservation, like insert and mutual-match detection happen in one
    // transaction: either the swipe is recorded (and counted) or nothing
    // happens. No read-then-write race, no lost match.
    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.lockSwipeParticipants(manager, likerId, likedId);

      const existing = await manager.query(
        `SELECT "id" FROM "likes" WHERE "userId" = $1 AND "likedUserId" = $2`,
        [likerId, likedId],
      );
      const isNewLike = existing.length === 0;

      if (isNewLike) {
        await this.consumeSwipeQuota(manager, likerId, 'like', planInfo);
        await manager.query(
          `INSERT INTO "likes" ("userId", "likedUserId", "isSuperLike", "createdAt")
           VALUES ($1::uuid, $2::uuid, false, NOW())
           ON CONFLICT DO NOTHING`,
          [likerId, likedId],
        );
      }

      const match = await this.createMatchIfMutual(manager, likerId, likedId);

      // ------------------------------------------------------------------
      // Off-path side effects (audit §4.9): every side effect of the swipe is
      // recorded in the outbox *inside this transaction* so it commits
      // atomically with the swipe. A background drain (`drainOutbox`,
      // triggered below and by `OutboxCronService`) replays them — Elo
      // updates, behavior tracking, notifications, match setup, deck refills
      // — so the HTTP response is never blocked on network I/O or scoring.
      // ------------------------------------------------------------------
      const events: Array<{ event: string; payload: any }> = [];
      if (match) {
        events.push(
          {
            event: 'match.created',
            payload: { matchId: match.id, user1Id: likerId, user2Id: likedId },
          },
          { event: 'elo.update', payload: { userId: likerId } },
          { event: 'elo.update', payload: { userId: likedId } },
          { event: 'deck.refill', payload: { userId: likerId } },
          { event: 'deck.refill', payload: { userId: likedId } },
        );
      } else if (isNewLike) {
        const liker = await manager.findOne(User, { where: { id: likerId } });
        const likedUser = await manager.findOne(User, { where: { id: likedId } });
        const targetAge = likedUser?.dateOfBirth
          ? Math.floor(
              (Date.now() - new Date(likedUser.dateOfBirth).getTime()) /
                (365.25 * 24 * 60 * 60 * 1000),
            )
          : undefined;
        events.push(
          { event: 'user.liked', payload: { likerId, likedId } },
          {
            event: 'notification.send',
            payload: {
              userId: likedId,
              type: 'new_like',
              title: 'New Like',
              body: `${liker?.fullName || 'Someone'} liked your profile`,
              data: { likerId },
            },
          },
          {
            event: 'behavior.track',
            payload: {
              userId: likerId,
              targetUserId: likedId,
              action: 'like',
              targetAge,
              targetGender: likedUser?.gender,
            },
          },
          { event: 'deck.refill', payload: { userId: likerId } },
        );
      }
      await this.outboxService.enqueue(events, manager);

      return { isNewLike, match };
    });

    // Replay pending outbox side effects in the background — never block the
    // response on Elo, notifications or deck refills (audit §4.9).
    void this.drainOutbox();

    if (outcome.match) {
      // The conversation and match notifications are created by the
      // `match.created` outbox consumer in the background, so conversationId
      // may not be populated yet; the client can fetch it via getMatches.
      return {
        liked: true,
        matched: true,
        matchId: outcome.match.id,
        conversationId: outcome.match.conversationId ?? null,
      };
    }

    if (outcome.isNewLike) {
      // Deck removal stays on-path: it is a fast Redis op and keeps the next
      // page from immediately re-serving the candidate just swiped.
      await this.deckCache.removeCandidate(likerId, likedId);
    }

    return { liked: true, matched: false };
  }

  async pass(passerId: string, passedId: string) {
    await this.validateSwipeTarget(passerId, passedId);

    // Idempotent insert — the unique index on (userId, passedUserId) turns a
    // duplicate pass into a no-op instead of a unique-violation error.
    const outcome = await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `INSERT INTO "passes" ("userId", "passedUserId", "createdAt")
         VALUES ($1::uuid, $2::uuid, NOW())
         ON CONFLICT DO NOTHING`,
        [passerId, passedId],
      );

      // ------------------------------------------------------------------
      // Off-path side effects (audit §4.9): behavior tracking (which updates
      // the target's Elo) and the deck refill go to the outbox so the swipe
      // commits → HTTP 200 without waiting on them.
      // ------------------------------------------------------------------
      const passerUser = await manager.findOne(User, { where: { id: passerId } });
      const passedUser = await manager.findOne(User, { where: { id: passedId } });
      const targetAge = passedUser?.dateOfBirth
        ? Math.floor(
            (Date.now() - new Date(passedUser.dateOfBirth).getTime()) /
              (365.25 * 24 * 60 * 60 * 1000),
          )
        : undefined;
      await this.outboxService.enqueue(
        [
          {
            event: 'behavior.track',
            payload: {
              userId: passerId,
              targetUserId: passedId,
              action: 'pass',
              targetAge,
              targetGender: passedUser?.gender,
            },
          },
          { event: 'deck.refill', payload: { userId: passerId } },
        ],
        manager,
      );

      return { passed: true };
    });

    // Replay pending outbox side effects in the background (audit §4.9).
    void this.drainOutbox();

    // The passed candidate leaves the viewer's deck (audit §4.8).
    await this.deckCache.removeCandidate(passerId, passedId);

    return { passed: true };
  }

  async superlike(likerId: string, likedId: string) {
    await this.validateSwipeTarget(likerId, likedId);

    const planInfo = await this.getUserPlanInfo(likerId);

    // Same transactional flow as like() — see the comment there.
    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.lockSwipeParticipants(manager, likerId, likedId);

      const existing = await manager.query(
        `SELECT "id" FROM "likes" WHERE "userId" = $1 AND "likedUserId" = $2`,
        [likerId, likedId],
      );
      const isNewLike = existing.length === 0;

      if (isNewLike) {
        await this.consumeSwipeQuota(manager, likerId, 'superlike', planInfo);
        await manager.query(
          `INSERT INTO "likes" ("userId", "likedUserId", "isSuperLike", "createdAt")
           VALUES ($1::uuid, $2::uuid, true, NOW())
           ON CONFLICT DO NOTHING`,
          [likerId, likedId],
        );
      }

      const match = await this.createMatchIfMutual(manager, likerId, likedId);

      // ------------------------------------------------------------------
      // Off-path side effects (audit §4.9): recorded in the outbox so the
      // swipe commits → HTTP 200 without waiting on Elo, notifications or
      // scoring. Replayed by `drainOutbox` (triggered below and by the cron).
      // ------------------------------------------------------------------
      const events: Array<{ event: string; payload: any }> = [];
      if (match) {
        events.push(
          {
            event: 'match.created',
            payload: { matchId: match.id, user1Id: likerId, user2Id: likedId },
          },
          { event: 'elo.update', payload: { userId: likerId } },
          { event: 'elo.update', payload: { userId: likedId } },
          { event: 'deck.refill', payload: { userId: likerId } },
          { event: 'deck.refill', payload: { userId: likedId } },
        );
      } else if (isNewLike) {
        const liker = await manager.findOne(User, { where: { id: likerId } });
        const likedUser = await manager.findOne(User, { where: { id: likedId } });
        const targetAge = likedUser?.dateOfBirth
          ? Math.floor(
              (Date.now() - new Date(likedUser.dateOfBirth).getTime()) /
                (365.25 * 24 * 60 * 60 * 1000),
            )
          : undefined;
        events.push(
          { event: 'super_like.sent', payload: { fromUserId: likerId, toUserId: likedId } },
          {
            event: 'notification.send',
            payload: {
              userId: likedId,
              type: 'super_like',
              title: 'Super Like!',
              body: `${liker?.fullName || 'Someone'} super liked you!`,
              data: { likerId },
            },
          },
          {
            event: 'behavior.track',
            payload: {
              userId: likerId,
              targetUserId: likedId,
              action: 'super_like',
              targetAge,
              targetGender: likedUser?.gender,
            },
          },
          { event: 'deck.refill', payload: { userId: likerId } },
        );
      }
      await this.outboxService.enqueue(events, manager);

      return { isNewLike, match };
    });

    // Replay pending outbox side effects in the background (audit §4.9).
    void this.drainOutbox();

    if (outcome.match) {
      // The conversation and match notifications are created by the
      // `match.created` outbox consumer in the background, so conversationId
      // may not be populated yet; the client can fetch it via getMatches.
      return {
        superLiked: true,
        matched: true,
        matchId: outcome.match.id,
        conversationId: outcome.match.conversationId ?? null,
      };
    }

    // The target is no longer a candidate for the viewer (audit §4.8).
    await this.deckCache.removeCandidate(likerId, likedId);

    return { superLiked: true, matched: false };
  }

  /**
   * Give one unit of quota back (undo / rewind). The counter can never go
   * below zero — a blind decrement could otherwise hand out free likes.
   */
  private async decrementSwipeCounter(
    userId: string,
    date: string,
    column: 'likesGiven' | 'superLikesGiven',
  ): Promise<void> {
    await this.dataSource.query(
      `UPDATE "daily_likes"
       SET "${column}" = GREATEST(0, "${column}" - 1)
       WHERE "userId" = $1 AND date = $2`,
      [userId, date],
    );
  }

  async undo(userId: string) {
    const lastLike = await this.likeRepo.findOne({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
    const lastPass = await this.passRepo.findOne({
      where: { userId },
      order: { createdAt: 'DESC' },
    });

    if (!lastLike && !lastPass) throw new NotFoundException('No action to undo');

    if (lastLike && (!lastPass || lastLike.createdAt > lastPass.createdAt)) {
      await this.likeRepo.remove(lastLike);
      await this.decrementSwipeCounter(
        userId,
        lastLike.createdAt.toISOString().split('T')[0],
        lastLike.isSuperLike ? 'superLikesGiven' : 'likesGiven',
      );
      // The undone candidate is visible again — drop the deck so it is
      // rediscovered instead of waiting for the deck to expire.
      await this.deckCache.invalidate(userId);
      return { undone: true, action: 'like' };
    }

    if (lastPass) {
      await this.passRepo.remove(lastPass);
      await this.deckCache.invalidate(userId);
      return { undone: true, action: 'pass' };
    }

    throw new NotFoundException('No action to undo');
  }

  async rewind(userId: string) {
    const planInfo = await this.getUserPlanInfo(userId);
    if (!planInfo.isPremium)
      throw new BadRequestException('Rewind is a premium feature. Upgrade to unlock.');

    const lastLikes = await this.likeRepo.find({
      where: { userId },
      order: { createdAt: 'DESC' },
      take: 5,
    });
    const lastPasses = await this.passRepo.find({
      where: { userId },
      order: { createdAt: 'DESC' },
      take: 5,
    });

    if (lastLikes.length === 0 && lastPasses.length === 0)
      throw new NotFoundException('No actions to rewind');

    const allActions = [
      ...lastLikes.map((l) => ({
        type: 'like' as const,
        date: l.createdAt,
        isSuperLike: l.isSuperLike,
      })),
      ...lastPasses.map((p) => ({ type: 'pass' as const, date: p.createdAt })),
    ].sort((a, b) => b.date.getTime() - a.date.getTime());

    const actionsToUndo = allActions.slice(0, 5);
    let likesRemoved = 0;
    let passesRemoved = 0;

    for (const action of actionsToUndo) {
      if (action.type === 'like') {
        const like = lastLikes.find((l) => l.createdAt.getTime() === action.date.getTime());
        if (like) {
          await this.likeRepo.remove(like);
          const dateStr = like.createdAt.toISOString().split('T')[0];
          await this.decrementSwipeCounter(
            userId,
            dateStr,
            like.isSuperLike ? 'superLikesGiven' : 'likesGiven',
          );
          likesRemoved++;
        }
      } else {
        const pass = lastPasses.find((p) => p.createdAt.getTime() === action.date.getTime());
        if (pass) {
          await this.passRepo.remove(pass);
          passesRemoved++;
        }
      }
    }

    // The rewound candidates are visible again — drop the deck so they are
    // rediscovered instead of waiting for the deck to expire.
    await this.deckCache.invalidate(userId);

    return { rewound: true, likesRemoved, passesRemoved, total: likesRemoved + passesRemoved };
  }

  async activateBoost(userId: string) {
    const planInfo = await this.getUserPlanInfo(userId);
    if (!planInfo.isPremium)
      throw new BadRequestException('Boost is a premium feature. Upgrade to unlock.');

    const existingActive = await this.boostRepo.findOne({
      where: { userId, isActive: true, expiresAt: MoreThan(new Date()) },
    });
    if (existingActive) throw new BadRequestException('Boost is already active');

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const boostsThisMonth = await this.boostRepo.count({
      where: { userId, activeAt: MoreThan(monthStart) },
    });

    const maxBoosts = planInfo.planId === 'platinum' ? 999 : planInfo.planId === 'gold' ? 3 : 0;
    if (boostsThisMonth >= maxBoosts) {
      throw new BadRequestException(
        `Monthly boost limit reached (${maxBoosts}/${maxBoosts}). ${planInfo.planId === 'gold' ? 'Upgrade to Platinum for unlimited boosts.' : ''}`,
      );
    }

    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + 30);

    const boost = this.boostRepo.create({
      userId,
      durationMinutes: 30,
      expiresAt,
      isActive: true,
    });
    await this.boostRepo.save(boost);

    this.eventEmitter.emit('boost.activated', { userId, boostId: boost.id });
    return { activated: true, expiresAt, boostId: boost.id };
  }

  async getBoostStatus(userId: string) {
    const activeBoost = await this.boostRepo.findOne({
      where: { userId, isActive: true, expiresAt: MoreThan(new Date()) },
    });

    const totalBoosts = await this.boostRepo.count({ where: { userId } });

    return {
      activeBoost: activeBoost
        ? {
            id: activeBoost.id,
            expiresAt: activeBoost.expiresAt,
            viewsGained: activeBoost.viewsGained,
            likesGained: activeBoost.likesGained,
          }
        : null,
      totalBoosts,
    };
  }

  async toggleIncognito(userId: string) {
    const planInfo = await this.getUserPlanInfo(userId);
    if (!planInfo.isPremium)
      throw new BadRequestException('Incognito mode is a premium feature. Upgrade to unlock.');

    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    user.incognitoMode = !user.incognitoMode;
    await this.userRepo.save(user);

    return { incognitoMode: user.incognitoMode };
  }

  async updatePassport(userId: string, latitude: number, longitude: number, enabled: boolean) {
    const planInfo = await this.getUserPlanInfo(userId);
    if (!planInfo.isPremium)
      throw new BadRequestException('Passport is a premium feature. Upgrade to unlock.');

    let pref = await this.prefRepo.findOne({ where: { userId } });
    if (!pref) {
      pref = this.prefRepo.create({ userId });
    }

    pref.passportLatitude = latitude;
    pref.passportLongitude = longitude;
    pref.passportEnabled = enabled;
    await this.prefRepo.save(pref);

    return {
      passportEnabled: pref.passportEnabled,
      passportLatitude: pref.passportLatitude,
      passportLongitude: pref.passportLongitude,
    };
  }

  async likePhoto(userId: string, photoId: string, profileId: string) {
    const existing = await this.photoLikeRepo.findOne({ where: { userId, photoId } });
    if (existing) throw new BadRequestException('Already liked this photo');

    const photoLike = this.photoLikeRepo.create({ userId, photoId, profileId });
    await this.photoLikeRepo.save(photoLike);

    return { liked: true, photoId };
  }

  async getPhotoStats(userId: string) {
    const photoLikes = await this.photoLikeRepo.find({ where: { userId } });

    const photoCounts = new Map<string, number>();
    for (const pl of photoLikes) {
      photoCounts.set(pl.photoId, (photoCounts.get(pl.photoId) || 0) + 1);
    }

    const totalLikes = photoLikes.length;

    return {
      totalLikes,
      photos: Array.from(photoCounts.entries()).map(([photoId, count]) => ({ photoId, count })),
    };
  }

  async getMatches(userId: string, page = 1, limit = 20) {
    const [matches, total] = await this.matchRepo.findAndCount({
      where: [
        { user1Id: userId, isActive: true },
        { user2Id: userId, isActive: true },
      ],
      order: { matchedAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    const otherUserIds = matches.map((m) => (m.user1Id === userId ? m.user2Id : m.user1Id));
    const otherUsers =
      otherUserIds.length > 0 ? await this.userRepo.find({ where: { id: In(otherUserIds) } }) : [];
    const userMap = new Map(otherUsers.map((u) => [u.id, u]));

    const otherProfiles =
      otherUserIds.length > 0
        ? await this.profileRepo.find({ where: { userId: In(otherUserIds) } })
        : [];
    const profileMap = new Map(otherProfiles.map((p) => [p.userId, p]));
    const profileIds = otherProfiles.map((p) => p.id);
    const photos =
      profileIds.length > 0
        ? await this.photoRepo.find({
            where: { profileId: In(profileIds) },
            order: { order: 'ASC' },
          })
        : [];
    const photoMap = new Map<string, Photo[]>();
    for (const photo of photos) {
      const list = photoMap.get(photo.profileId) || [];
      list.push(photo);
      photoMap.set(photo.profileId, list);
    }

    return {
      matches: matches.map((m) => {
        const otherId = m.user1Id === userId ? m.user2Id : m.user1Id;
        const otherUser = userMap.get(otherId);
        const profile = profileMap.get(otherId);
        const profilePhotos = profile ? photoMap.get(profile.id) || [] : [];
        return {
          id: m.id,
          user1Id: m.user1Id,
          user2Id: m.user2Id,
          matchedAt: m.matchedAt,
          matchedVia: m.matchedVia,
          conversationId: m.conversationId,
          otherUser: otherUser
            ? {
                id: otherUser.id,
                fullName: otherUser.fullName,
                avatarUrl:
                  profilePhotos.find((p) => p.isPrimary)?.url || profilePhotos[0]?.url || null,
                photos: profilePhotos.map((p) => ({
                  id: p.id,
                  url: p.url,
                  isPrimary: p.isPrimary,
                  order: p.order,
                })),
              }
            : null,
        };
      }),
      meta: { page, limit, total, hasMore: total > page * limit },
    };
  }

  async unmatch(userId: string, matchId: string) {
    const match = await this.matchRepo.findOne({ where: { id: matchId } });
    if (!match) throw new NotFoundException('Match not found');
    if (match.user1Id !== userId && match.user2Id !== userId)
      throw new BadRequestException('Not your match');
    await this.matchRepo.update(matchId, { isActive: false });

    // An unmatched user is a candidate again — drop both decks so the
    // candidate is rediscovered instead of waiting for the deck to expire.
    await this.deckCache.invalidatePair(match.user1Id, match.user2Id);

    // Both devices purge their local thread once they hear about it
    // (audit H4): MatchEventsHandler mutes the requester's side and
    // ChatEventsHandler pushes `match.removed` over the socket.
    this.eventEmitter.emit(MATCH_EVENTS.UNMATCH, {
      matchId,
      userId,
      user1Id: match.user1Id,
      user2Id: match.user2Id,
      conversationId: match.conversationId ?? null,
    });

    return { unmatched: true };
  }

  async getLikedYou(userId: string, page = 1, limit = 20) {
    const planInfo = await this.getUserPlanInfo(userId);
    const allLikes = await this.likeRepo.find({
      where: { likedUserId: userId },
      order: { createdAt: 'DESC' },
    });

    if (allLikes.length === 0) {
      return { likes: [], total: 0, isBlurred: false };
    }

    const matchedLikes = await this.matchRepo.find({
      where: [
        { user1Id: userId, isActive: true },
        { user2Id: userId, isActive: true },
      ],
    });
    const matchedIds = new Set(matchedLikes.flatMap((m) => [m.user1Id, m.user2Id]));
    const pendingLikes = allLikes.filter((l) => !matchedIds.has(l.userId));
    const total = pendingLikes.length;
    const isBlurred = !planInfo.isPremium;

    if (isBlurred) {
      return { likes: [], total, isBlurred: true };
    }

    const paginatedLikes = pendingLikes.slice((page - 1) * limit, page * limit);
    const paginatedLikerIds = paginatedLikes.map((l) => l.userId);

    const likers =
      paginatedLikerIds.length > 0
        ? await this.userRepo.find({ where: { id: In(paginatedLikerIds) } })
        : [];
    const userMap = new Map(likers.map((u) => [u.id, u]));
    const profiles =
      paginatedLikerIds.length > 0
        ? await this.profileRepo.find({ where: { userId: In(paginatedLikerIds) } })
        : [];
    const profileMap = new Map(profiles.map((p) => [p.userId, p]));
    const profileIds = profiles.map((p) => p.id);
    const photos =
      profileIds.length > 0
        ? await this.photoRepo.find({
            where: { profileId: In(profileIds) },
            order: { order: 'ASC' },
          })
        : [];
    const photoMap = new Map<string, Photo[]>();
    for (const photo of photos) {
      const list = photoMap.get(photo.profileId) || [];
      list.push(photo);
      photoMap.set(photo.profileId, list);
    }

    return {
      likes: paginatedLikes.map((l) => {
        const user = userMap.get(l.userId);
        const profile = profileMap.get(l.userId);
        const profilePhotos = profile ? photoMap.get(profile.id) || [] : [];
        return {
          ...l,
          user: user
            ? {
                id: user.id,
                fullName: user.fullName,
                photos: profilePhotos.map((p) => ({
                  id: p.id,
                  url: p.url,
                  isPrimary: p.isPrimary,
                  order: p.order,
                })),
              }
            : null,
        };
      }),
      total,
      isBlurred: false,
    };
  }

  async getMyLikes(userId: string, page = 1, limit = 20) {
    const myLikes = await this.likeRepo.find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });

    const myLikedIds = myLikes.map((l) => l.likedUserId);

    const mutualLikes = await this.likeRepo.find({
      where: myLikedIds.map((id) => ({ userId: id, likedUserId: userId })),
    });
    const mutualIds = new Set(mutualLikes.map((l) => l.userId));

    const pendingIds = myLikedIds.filter((id) => !mutualIds.has(id));
    const uniquePendingIds = [...new Set(pendingIds)];

    const paginatedIds = uniquePendingIds.slice((page - 1) * limit, page * limit);
    const total = uniquePendingIds.length;

    const users =
      paginatedIds.length > 0 ? await this.userRepo.find({ where: { id: In(paginatedIds) } }) : [];
    const userMap = new Map(users.map((u) => [u.id, u]));
    const profiles =
      paginatedIds.length > 0
        ? await this.profileRepo.find({ where: { userId: In(paginatedIds) } })
        : [];
    const profileMap = new Map(profiles.map((p) => [p.userId, p]));
    const profileIds = profiles.map((p) => p.id);
    const photos =
      profileIds.length > 0
        ? await this.photoRepo.find({
            where: { profileId: In(profileIds) },
            order: { order: 'ASC' },
          })
        : [];
    const photoMap = new Map<string, Photo[]>();
    for (const photo of photos) {
      const list = photoMap.get(photo.profileId) || [];
      list.push(photo);
      photoMap.set(photo.profileId, list);
    }

    return {
      likes: paginatedIds.map((id) => {
        const user = userMap.get(id);
        const profile = profileMap.get(id);
        const profilePhotos = profile ? photoMap.get(profile.id) || [] : [];
        const likeRecord = myLikes.find((l) => l.likedUserId === id);
        return {
          user: user
            ? {
                id: user.id,
                fullName: user.fullName,
                photos: profilePhotos.map((p) => ({
                  id: p.id,
                  url: p.url,
                  isPrimary: p.isPrimary,
                  order: p.order,
                })),
              }
            : null,
          likedAt: likeRecord?.createdAt,
        };
      }),
      meta: { page, limit, total, hasMore: total > page * limit },
    };
  }

  async recordProfileView(viewerId: string, profileId: string) {
    if (viewerId === profileId) return { recorded: false };
    this.validateUserId(viewerId);
    this.validateUserId(profileId);

    // Rate limit: prevent viewing the same profile more than once per hour
    const recentView = await this.profileViewRepo.findOne({
      where: {
        viewerId,
        profileId,
        viewedAt: MoreThan(new Date(Date.now() - 60 * 60 * 1000)),
      },
    });
    if (recentView) return { recorded: false, reason: 'rate_limited' };

    const existing = await this.profileViewRepo.findOne({ where: { viewerId, profileId } });
    if (existing) return { recorded: false };

    const view = this.profileViewRepo.create({ viewerId, profileId });
    await this.profileViewRepo.save(view);

    const viewedUser = await this.userRepo.findOne({ where: { id: profileId } });
    const viewer = await this.userRepo.findOne({ where: { id: viewerId } });

    // Emit socket event so the profile owner gets a real-time notification
    this.eventEmitter.emit('profile.viewed', {
      viewerId,
      viewerName: viewer?.fullName,
      profileId,
      viewedAt: new Date().toISOString(),
    });
    await this.enhancementService.trackBehavior({
      userId: viewerId,
      targetUserId: profileId,
      action: 'view_profile',
      targetAge: viewedUser?.dateOfBirth
        ? Math.floor(
            (Date.now() - new Date(viewedUser.dateOfBirth).getTime()) /
              (365.25 * 24 * 60 * 60 * 1000),
          )
        : undefined,
      targetGender: viewedUser?.gender,
    });

    return { recorded: true };
  }

  async getProfileViewers(
    userId: string,
    page = 1,
    limit = 20,
    filter?: 'all' | 'discovery' | 'matched',
  ) {
    this.validateUserId(userId);

    const [views, total] = await this.profileViewRepo.findAndCount({
      where: { profileId: userId },
      order: { viewedAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    // Mark all views as read when the owner fetches their viewer list
    if (views.length > 0) {
      await this.profileViewRepo.update(
        { profileId: userId, isRead: false },
        { isRead: true }
      );
    }

    let viewerIds = views.map((v) => v.viewerId);

    if (filter === 'discovery' || filter === 'matched') {
      const matchedUsers = await this.matchRepo.find({
        where: [{ user1Id: userId }, { user2Id: userId }],
      });
      const matchedIds = new Set<string>();
      matchedUsers.forEach((m) => {
        matchedIds.add(m.user1Id);
        matchedIds.add(m.user2Id);
      });
      matchedIds.delete(userId);

      if (filter === 'discovery') {
        viewerIds = viewerIds.filter((id) => !matchedIds.has(id));
      } else {
        viewerIds = viewerIds.filter((id) => matchedIds.has(id));
      }
    }
    const viewers =
      viewerIds.length > 0 ? await this.userRepo.find({ where: { id: In(viewerIds) } }) : [];
    const userMap = new Map(viewers.map((u) => [u.id, u]));
    const profiles =
      viewerIds.length > 0 ? await this.profileRepo.find({ where: { userId: In(viewerIds) } }) : [];
    const profileMap = new Map(profiles.map((p) => [p.userId, p]));
    const profileIds = profiles.map((p) => p.id);
    const photos =
      profileIds.length > 0
        ? await this.photoRepo.find({
            where: { profileId: In(profileIds) },
            order: { order: 'ASC' },
          })
        : [];
    const photoMap = new Map<string, Photo[]>();
    for (const photo of photos) {
      const list = photoMap.get(photo.profileId) || [];
      list.push(photo);
      photoMap.set(photo.profileId, list);
    }

    return {
      viewers: views.map((v) => {
        const user = userMap.get(v.viewerId);
        const profile = profileMap.get(v.viewerId);
        const viewerPhotos = profile ? photoMap.get(profile.id) || [] : [];
        return {
          id: v.id,
          userId: v.viewerId,
          viewedAt: v.viewedAt,
          user: user
            ? {
                id: user.id,
                fullName: user.fullName,
                photos: viewerPhotos.map((p) => ({
                  id: p.id,
                  url: p.url,
                  isPrimary: p.isPrimary,
                  order: p.order,
                })),
              }
            : null,
        };
      }),
      meta: { page, limit, total, hasMore: total > page * limit },
    };
  }

  async getCompatibility(userId: string, targetUserId: string) {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    const target = await this.userRepo.findOne({ where: { id: targetUserId } });
    if (!user || !target) throw new NotFoundException('User not found');

    const result = await this.compatibilityEngine.score(userId, targetUserId);

    const icebreakers = await this.icebreakerGenerator.generate(
      await this.profileRepo.findOne({ where: { userId } }),
      {
        userId: target.id,
        fullName: target.fullName,
        age: target.dateOfBirth ? this.calculateAge(target.dateOfBirth) : 0,
        gender: target.gender || '',
        bio: '',
        jobTitle: '',
        city: '',
        distanceKm: 0,
        verified: false,
        completionPercentage: 0,
        photos: [],
        interests: [],
        relationshipGoal: '',
      },
      result,
    );

    return {
      compatibility: result.overallScore,
      breakdown: result.breakdown,
      sharedInterests: result.sharedInterests,
      insights: result.insights,
      icebreakers,
    };
  }

  private calculateAge(dateOfBirth: Date): number {
    const today = new Date();
    const birth = new Date(dateOfBirth);
    let age = today.getFullYear() - birth.getFullYear();
    const monthDiff = today.getMonth() - birth.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
      age--;
    }
    return age;
  }

  async getSync(userId: string, since: number) {
    return { likes: [], passes: [], matches: [] };
  }

  async createMoment(userId: string, mediaUrl: string, caption?: string, mediaType?: string) {
    this.validateUserId(userId);

    const now = new Date();
    const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
    const recentCount = await this.momentRepo.count({
      where: { userId, createdAt: MoreThan(oneHourAgo) },
    });
    if (recentCount >= 10) {
      throw new BadRequestException('Rate limit: maximum 10 moments per hour');
    }

    if (caption && caption.length > 300) {
      throw new BadRequestException('Caption must be 300 characters or less');
    }

    if (caption) {
      const toxicity = this.toxicityDetector.analyze(caption);
      if (toxicity.isToxic && toxicity.action === 'block') {
        throw new BadRequestException('Caption contains inappropriate content');
      }
    }

    if (!mediaUrl && !caption) {
      throw new BadRequestException('A moment must have either media or a caption');
    }

    const validMediaTypes = ['image', 'video'];
    if (mediaType && !validMediaTypes.includes(mediaType)) {
      throw new BadRequestException('Media type must be image or video');
    }

    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 24);
    const moment = this.momentRepo.create({
      userId,
      mediaUrl,
      caption,
      mediaType: mediaType || 'image',
      expiresAt,
    });
    const activeMatches = await this.matchRepo.find({
      where: [
        { user1Id: userId, isActive: true },
        { user2Id: userId, isActive: true },
      ],
      select: ['user1Id', 'user2Id'],
    });
    const recipientIds = [
      ...new Set(
        activeMatches
          .map((match) => (match.user1Id === userId ? match.user2Id : match.user1Id))
          .filter((matchUserId) => matchUserId !== userId),
      ),
    ];
    const savedMoment = await this.momentRepo.save(moment);

    if (recipientIds.length > 0) {
      this.eventEmitter.emit(MOMENT_EVENTS.CREATED, {
        momentId: savedMoment.id,
        userId,
        recipientIds,
      });
    }

    return savedMoment;
  }

  async getMoments(userId: string, page = 1, limit = 20) {
    const matches = await this.matchRepo.find({
      where: [
        { user1Id: userId, isActive: true },
        { user2Id: userId, isActive: true },
      ],
    });
    const matchUserIds = matches.map((m) => (m.user1Id === userId ? m.user2Id : m.user1Id));
    if (matchUserIds.length === 0)
      return { moments: [], meta: { page, limit, total: 0, totalPages: 0 } };

    const [moments, total] = await this.momentRepo.findAndCount({
      where: { userId: In(matchUserIds), expiresAt: MoreThan(new Date()), deletedAt: IsNull() },
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    const momentIds = moments.map((m) => m.id);

    const views =
      momentIds.length > 0
        ? await this.momentViewRepo.find({ where: { momentId: In(momentIds), viewerId: userId } })
        : [];
    const viewedSet = new Set(views.map((v) => v.momentId));

    const userIds = [...new Set(moments.map((m) => m.userId))];
    const users =
      userIds.length > 0 ? await this.userRepo.find({ where: { id: In(userIds) } }) : [];
    const userMap = new Map(users.map((u) => [u.id, u]));

    return {
      moments: moments.map((m) => ({
        ...m,
        viewed: viewedSet.has(m.id),
        user: userMap.get(m.userId) || null,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async viewMoment(userId: string, momentId: string) {
    const moment = await this.momentRepo.findOne({ where: { id: momentId, deletedAt: IsNull() } });
    if (!moment) throw new NotFoundException('Moment not found');
    if (new Date(moment.expiresAt) <= new Date())
      throw new BadRequestException('Moment has expired');
    if (moment.userId === userId) return { viewed: true };

    const existing = await this.momentViewRepo.findOne({ where: { momentId, viewerId: userId } });
    if (!existing) {
      const view = this.momentViewRepo.create({ momentId, viewerId: userId });
      await this.momentViewRepo.save(view);
      await this.momentRepo.increment({ id: momentId }, 'viewCount', 1);

      this.createMomentViewNotification(moment.userId, momentId, userId);
    }
    return { viewed: true };
  }

  private async createMomentViewNotification(ownerId: string, momentId: string, viewerId: string) {
    try {
      const viewer = await this.userRepo.findOne({ where: { id: viewerId }, select: ['fullName'] });
      const notif = this.notifRepo.create({
        userId: ownerId,
        type: 'moment_viewed',
        title: 'Someone viewed your Moment',
        body: `${viewer?.fullName || 'Someone'} viewed your Moment`,
        data: { momentId, viewerId },
        channel: 'in_app',
      });
      await this.notifRepo.save(notif);
    } catch (e) {
      console.error('Failed to create moment view notification:', e);
    }
  }

  async deleteMoment(userId: string, momentId: string) {
    const moment = await this.momentRepo.findOne({ where: { id: momentId, deletedAt: IsNull() } });
    if (!moment) throw new NotFoundException('Moment not found');
    if (moment.userId !== userId) throw new BadRequestException('Not your moment');
    await this.momentViewRepo.delete({ momentId });
    await this.momentRepo.softDelete(momentId);
    return { deleted: true };
  }

  async getMyMoments(userId: string, page = 1, limit = 20) {
    const [moments, total] = await this.momentRepo.findAndCount({
      where: { userId, deletedAt: IsNull() },
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    const user = await this.userRepo.findOne({ where: { id: userId }, select: ['id', 'fullName'] });
    return {
      moments: moments.map((m) => ({
        ...m,
        expired: new Date(m.expiresAt) <= new Date(),
        viewed: true,
        user: user || null,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async checkScamRisk(userId: string, targetUserId: string) {
    return this.scamDetector.analyzeConversation(userId, targetUserId);
  }

  async getIcebreakers(userId: string, targetUserId: string) {
    const userProfile = await this.profileRepo.findOne({ where: { userId } });
    const targetProfile = await this.profileRepo.findOne({ where: { userId: targetUserId } });
    const targetUser = await this.userRepo.findOne({ where: { id: targetUserId } });
    if (!targetProfile || !targetUser) throw new NotFoundException('Target user not found');

    const targetInterests = await this.profileInterestRepo.find({
      where: { profileId: targetProfile.id },
      relations: ['interest'],
    });
    const interestNames = targetInterests
      .map((pi) => pi.interest?.name)
      .filter((n): n is string => !!n);

    const candidateProfile = {
      userId: targetUserId,
      fullName: targetUser.fullName,
      age: targetUser.dateOfBirth ? this.calculateAge(targetUser.dateOfBirth) : 0,
      gender: targetProfile.gender || '',
      bio: targetProfile.bio || '',
      jobTitle: targetProfile.jobTitle || '',
      city: targetProfile.city || '',
      distanceKm: 0,
      verified: targetProfile.verified,
      completionPercentage: targetProfile.completionPercentage,
      photos: [],
      interests: interestNames,
      relationshipGoal: targetProfile.relationshipGoal || '',
    };

    const compatibility = await this.compatibilityEngine.score(userId, targetUserId);
    return this.icebreakerGenerator.generate(userProfile, candidateProfile, compatibility);
  }

  async getBehavioralAnalysis(userId: string) {
    this.validateUserId(userId);
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    const profile = await this.profileRepo.findOne({ where: { userId } });

    let riskScore = 0;
    const flags: string[] = [];

    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [likesGiven24h] = await Promise.all([
      this.likeRepo.count({ where: { userId, createdAt: MoreThan(oneDayAgo) } }),
    ]);

    if (likesGiven24h > 200) {
      flags.push('mass_messaging');
      riskScore += 0.4;
    }
    if (likesGiven24h > 100) {
      flags.push('like_spam');
      riskScore += 0.3;
    }
    if (profile && !profile.bio) {
      flags.push('no_bio');
      riskScore += 0.1;
    }

    const finalRisk = Math.min(riskScore, 1);
    return {
      riskScore: Number(finalRisk.toFixed(2)),
      flags,
      isSuspicious: finalRisk > 0.5,
      safetyScore: Math.round((1 - finalRisk) * 100),
    };
  }

  async checkToxicity(text: string) {
    return this.toxicityDetector.analyze(text);
  }

  async checkFakeProfile(userId: string) {
    this.validateUserId(userId);
    return this.fakeProfileDetector.analyze(userId);
  }

  async cleanupExpiredMoments() {
    const result = await this.momentRepo.delete({ expiresAt: LessThan(new Date()) });
    return { deleted: result.affected || 0 };
  }

  async cleanupOldMoments() {
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const result = await this.momentRepo.delete({ createdAt: LessThan(thirtyDaysAgo) });
    return { deleted: result.affected || 0 };
  }
}
