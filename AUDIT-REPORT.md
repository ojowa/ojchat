# OJChat Matchmaking Backend — Architecture & Security Audit

**Date:** 2026-11-26
**Scope audited:** `backend/apps/monolith` (auth gateway, matching service, AI candidate engine), `libs/common/entities`, `migrations/`, live Neon Postgres schema (verified against `information_schema`), and mobile API usage.
**Stack:** NestJS monolith + TypeORM + Neon Postgres, React Native 0.73 client, Vercel serverless entrypoint.

---

## 1. Executive Architecture Score: **3 / 10**

The codebase has good bones — clean monolith modularization, sensible unique indexes on swipe tables, helmet, throttling, request logging, event-driven side effects — but it is **not production-ready**. A single unauthenticated header-spoofing hole allows full account impersonation on every endpoint, the main feed ignores distance preferences entirely, exact GPS coordinates are shipped to clients, there is no caching layer of any kind (every swipe triggers ~10 sequential queries, every feed page 100+), and mutual-like detection is a non-transactional read-then-write race with a non-canonical unique constraint that permits both duplicate *and* missed matches. At 10k concurrent swipers the feed query alone (loading a user's entire swipe history into memory per request, `NOT IN` with thousands of parameters) will collapse the database.

---

## 2. Critical Vulnerabilities & Bottlenecks (Fix Immediately)

### 🔴 C1 — Total authentication bypass: `x-user-id` header spoofing (CVSS ~9.8)
**`gateway/middleware/auth.middleware.ts:26-31, 43-47`** + **`main.ts:60-65`**

The middleware **never rejects an unauthenticated request**:

```ts
if (!authHeader || !authHeader.startsWith('Bearer ')) {
  if (isPublic) { return next(); }
  return next();          // ← non-public path also proceeds! dead branch
}
...
catch {
  if (!isPublic) { return next(); }  // ← invalid token also proceeds
}
```

The bridge in `main.ts` only overwrites the header **if** a token was verified:

```ts
if (req.userId) { req.headers['x-user-id'] = req.userId; }  // else client's header survives
```

**Exploit:** `GET /v1/users/me` with `x-user-id: <victim-uuid>` and **no Authorization header** → controllers (`users.controller.ts:24`, `matching.controller`, payments, `deleteMe`…) read `@Headers('x-user-id')` and act as the victim. There is no `APP_GUARD` (only `ThrottlerGuard`, `app.module.ts:86`). This enables reading anyone's data, swiping/deleting as them, and account deletion.

### 🔴 C2 — Exact GPS coordinates leaked to every client
**`matching.service.ts:274-281`** spreads the raw entity: `profile: { ...profile, photos, interests }` where `Profile` includes `latitude`/`longitude` (`profile.entity.ts:25-26`, `decimal(10,7)` ≈ 11m precision) plus exact `dateOfBirth`, `jobTitle`, `company`, `school`. The AI feed also returns `distanceKm`. Clients should receive **age + distance bucket only**.

### 🔴 C3 — Distance preference is never enforced in the live feed
**`matching.service.ts:105-214` (`getFeed`)** applies age, gender, incognito, verified, relationship-goal filters — but **no distance filter at all** (the only `ST_Distance` is passport *ordering*). The mobile app uses exactly this endpoint (`matchApi.ts:17` → `MATCHING.FEED`). `maxDistanceKm` is only honored in `candidate.generator.ts` (AI engine), which the app doesn't call. Users see and are seen by people outside their radius.

### 🔴 C4 — Mutual-like match creation is racy and non-canonical
**`matching.service.ts:377-416, 437-447, 524-560, 585-609`** + **`match.entity.ts:4`**

- Read-then-write: `findOne(mutual)` → `save(match)` with **no transaction**.
- Unique index is `(user1Id, user2Id)` **without canonical ordering** → concurrent A↔B likes can insert both `(A,B)` and `(B,A)` (duplicate match rows, duplicate conversations, double notifications), or **both miss the window → no match at all** (silent lost "It's a Match!").
- `dailyLikes` limit is check-then-increment (`:371`, `:419`) → concurrent swipes bypass plan limits; the create-if-missing path (`:360-368`) races on `UNIQUE(userId,date)` → unhandled 500.

### 🔴 C5 — Swipe endpoints don't validate the target
**`like()` / `pass()` / `superlike()` (`matching.service.ts:354, 475, 500`)** never check that the target: exists, isn't blocked in either direction, isn't deleted/banned, or would pass the feed filters. A crafted request likes arbitrary user IDs (including users who blocked you), creating orphan rows and notification spam — paywall/visibility bypass by direct API call.

### 🟠 B1 — Feed loads unbounded tables into memory per request
**`matching.service.ts:110-118`**: `likeRepo.find({where:{userId}})` + passes + blocks — **no `take`** — then `u.id NOT IN (:...excludeIds)` with potentially thousands of bind parameters. A user with 5k swipes → 5k-parameter query, full array materialization, **on every feed page and every refresh**.

### 🟠 B2 — `IN (:...allIds)` full-table loads
- `:145-154` — loads **every verified profile's userId** into memory to filter one user.
- `:156-167` — same for relationship goals.
- `:170-183` — loads **every userId that has any photo**.

### 🟠 B3 — N+1 scoring: 100+ queries per feed page
**`matching.service.ts:284-298`**: `Promise.all(candidates.map(c => compatibilityEngine.score(...)))` — each score runs ≥5 queries (`compatibility.engine.ts:39-57,204`: 2 profile finds, prefs, interests, prompts…). 20 candidates ≈ **100+ queries per page**, plus plan lookups, boost lookups, and behavior tracking per swipe (~10 sequential queries/like at `:356-471`).

### 🟠 B4 — No caching layer whatsoever
Zero Redis/cache usage anywhere in `apps/` (`config.redis` exists but is unused). No deck pre-computation; every swipe and page pull hits Postgres with the heavy query above.

### 🟠 B5 — Missing indexes
- `blocks(blockedId)` — `blockedMe` query (`matching.service.ts:115`) has no usable index (`IDX_blocks_users` leads with `blockerId`).
- No composite feed index: `users(status, gender, dateOfBirth)` / partial `WHERE status='active' AND incognitoMode=false`.
- `profiles(userId, verified)`, `profiles(relationshipGoal)` for the `IN` filters.
- **No spatial index** (no PostGIS at all — `lat/lon` are `decimal`, Haversine runs in JS over loaded rows: `candidate.generator.ts:100-134`). Note: passport ordering uses `ST_SetSRID/ST_MakePoint/::geography` (`matching.service.ts:188-193`) — **PostGIS functions that will 500 if the extension isn't installed** (no migration creates it).

### 🟡 S1 — Side effects inline with the HTTP response
`eventEmitter.emit('notification.send'|'match.created')` (`:401, 450, 465`) uses sync EventEmitter2; `@OnEvent` handlers (push notification network I/O, conversation creation, Elo writes `await updateEloOnMatch` ×2) run inside the swipe request. No queue, no retry, no outbox — a slow Expo push call delays every swipe.

### 🟡 S2 — ValidationPipe is decorative
`main.ts:33-40` sets `whitelist/forbidNonWhitelisted`, but controllers accept `@Body() body: any` — no DTO classes → **zero input validation** on most mutating endpoints (mass assignment: e.g. `updateMe`/`updatePreferences` accept arbitrary keys).

### 🟡 S3 — Cold start / starvation
No newbie visibility boost in `getFeed` (boosts only reorder), no radius-expansion fallback, no re-circulation of passed users, no "deck empty" strategy — new users in sparse areas permanently see "No more profiles". Swagger `/docs` is public (information disclosure, low).

---

## 3. Database vs. Backend Boundary Review

| Currently in the **DB** that belongs in the **Backend** | Currently in the **Backend** that belongs in the **DB** |
|---|---|
| Nothing improper — DB is underused, not overused | **Haversine distance in JS** (`candidate.generator.ts:100-134`) → should be `ST_DWithin` on `geography` with a GIST index |
| | **Age/gender hard filters split across JS date-string math** (`matching.service.ts:123-125`) → should be a parameterized SQL range on an indexed column |
| | **Exclusion sets materialized in Node** (`:110-118`) → should be `NOT EXISTS` anti-joins executed by the planner |
| | **Verification/goal/photo "filters" as giant `IN(list)`** → should be SQL `EXISTS` subqueries or joins |
| | **Compatibility scoring N+1 in request path** → belongs in backend service **precomputed asynchronously** (batch/worker), served from cache |
| | **Mutual-like detection via app-level read-then-write** → belongs in DB as canonical `UNIQUE` constraint + atomic upsert |
| | **Daily like counters via check-then-increment** → belongs in DB as `INSERT ... ON CONFLICT DO UPDATE ... WHERE count < limit RETURNING` |
| | **Deck/ranking state** → belongs in backend cache (Redis), invalidated by DB events |

**Correct division to aim for:** DB = storage, hard filters (age/gender/distance/blocked/swiped via indexed SQL), uniqueness constraints, atomic counters. Backend = scoring/ranking, deck caching, side-effect orchestration, privacy redaction.

---

## 4. Refactored Code & Schema Fixes

### 4.1 — Kill the auth bypass (do first; ~10 lines)

```ts
// gateway/middleware/auth.middleware.ts
use(req: Request, _res: Response, next: NextFunction) {
  const url = (req as any).originalUrl || req.url;
  const isPublic = this.publicPaths.some((p) => url.startsWith(p));

  // Never trust a client-supplied identity header — strip it unconditionally.
  delete req.headers['x-user-id'];

  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.split(' ')[1] : null;

  if (!token) {
    if (isPublic) return next();
    return next(new UnauthorizedException('Authentication required'));
  }
  try {
    const payload: any = jwt.verify(token, process.env.JWT_SECRET!);
    if (payload?.sub) (req as any).userId = payload.sub;
    return next();
  } catch {
    if (isPublic) return next();
    return next(new UnauthorizedException('Invalid or expired token'));
  }
}
```
Plus a belt-and-braces `APP_GUARD` (`JwtAuthGuard` reading `req.userId`) so new routes are secure by default, and delete the client's header in `main.ts` before the bridge (`delete req.headers['x-user-id']; if (req.userId) ...`).

### 4.2 — Atomic, canonical match creation

```sql
-- Migration: canonical match uniqueness (safe for concurrent A<->B swipes)
CREATE UNIQUE INDEX "IDX_matches_canonical"
  ON "matches" (LEAST("user1Id","user2Id"), GREATEST("user1Id","user2Id"))
  WHERE "isActive" = true;
```
```ts
// matching.service.ts — replace all four match-creation blocks
const [a, b] = [likerId, likedId].sort();           // canonical order
const match = await this.matchRepo
  .createQueryBuilder()
  .insert()
  .into(Match)
  .values({ user1Id: a, user2Id: b, isActive: true, matchedAt: () => 'NOW()' })
  .orIgnore()                                        // ON CONFLICT DO NOTHING
  .returning(['id', 'conversationId'])
  .execute();

if (!match.raw[0]) return { liked: true, matched: false }; // other side already created it
// emit match.created + Elo updates ONLY when raw[0] exists
```
Wrap the mutual-like check + like insert in `dataSource.transaction()` so A and B can't both observe a half-state.

### 4.3 — Atomic daily limits (race-proof paywall)

```ts
const res = await this.dailyLikeRepo.query(
  `INSERT INTO daily_likes ("userId", date, "likesGiven", "superLikesGiven")
   VALUES ($1, CURRENT_DATE, 0, 0)
   ON CONFLICT ("userId", date) DO UPDATE
     SET "likesGiven" = daily_likes."likesGiven" + 1
   WHERE daily_likes."likesGiven" < $2
   RETURNING *`, [likerId, planInfo.dailyLikesLimit]);
if (!res[0]) throw new BadRequestException('Daily like limit reached');
```

### 4.4 — PostGIS + hard distance filtering (DB does filtering)

```sql
-- Migration
CREATE EXTENSION IF NOT EXISTS postgis;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS location geography(Point, 4326);
UPDATE profiles SET location = ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)::geography
 WHERE latitude IS NOT NULL AND longitude IS NOT NULL;
CREATE INDEX IF NOT EXISTS IDX_profiles_location_gist ON profiles USING GIST (location);
-- supporting feed indexes
CREATE INDEX IF NOT EXISTS IDX_users_feed ON users (status, gender, "dateOfBirth")
  WHERE status = 'active' AND "incognitoMode" = false;
CREATE INDEX IF NOT EXISTS IDX_blocks_blocked ON blocks ("blockedId");
CREATE INDEX IF NOT EXISTS IDX_profiles_user_verified ON profiles ("userId") WHERE verified = true;
```
```sql
-- Distance becomes an indexed pre-filter (ST_DWithin uses the GIST index)
AND ST_DWithin(p.location, $myLocation, $maxDistanceKm * 1000)
```
Haversine stays only as a cheap tie-breaker for *sorting*, computed on the already-filtered page.

### 4.5 — Feed exclusions as anti-joins (no more in-memory ID arrays)

```sql
-- replaces: u.id NOT IN (:...excludeIds) fed by 4 full-table loads
AND NOT EXISTS (SELECT 1 FROM likes  l WHERE l."userId" = :me AND l."likedUserId" = u.id)
AND NOT EXISTS (SELECT 1 FROM passes p WHERE p."userId" = :me AND p."passedUserId" = u.id)
AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b."blockerId" = :me AND b."blockedId" = u.id)
                                    OR    (b."blockedId" = :me AND b."blockerId" = u.id))
```
And move the verified/goal/photo `IN(...)` lists into `EXISTS` subqueries against `profiles`.

### 4.6 — Two-way hard filtering (candidate's prefs apply too)

```sql
-- candidate must also satisfy the *viewer's* profile gender/age prefs
AND EXISTS (
  SELECT 1 FROM user_preferences cp
  WHERE cp."userId" = u.id
    AND (cp."showMe" = 'everyone' OR cp."showMe" = :myGender)
    AND EXTRACT(YEAR FROM AGE(u."dateOfBirth")) BETWEEN cp."ageMin" AND cp."ageMax"
)
```
(Reverse direction is already enforced for the *requester*; this closes the "I see people who don't want to see me" leak.)

### 4.7 — Privacy redaction (backend owns serialization)

```ts
private redact(p: Profile & { photos?: any[]; interests?: any[] }) {
  const { latitude: _lat, longitude: _lon, ...rest } = p;
  return { ...rest, age: this.ageFrom(p.dateOfBirth), dateOfBirth: undefined,
           distanceKm: this.distanceMeters(p.location, myLoc) / 1000 };
}
```
Never return `latitude`, `longitude`, exact DOB, `company`, or `school` in feed payloads.

### 4.8 — Deck caching (Redis) + stale-queue handling

```ts
// key: deck:{userId} — sorted set of candidateIds scored at refill time
async getDeckPage(userId: string, page: number) {
  const start = page * PAGE, stop = start + PAGE - 1;
  let ids = await redis.zrange(`deck:${userId}`, start, stop);
  if (ids.length < PAGE) { await this.refillDeck(userId); ids = await redis.zrange(...); }
  // stale-queue guard: re-validate visibility before serving
  const visible = await this.filterVisible(userId, ids);   // blocks/deactivated/deleted via NOT EXISTS
  return this.loadAndRedact(visible);
}
async onBlockOrDelete(a: string, b: string) {
  await redis.zrem(`deck:${a}`, b); await redis.zrem(`deck:${b}`, a); // invalidate both directions
}
```
Refill runs **off the request path** (cron/after-swipe async), applying the SQL of 4.4–4.6 and scoring once. Cold start: new users get a `newbie` score boost + radius fallback (radius → 1.5× → country) until the deck empties, then a "expand search" state instead of a dead end.

### 4.9 — Decouple side effects
Make `@OnEvent` handlers run via an outbox/queue (BullMQ + Redis, or at minimum `@AsyncEventEmitter`): push notifications, Elo updates, deck refill, analytics. The swipe transaction commits → HTTP 200 in <50ms; workers do the rest with retry.

---

## 5. Step-by-Step Remediation Plan

| # | Status | Priority | Action | Effort |
|---|---|---|---|---|
| 1 | ✅ **DONE** (`e5b482e`) | 🔴 **P0 — today** | Fix auth middleware: reject unauthenticated non-public routes + strip client `x-user-id` (§4.1). Add `APP_GUARD`. | <1h |
| 2 | ✅ **DONE** (`63b3e45`) | 🔴 **P0 — today** | Stop leaking `latitude`/`longitude`/exact DOB in `getFeed` + AI feed (§4.7) | 1h |
| 3 | ✅ **DONE** | 🔴 **P0 — this week** | Add block/existence/target-visibility checks to `like/pass/superlike` (C5) | 2h |
| 4 | ✅ **DONE** | 🔴 **P0 — this week** | Canonical match upsert + partial unique index + transaction (§4.2); atomic daily counters (§4.3) | 3h |
| 5 | ✅ **DONE** | 🟠 **P1** | PostGIS migration + `ST_DWithin` distance filter in `getFeed` — fixes C3 + B5 together (§4.4). Verify/enable `postgis` extension first (passport query already assumes it) | 4h |
| 6 | ✅ **DONE** | 🟠 **P1** | Replace in-memory exclusion arrays & `IN(allIds)` with `NOT EXISTS`/`EXISTS` anti-joins (§4.5); add missing indexes | 4h |
| 7 | ✅ **DONE** | 🟠 **P1** | Redis deck cache with stale-queue invalidation on block/delete/match (§4.8) | 2–3d |
| 8 | ✅ **DONE** | 🟡 **P2** | Move compatibility scoring + Elo off the request path; async side effects via outbox queue (§4.9); deck refill moved off-path | 2d |
| 9 | ✅ **DONE** | 🟡 **P2** | Two-way preference filtering (§4.6); DTO validation on all mutating endpoints (S2) | 2d |
| 10 | ✅ **DONE** | 🟡 **P3** | Cold-start newbie boost + radius fallback; throttle/lock Swagger `/docs` in production | 2d |

### Remediation log

**Fix #1 — Auth bypass (C1)** · commit `e5b482e`
- `gateway/middleware/auth.middleware.ts` rewritten: client `x-user-id` is **always** stripped; requests without a valid token are rejected on every non-public path; admin tokens (`ADMIN_JWT_SECRET`) pass through with an `isAdminToken` flag because the admin controller self-authenticates per route.
- New `gateway/guards/jwt-auth.guard.ts` registered as `APP_GUARD` (defense in depth — no `/v1` route can execute without a verified identity).
- `main.ts` bridge now strips the header before conditionally re-setting it from the verified token.
- 12 new regression tests (`auth.middleware.spec.ts`).

**Fix #2 — Privacy redaction (C2)** · commit `e5b482e`+1
- New single source of truth for profile serialization: `libs/common/src/privacy/profile-redactor.ts` (`redactProfile`, `redactUserSummary`, `calculateAge`, `distanceBucket`).
- `getFeed` no longer spreads the raw `Profile` entity — it now emits a redacted profile (no `latitude`, `longitude`, exact `dateOfBirth`, `company`, `school`) plus a server-derived `age`.
- `GET /users/:id` (public profile) is redacted the same way (exact GPS + DOB removed; `age` added; employment kept for this single deliberate view), and now returns the profile's interests.
- `GET /search/users` (bulk listing) is redacted with the strict policy (employment stripped).
- Mobile updated: `SwipeableCard` and `UserProfileScreen` read the server-derived `age`; `types/match.ts` gained `age` and a `FeedUser` projection.
- Test infra fix: Jest could not resolve `@app/common/*` (module `moduleNameMapper` does not support regex capture groups) — replaced with `jest.resolver.js` mirroring the tsconfig path aliases.
- 14 new tests (`profile-redactor.spec.ts`, `users.service.spec.ts`, `search.service.spec.ts`).

**Fix #3 — Swipe target validation (C5)**
- New `MatchingService.validateSwipeTarget(actorId, targetId)` runs before any like/pass/super-like row is written. It enforces:
  - the target id is a valid UUID (otherwise a malformed id reached the driver and produced a 500),
  - the caller and the target both exist,
  - neither party is `suspended` / `banned` / `deactivated` (`pending_verification` is deliberately allowed — registration creates accounts in that state and only the email OTP promotes them to `active`),
  - **no block in either direction** — you can no longer like/pass someone who blocked you,
  - the target actually has an active profile to swipe on.
- Discovery preferences (age/gender/verified-only/…) are intentionally **not** enforced here: they are discovery filters, not access control, and enforcing them would break the legitimate "search a person → open their profile → like them" flow. Two-way preference filtering stays in item #9.
- `like()` / `superlike()` were reordered so the idempotency check runs **before** the quota check: re-liking somebody already liked no longer consumes quota and no longer fails with "limit reached" when the user is already at their limit (the app retries likes after a flaky connection). The limit message also showed `limit/limit` before — it now shows the real count.
- Mobile: swipe failures are surfaced (`Alert` with the server message) and the card is restored instead of staying stuck off-screen; `SwipeableCard` now resets its drag transform when the profile changes, so the next card is actually visible after a drag-swipe.
- 18 new tests (`matching.service.spec.ts`).

**Fix #4 — Canonical match upsert + atomic daily counters (C4)**

*The live database was inspected first, and the problem turned out to be worse than reported:* the `public` schema had **no unique index at all** on `matches(user1Id,user2Id)`, `likes(userId,likedUserId)`, `passes(userId,passedUserId)` or `daily_likes(userId,date)` — only the primary keys. (A legacy `matching` schema with snake_case columns still exists in the same database but is not used by the monolith.) So duplicate matches, duplicate likes and split daily-counter rows were all possible, and the quota check read one counter row while the increment hit another.

- **Migration `1795730000000-CanonicalMatchUniqueness`** (applied to the live DB):
  - normalises every match row to canonical order (`user1Id < user2Id`), removes self-matches and duplicate rows (keeping an active row over an inactive one, then the oldest),
  - deduplicates likes/passes and **merges** duplicate daily-counter rows by summing them (no quota is lost),
  - creates the unique indexes the service depends on: `IDX_matches_canonical` (unique on `LEAST(user1Id,user2Id), GREATEST(user1Id,user2Id)` where `isActive`, so an unmatch can still be followed by a fresh match), `IDX_likes_user_liked`, `IDX_passes_user_passed`, `IDX_daily_likes_user_date`, `IDX_blocks_users`.
  - Verified on the live DB: a duplicate like, a duplicate match in the *same* order and a duplicate match in the *reversed* order are all rejected.
- **Service** — `like()` / `superlike()` now run in a single transaction that:
  1. **locks both participant rows** (`SELECT … ORDER BY id FOR UPDATE`) so two users swiping each other at the same instant are serialised. Without it both sides can observe a half-state and *silently lose* the match — the audit's worst outcome. The deterministic lock order prevents deadlocks;
  2. reserves the daily quota with a **single conditional upsert** (`INSERT … ON CONFLICT DO UPDATE … WHERE counter + delta <= limit`) — the old read-then-increment let concurrent swipes exceed the plan limit, and the create-if-missing path raced into a 500;
  3. inserts the like idempotently (`ON CONFLICT DO NOTHING`);
  4. creates the match with one atomic statement (`INSERT … SELECT … WHERE both likes exist … ON CONFLICT DO NOTHING RETURNING`) — it can only ever create one match row, and `match.created` is emitted only by the side that actually created it, so the conversation and the notifications are created exactly once.
- `undo()` / `rewind()` give quota back with `GREATEST(0, counter - 1)` so a counter can never go negative.
- `pass()` inserts idempotently as well.
- **Verified against the live database with real concurrent transactions:**
  - simultaneous mutual likes A↔B → **exactly one** match row (never 0, never 2),
  - 10 concurrent likes against 10 different targets with a limit of 5 → **exactly 5** likes recorded and 5 refused, one counter row,
  - 10 concurrent identical likes → **one** like row.
- 24 tests in `matching.service.spec.ts` (validation + transactional behaviour).

**Fix #5 — PostGIS + hard distance filtering (C3 + B5)**

*The live database was inspected first, and three latent production bugs turned up:*

1. **The `postgis` extension was not installed** (it was available: 3.5.7). Every PostGIS function call failed with `type "geography" does not exist` — so the feed's passport ordering was a **live 500** for every user with passport mode enabled, and a fresh database would have failed the same way (no migration created the extension).
2. **`users` has no `latitude`/`longitude` columns at all** — location lives on `profiles`. The passport ordering ordered by `u.longitude`/`u.latitude`, a second independent error (`column u.longitude does not exist`).
3. **The distance preference was never enforced** — `user_preferences.maxDistanceKm` (default 50) was only read by the AI candidate generator, which the app does not call. Users saw, and were seen by, people outside their radius (C3).

- **Migration `1795740000000-PostGISLocationAndFeedIndexes`** (applied to the live DB):
  - installs PostGIS explicitly into `public` (`CREATE EXTENSION … SCHEMA public`) so the unqualified `geography` type and the `ST_*` functions resolve with the app's search_path (`"$user", public`) — PostGIS' default schema is not in it;
  - adds `profiles.location geography(Point, 4326)`, backfilled from the existing latitude/longitude columns;
  - adds a **BEFORE INSERT/UPDATE trigger** that keeps `location` in sync, so a user who moves is re-indexed automatically instead of silently going stale;
  - adds the **GIST spatial index** `IDX_profiles_location_gist` — this is what makes `ST_DWithin` an indexed pre-filter instead of a table scan;
  - adds the supporting feed indexes: `IDX_users_feed` (partial, on the exact rows the feed scans), `IDX_blocks_blocked` (the reverse-direction block lookup had no usable index), `IDX_profiles_verified`, `IDX_profiles_relationship_goal`, `IDX_photos_profile`.
- **Service (`getFeed`)**:
  - joins `profiles` up front (the feed candidate *is* a profile row — this also stops the page from wasting slots on users that are discarded in JS);
  - enforces the radius in the database: `ST_DWithin(p.location, <origin>, maxDistanceKm * 1000)`. The origin is where the user is browsing from — the passport location while passport mode is on, otherwise their own profile location. `globalDiscovery` is the explicit opt-out ("show me everyone"), so no radius is applied for those users;
  - candidates who never shared a location are **kept** (their distance is simply unknown) rather than silently disappearing from every feed;
  - fixes the passport ordering to use `p.location` — and, because TypeORM resolves a raw `ORDER BY` expression as `alias.property` (which fails for a function call and breaks the paginated "distinct ids" query it builds for joins), the expression is now selected under an alias (`passport_distance`) and ordered by that alias;
  - returns a **coarse distance bucket** (`"< 1 km"`, `"10-25 km"`, …) per candidate — never coordinates, never an exact distance. `haversineDistanceKm()` was added next to `distanceBucket()` for the already-filtered page.
- **Verified against the live database:**
  - `EXPLAIN` of the real feed query shows `Bitmap Index Scan on "IDX_profiles_location_gist"` — the radius is an indexed pre-filter;
  - a profile moved ~20 km away is **excluded at a 1 km radius and included at a 50 km radius**, and the trigger moved its `location` with it;
  - the passport ordering query now executes (it used to be a 500);
  - the whole app boots (`app.init()`) and an end-to-end smoke test passes **12/12**: public paths reachable, protected paths rejected without a token, a spoofed `x-user-id` cannot bypass auth, the feed returns candidates with no raw coordinates and a distance bucket, and an admin token still passes the auth layer.
- 13 new tests (7 in `matching.service.spec.ts`, 6 in `profile-redactor.spec.ts`).

**Critical follow-up found while fixing #5 — the entity metadata was broken by fix #4**

Fix #4 renamed the unique indexes in the entity decorators to `@Index('IDX_likes_user_liked', { unique: true })`. TypeORM's `@Index` overload with a **name** requires the column list as the second argument (`@Index(name, fields, options)`); without it the decorator registers an index with **no columns**, and TypeORM then throws `this.givenColumnNames is not a function` while building the metadata — **the backend crashes on boot**. The unit tests did not catch it because they mock the repositories and never build real metadata.

- Fixed in `like`, `pass`, `daily-like` and `block` entities: `@Index('IDX_likes_user_liked', ['userId', 'likedUserId'], { unique: true })`.
- Added `libs/common/src/entities/entities-metadata.spec.ts`, which builds the **real** TypeORM metadata for every entity (exactly like the app does) and asserts the four named unique indexes exist on the right columns. The test fails with the old decorator and passes with the fix — a broken decorator can no longer reach production.

### 🟠 Production incident — the admin panel logged in but never loaded any data (regression introduced by fix #1)

**Symptom:** `https://ojchat.vercel.app` authenticates successfully, but every data screen (user list, dashboard, reports) stays empty and the console shows a network error. The mobile app was unaffected.

**Root cause — middleware ordering.** In `main.ts` the auth middleware was registered *before* `app.enableCors(...)`:

```ts
app.use(authMiddleware.use.bind(authMiddleware));   // line 55  ← ran first
...
app.enableCors({ ... });                              // line 71  ← ran second
```

Browsers do **not** send the `Authorization` header on a CORS preflight — the `OPTIONS` request is sent bare, and only the real (credentialed) request carries the token afterwards. Fix #1 made the auth middleware reject unauthenticated requests on every non-public path, so it rejected the preflight with **401 and no CORS headers**. The browser then blocked the real `GET /admin/users` outright, before it was ever sent. The login request itself is a public path, so it succeeded — which is exactly why the panel looked "logged in but empty".

This was invisible to the API smoke tests because **React Native does not enforce CORS** — only browsers do.

**Fix:**
- `app.enableCors(...)` is now registered **before** the auth middleware (and only once), so preflights are answered by the CORS layer before auth ever sees them.
- `AuthMiddleware` now passes `OPTIONS` requests straight through (a preflight carries no credentials and can never satisfy authentication).
- `JwtAuthGuard` likewise allows `OPTIONS`, so the global guard cannot reject a preflight if the middleware is ever reordered.
- The CORS `origin` callback no longer **throws** for a disallowed origin — throwing turned a blocked cross-origin call into a **500**; it now returns `false`, so the header is simply omitted and the browser blocks the call cleanly.

**Verification:**
- Live deployment before the fix: `OPTIONS /v1/admin/users` → **401, no CORS headers** (reproduced directly against `https://ojchat-backend.vercel.app`).
- Local build after the fix: preflight → **204** with `Access-Control-Allow-Origin: https://ojchat.vercel.app` and `Authorization` allowed; a disallowed origin gets **no** ACAO header and no 500; anonymous calls to protected routes are still rejected (401); the full `login → GET /admin/users` flow returns 7 users with CORS headers present.
- Added `backend/scripts/verify-admin-web.ts` (`npm run verify:admin-web`) — a deployment check that replays the browser sequence against any target (`API_BASE`, `ADMIN_WEB_ORIGIN`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`). It **currently reports the live deployment as still failing**, because the backend has not been rebuilt/redeployed yet; it goes green once that happens.
- 7 new regression tests (`main.spec.ts` asserts the CORS-before-auth ordering statically; `auth.middleware.spec.ts` and `jwt-auth.guard` cover the `OPTIONS` pass-through).

**Fix #6 — Feed anti-joins, and the schema drift that blocked them (B1 + B2 + B5)**

*The live database was inspected first, and the rewrite could not even be written until a deeper problem was found.*

**The schema drift.** `users.id` is a `uuid`, and the initial schema migration (`1724000000000`) declares every user id column as `uuid`. But the live database predates that migration and was created outside it — `CREATE TABLE IF NOT EXISTS` silently skipped the existing tables — so the swipe tables kept `character varying` id columns:

| table | columns | intended | live (before) |
|---|---|---|---|
| `likes` | `userId`, `likedUserId` | uuid | varchar |
| `passes` | `userId`, `passedUserId` | uuid | varchar |
| `blocks` | `blockerId`, `blockedId` | uuid | varchar |
| `matches` | `user1Id`, `user2Id`, `conversationId` | uuid | varchar |
| `daily_likes` | `userId` | uuid | varchar |
| `boosts` | `userId` | uuid | varchar |

The drift was papered over with explicit `::varchar` casts in the service SQL. That works for *parameter* comparisons, but not for **column-to-column** comparisons — which is exactly what an anti-join needs (`l."likedUserId" = u.id`):

```
operator does not exist: character varying = uuid
```

This is the same error class already fixed for `profiles."userId"` (`1795720000000-FixProfilesUserIdType`).

**Migration `1795760000000-AlignSwipeIdTypesToUuid`** (applied to the live DB) aligns those 11 columns with `users.id`:
- every existing value was verified to be a valid uuid first, and the migration **re-checks inside the database and aborts** rather than corrupting data if that is ever no longer true;
- `IDX_matches_canonical` is an **expression** index on `LEAST("user1Id","user2Id")`, and Postgres re-validates index expressions while the columns are being retyped — `LEAST(uuid, character varying)` is not a valid expression — so the index is dropped before the retype and recreated afterwards;
- **verified after the migration:** all 11 columns report `uuid`, the canonical index is restored, and a duplicate match in the *reversed* order is still rejected by it;
- the entity decorators were updated to `@Column({ type: 'uuid' })` so the metadata matches the database, and the `::varchar` casts were removed from the service SQL (an explicit varchar cast cannot be assigned to a uuid column).

**Migration `1795750000000-FeedAntiJoinIndexes`** (applied to the live DB) adds the one index that was genuinely missing. `IDX_users_feed` is `(status, gender, dateOfBirth) WHERE status='active' AND "incognitoMode"=false` — perfect when the viewer filters by gender, but when `showMe = 'everyone'` (the default) `gender` is unconstrained, so `dateOfBirth` can no longer serve as an index range. `IDX_users_feed_dob` on `("dateOfBirth")` with the same partial predicate covers that path. Every other index the anti-joins need was already present and was verified on the live database (`IDX_likes_user_liked`, `IDX_passes_user_passed`, `IDX_blocks_users`, `IDX_blocks_blocked`, `IDX_photos_profile`, `UQ(profiles.userId)`).

**Service (`getFeed`)** — the unbounded loads are gone:
- **B1** — the four unbounded `find()` calls (every like, pass and block of the viewer, no `take`) and the `NOT IN (:...excludeIds)` list are replaced by four correlated `NOT EXISTS` anti-joins, each satisfiable with a single index lookup. The two block directions are **separate** probes on purpose: one `OR`-condition would force a `BitmapOr` over both indexes and is far less predictable. The AI candidate generator (`ai/candidate.generator.ts`) got the same treatment — and it had a latent bug on top: the exclusion was applied in JS *after* the `LIMIT`, so the page could come back short even when plenty of eligible candidates existed.
- **B2** — the three full-table loads are gone: "verified only", "relationship goal" and "has photos" are now predicates on the already-joined profile row (`p."verified" = …`, `p."relationshipGoal" = …`) and an indexed `EXISTS` against the candidate's own profile (`EXISTS (SELECT 1 FROM "photos" ph WHERE ph."profileId" = p.id)`). The old code had to special-case an empty list with `1 = 0` because `IN ()` is invalid SQL.
- the boost lookup was scanning **every active boost on the platform** on every feed request purely to test the membership of 20 ids — it is now scoped to the page.

**A latent pagination bug found and fixed along the way.** The feed had **no `ORDER BY` at all** unless passport mode was on, so `LIMIT`/`OFFSET` walked an arbitrary order: the same user could appear on two pages or on none, and a refresh reshuffled the deck. The feed now orders by `dateOfBirth DESC` (served straight from `IDX_users_feed_dob`, so no extra sort), with `dateOfBirth DESC` as a tiebreaker in passport mode so equal-distance rows keep a stable order.

*(Implementation note: `orderBy()` takes an `alias.property` path, not a raw SQL fragment — `u."dateOfBirth"` is looked up as a property literally named `"dateOfBirth"` and fails with "Cannot read properties of undefined". The correct form is `u.dateOfBirth`.)*

**Verified against the live database:**
- **the rewrite is behaviour-preserving** — the old `NOT IN` query and the new anti-join query were run side by side for every active viewer across 6 filter combinations (no gender / male / female × no radius / 50 km radius): **42 query pairs, identical result sets**;
- `EXPLAIN` of the new query shows `Bitmap Index Scan on "IDX_profiles_location_gist"` for the radius and `Index Only Scan using "IDX_blocks_users"` with `Index Cond: (blockerId = $1 AND blockedId = u.id)` for the block probes;
- end-to-end against a booted app: the feed returns **200** with candidates, no raw coordinates and a coarse distance bucket; **page 2 never repeats page 1**, and repeating page 1 returns exactly the same candidates;
- the passport-ordering and gender-filter paths (the branches that were live 500s before fix #5) both return **200**.

**Tests:** 6 new in `matching.service.spec.ts` (the exclusion sets are never loaded into memory, the four anti-joins are present, no `IN (:…)` list is ever built, the feed has a deterministic order, the boost lookup is page-scoped) and 6 new in `entities-metadata.spec.ts` (the id columns of `Like`/`Pass`/`Block`/`DailyLike`/`Match`/`Boost` are typed `uuid`, so the drift cannot come back). Suite: **101 tests, 11 suites, all green**; typecheck and build clean.

---

**Fix #7 — Redis deck cache (B3 + B4 + §4.8)**

*The feed's cost was measured before anything was written, and the measurement decided the design.*

**The measurement.** The compatibility scoring is the expensive part of the feed, not the candidate query. Against the live Neon database:

| operation | cost |
|---|---|
| `compatibilityEngine.score()` for one candidate | **826 ms** (~5 queries) |
| `enhancementService.calculateOverallScore()` for one candidate | **2 587 ms** (~7 queries) |
| both, for one candidate | **~3.4 s** |
| a full feed page (20 candidates) | **~8–10 s** |

So a deck that pre-scored 100 candidates at fill time would have cost *minutes* on the request path. **The deck therefore caches the candidate order eagerly and the compatibility score lazily**: a candidate is scored the first time it is actually served, and never again while the deck lives.

**`apps/monolith/src/cache/redis.service.ts` — the client.**
- `ioredis@5.11.1`, provider-agnostic: it speaks the standard `redis://` protocol, so Upstash, Redis Cloud or a self-hosted Redis all work through the same `REDIS_URL`.
- **Redis is optional.** With no `REDIS_URL` (and no `REDIS_HOST`) the service logs one warning and every method becomes a safe no-op — the feed falls back to Postgres and behaves exactly as before. A cache outage must never take the feed down: every command is wrapped, failures are swallowed, and `maxRetriesPerRequest: 2` makes a dead cache fail fast instead of stalling the request that was only trying to read from it.
- `lazyConnect` + a per-command connection check: a cold serverless start does not open a socket that may never be used, and the client is created once per app instance (the Vercel entrypoint reuses the app across invocations), so the connection is reused rather than re-established per request.

**`apps/monolith/src/modules/matching/deck-cache.service.ts` — the deck.**

| key | type | contents |
|---|---|---|
| `deck:{userId}` | sorted set | member = candidate id, score = `-seq` |
| `deck:{userId}:payload` | hash | candidate id → JSON `{compatibility, overallScore}` |
| `ojchat:deck:seq` | counter | global, monotonically increasing sequence |

- **The score is a global sequence, not the deck size or the candidate's rank.** The deck shrinks every time a candidate is swiped or blocked; a size-derived score would then collide with the score of a surviving entry and silently reorder it. A global sequence is stable under removals — new entries always land at the end and the relative order of the survivors never changes.
- The payload hash is **per viewer**, because the compatibility score is viewer-relative (it compares the viewer with the candidate) — a payload can never leak between users.
- TTL **15 min** on both keys; deck size **100** candidates.
- `replaceDeck` keeps the payloads of the candidates that survive a refill and only drops the ones that left the deck — a refill must not throw away work that is still valid.

**`MatchingService.getFeed` — two paths, one set of rules.**

The whole candidate query (age range, gender, distance, block/like/pass anti-joins, account state, premium-only filters, deterministic ordering) was extracted into one builder, `buildCandidateQuery(ctx, opts)`. It has exactly three callers:

1. **the database path** — the original implementation, unchanged;
2. **the deck refill** — the same query over a larger window (100 candidates, *not* scored);
3. **the stale-queue guard** — the same query, restricted to the ids that are in the deck.

Because all three go through the same builder, **a cached candidate can never be visible under rules that a fresh query would have rejected.**

**The stale-queue guard (audit §4.8).** The deck is only ever a *hint*. Before a cached candidate is served it is re-validated against the database with the very same query that produced it — so a block, a like, a pass, a deactivation or a changed preference takes effect immediately, even if the invalidation event was missed. Candidates that fail the guard are removed from the deck. The window is read `limit + 10` deep so a page is still full after a few candidates are dropped.

**Invalidation** (the events that keep the deck small and fresh — correctness comes from the guard):

| event | action |
|---|---|
| like / pass / superlike | `removeCandidate(viewerId, targetId)` |
| block / unblock | `invalidatePair(a, b)` — both directions |
| unmatch | `invalidatePair(a, b)` — both directions |
| undo / rewind | `invalidate(userId)` — the undone candidate is visible again and must be rediscovered |
| account deletion | `invalidate(userId)` |

**Verified against the live database** (the deck was driven by an in-memory Redis with the exact semantics of the real one, wired into the real service against the live Neon database):

| check | result |
|---|---|
| cold deck (query + score + cache) | 10 329 ms |
| **warm deck (cache hit, no re-scoring)** | **3 379 ms — 3.1× faster** |
| warm deck returns the *same* candidates as the cold deck | ✅ |
| the compatibility payload was cached and **reused** by the warm request | ✅ |
| the candidate query was **not** re-run on the warm request | ✅ |
| the deck has its 15-minute TTL | ✅ |
| **stale-queue guard**: a candidate blocked *directly in the database* (no cache event) is dropped from the next response | ✅ |
| no coordinate leaks, coarse distance bucket | ✅ |
| **fallback with `REDIS_URL` unset**: feed returns 200, page 2 never repeats page 1, repeating page 1 is stable, no coordinate leaks | ✅ |

**Tests:** a new `deck-cache.service.spec.ts` (14 tests — the no-op fallback when Redis is unconfigured, the ordering, the pages, the payload cache, the corrupt-payload tolerance, the removal, the pair invalidation, the survival of payloads across a refill, the TTL) and 10 new in `matching.service.spec.ts` (the database fallback, a cache hit that does **not** re-score, scoring only the candidates without a cached payload, the stale-queue guard dropping an invisible candidate, the guard running the same filters as the candidate query, the deck being filled when cold, the bounded refill, and the invalidation on swipe/unmatch/undo). Suite: **125 tests, 12 suites, all green**; typecheck and build clean.

**Two things this fix deliberately did *not* do.**
- **The refill is not yet off the request path.** §4.8 wants it on a cron/worker; that is fix #8 (async side effects). The refill here is a single query and it only happens when the deck is cold.
- **A known dead term in the ranking was left alone.** The interest-overlap component of the blend is always `0`: the viewer's own interests are never loaded (`profileInterests` only contains the *candidates*' interests, so the filter can never match the viewer's profile id). The behaviour is preserved exactly as it is today and the bug is marked in the code — the fix belongs with the two-way preference filtering of step #9, where the viewer's interests are loaded anyway.

**Still to do before the cache does anything in production:** provision a shared Redis (Upstash via the Vercel Marketplace, or Redis Cloud) and set `REDIS_URL` on the backend's Vercel project. Vercel functions are ephemeral and there is more than one of them, so an in-process cache would be worthless. Until then the feature is dormant and the feed behaves exactly as it did before.

---

**Fix #8 — Decouple side effects via outbox queue (§4.9)**

Side effects of a swipe (Elo updates ×2 on a match, behavior tracking, notifications, match-created conversation setup, deck refills) used to run *inside* the swipe request after the transaction committed — a slow push call or Elo recalculation delayed every swipe. They now run off the request path:

- **New `Outbox` entity** (`libs/common/src/entities/outbox.entity.ts`) + migration `1795770000000-OutboxTable`. Every side effect is written to `outbox` (*inside the swipe's transaction*) so the swipe and its side effects commit atomically. Rows transition `pending → processed` or `pending → failed` (retried up to `maxAttempts`); nothing is ever deleted, so nothing is ever lost.
- **`OutboxService`** (`modules/matching/outbox.service.ts`): `enqueue(events, manager?)` persists rows (transaction-aware), `findPending(limit)` pages the oldest pending rows, `markProcessed`/`markFailed` drive the retry lifecycle.
- **`MatchingService.like/pass/superlike`** no longer await `enhancementService.updateEloOnMatch`, `trackBehavior`, `notification.send` (via `eventEmitter`) or the match-events handlers. Instead they enqueue outbox rows (`match.created`, `elo.update` ×2, `user.liked`, `super_like.sent`, `notification.send`, `behavior.track`, `deck.refill`) and call `void drainOutbox()` fire-and-forget — the HTTP response is sent immediately after the swipe commits.
- **`MatchingService.drainOutbox(limit)` / `processOutboxItem`** replays each pending row: `match.created`/`user.liked`/`super_like.sent`/`notification.send` re-emit through the existing event handlers (conversation + notifications), `elo.update` → `updateEloOnMatch`, `behavior.track` → `trackBehavior`, `deck.refill` → `refillDeckForUser`. Failures increment `attempts` and the row is retried up to `maxAttempts` before being marked `failed`.
- **`OutboxCronService`** (`modules/matching/crons/outbox-cron.service.ts`, `@Cron(EVERY_MINUTE)`) calls `drainOutbox(25)` so pending rows are drained on a schedule; combined with the fire-and-forget drain after every swipe, backlog is cleared on the next invocation even on ephemeral serverless functions.
- **Deck refill moved off-path:** `serveFromDeck` no longer awaits `refillDeck` when the deck is cold — it fires `refillDeck` in the background and answers from the database path. `refillDeckForUser(userId)` resolves the viewer's feed context and refills, used by the drain and the cron.
- Registered `OutboxService` and `OutboxCronService` in `MatchingFeatureModule` (`features.ts`, exported `OutboxService`).
- ScheduleModule was already active; no new dependencies (no BullMQ) — the outbox lives in Postgres and is drained by the existing Nest process.

**Fix #9 — Two-way preference filtering + DTO validation (S2)**

*Two-way filtering (§4.6):*
- `FeedContext` gained `viewerGender` and `viewerAge` (resolved in `resolveFeedContext` from the viewer's own row).
- `buildCandidateQuery` now adds a two-way `EXISTS (SELECT 1 FROM user_preferences cp …)` clause: a candidate is shown only if the candidate's own `showMe` admits the viewer's gender (`'everyone'` or the viewer's gender) **and** the viewer's age falls within the candidate's `ageMin`/`ageMax`, unless the candidate opted into `globalDiscovery`. This closes the "I see people who don't want to see me" leak — the viewer's own prefs (age window + showMe gender) were already enforced.
- `hydrateCandidates` now loads the viewer's own profile interests, so the interest-overlap ranking term in `rankCandidates` can be non-zero (it was always 0 because only candidates' interests were loaded — the dead term is now live).

*DTO validation (S2):*
- The global `ValidationPipe` (`whitelist/forbidNonWhitelisted/transform`) was previously inert because every controller accepted `@Body() body: any` or inline object types (Nest skips validation when `metatype === Object`). Class-validator DTOs existed (15 classes) but were wired nowhere.
- Created DTOs and wired them into **every mutating endpoint** with a body: `auth` (register, login, otp/send, otp/verify, refresh, logout, biometric/register, biometric/login, password/forgot, password/reset, password/change, 2fa/toggle), `users` (update me, change password, preferences, prompts, photos, photos order, block, report, appeal, verification request), `matching` (passport, photo like, moments, toxicity-check), `admin` (login, suspend, ban, resolve report, broadcast, settings, plans create/update, subscriptions cancel/refund/grant, appeal review, verification review), `payments` (subscribe, cancel, upgrade, initialize, verify, refund — the raw Paystack webhook is intentionally left untyped), `notifications` (preferences, read, device register, track, track failed), `chat` (conversation, message, reaction), `calls` (start, reject, end), `support` (report).
- All DTOs are **permissive** (`@IsOptional()` on nearly every field) so `forbidNonWhitelisted` never rejects a payload a client already sends; mass-assignment endpoints (`updatePreferences`, `updateSettings`) now allow only the entity's editable columns.
- Endpoints with no body (params only), scalar `@Body('code')` extractions, and GET-only controllers are unchanged.
- `media` upload/presigned-url and `payments/webhook/paystack` were deliberately left untyped: uploads are multipart (file + fields) and the webhook is a raw provider signature payload — validating either would break the client/provider contract. These are noted exceptions.

**Fix #10 — Cold-start newbie boost + radius fallback; lock Swagger `/docs` (§4.10)**

*Cold start:*
- `FeedContext` gained `viewerCountry`, `isNewbie` (account created within NEWBIE_DAYS = 7 days) and `radiusMultiplier` (`1` normal, `RADIUS_EXPAND` = 1.5× first fallback, `null` country-wide), resolved in `resolveFeedContext`.
- `buildCandidateQuery` applies `ctx.radiusKm * ctx.radiusMultiplier` for the distance pre-filter; when `radiusMultiplier === null` (country-wide stage) it skips `ST_DWithin` and instead matches the viewer's country (`p.country`), so a user in a sparse area still sees candidates instead of a dead end.
- `getFeed` now runs radius stages `[1, RADIUS_EXPAND, null]` on page 1 (single stage `[1]` for deeper pages to keep pagination stable), de-duplicating across stages in application code so the SQL stays free of unbounded `NOT IN` lists. When every stage returns nothing, `meta.expandSearch` is set so the client can offer an "expand search" action.
- `rankCandidates` adds `NEWBIE_BOOST` (0.20) to candidates whose account is a newbie, so new profiles get early visibility (cold start).

*Swagger `/docs` lock:*
- `main.ts` only registers `SwaggerModule.setup('docs', ...)` when `SWAGGER_ENABLED === 'true'` or `NODE_ENV !== 'production'`. In production without an explicit opt-in the `/docs` route is never registered (404), closing the information-disclosure surface.

**Tests:** 4 new (`expandSearch` when empty, radius widens to 1.5×, newbie boost, docs locked in production). Suite: **129 tests, 12 suites, all green**; typecheck and build clean.

**Bottom line:** fix #1 before anything else — as it stands, any anonymous caller can act as any user. Then privacy redaction (#2), then the match/limit races (#4), then the geospatial + query rework (#5–6) before scaling past a few thousand users. The scoring/caching layers (#7–8) are what turn this from "correct" into "fast at 10k concurrent swipers."
