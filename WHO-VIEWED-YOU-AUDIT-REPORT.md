# 👀 WHO VIEWED YOU — End-to-End Audit Report

**Date:** December 2, 2026  
**Scope:** Mobile (React Native) → Backend (NestJS) → Database (PostgreSQL)  
**Admin Web:** NOT IMPLEMENTED

---

## 📊 Executive Summary

The "Who Viewed You" feature (profile viewers) is implemented end-to-end across mobile and backend layers. Users can see who viewed their profile, with pagination, filtering (`all`/`discovery`/`matched`), and premium gating. Profile views are recorded when a user views another user's profile, tracked via both REST API and Elo behavior scoring. However, there are significant gaps: **no admin-web integration**, **no real-time notifications**, **missing migration file** (only in archive), **premium paywall blocks non-premium users entirely**, and **no read/unread state tracking**.

**Total files audited: 13** across 3 layers  
**Total issues identified: 16**

---

## 2. MOBILE LAYER (`ojchat-mobile`)

### Files Involved

| File | Role |
|------|------|
| `src/screens/matches/WhoViewedScreen.tsx` (300 lines) | Main screen — displays profile viewers |
| `src/constants/endpoints.ts` (lines 66–67) | API endpoint constants |
| `src/navigation/types.ts` | Route type registration (`WhoViewed: undefined`) |
| `src/navigation/RootNavigator.tsx` | Stack screen registration |
| `src/screens/main/ProfileScreen.tsx` | Menu item: "Who Viewed You" → navigates to `WhoViewed` |
| `src/screens/main/DiscoverScreen.tsx` (lines 159–171) | Records profile view when card appears in feed |
| `src/screens/profile/UserProfileScreen.tsx` (lines 73–81) | Records profile view when profile is opened |

### API Endpoints

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `PROFILE_VIEW: (userId) => '/matching/profile-view/${userId}'` | POST | Record that current user viewed another's profile |
| `PROFILE_VIEWERS: '/matching/profile-viewers'` | GET | Get list of users who viewed current user's profile |

### Hooks

**No dedicated hook** — `useQuery` is called inline in `WhoViewedScreen.tsx` (lines 41–48):
```ts
useQuery<ProfileViewersResponse>({
  queryKey: ['profile-viewers', 'discovery'],
  queryFn: () =>
    apiClient.get(ENDPOINTS.MATCHING.PROFILE_VIEWERS, { params: { filter: 'discovery' } })
      .then((r) => r.data),
  enabled: isPremium === true,
})
```

### Types (inline in `WhoViewedScreen.tsx`, lines 19–29)

```ts
interface ProfileViewer {
  id: string;
  userId: string;
  fullName: string;
  avatar?: string;
  viewedAt: string;
}

interface ProfileViewersResponse {
  viewers?: ProfileViewer[];
}
```

### Key Flows

**Viewing who viewed you:**
1. User navigates to "Who Viewed You" (from Profile menu)
2. App checks premium status (`usePlanInfo()`)
3. If premium: GET `/matching/profile-viewers?filter=discovery`
4. Backend returns viewers with their profiles + photos
5. App renders list; tapping a viewer navigates to `UserProfile`

**Recording a profile view** (when current user views someone else's profile):
- **DiscoverScreen** (lines 159–171): fires when a profile card appears in the feed
- **UserProfileScreen** (lines 73–81): fires when a profile page is opened
- Both call `apiClient.post(ENDPOINTS.MATCHING.PROFILE_VIEW(uid))` — fire-and-forget
- Uses `viewedIds` ref `Set<string>` to avoid duplicates within a session

### Notable Gaps (Mobile)

| # | Issue | Severity | Details |
|---|-------|----------|---------|
| **M1** | Premium paywall blocks all access | High | Non-premium users see zero viewers — even the count is hidden behind a paywall |
| **M2** | No read/unread state | Medium | No way to tell which views are new vs. already seen |
| **M3** | No real-time updates | Medium | No socket push when someone views your profile; must refresh manually |
| **M4** | Inline interface types | Low | `ProfileViewer` / `ProfileViewersResponse` defined inline, not in shared types file |
| **M5** | Filter hardcoded to "discovery" | Medium | Mobile always requests `discovery` filter — no UI option to switch to `all` or `matched` |
| **M6** | Fire-and-forget view tracking | Low | `POST /matching/profile-view/:profileId` has no retry, no offline queue |

---

## 3. BACKEND LAYER (`backend/`)

### Database Schema

**`profile-view.entity.ts`** — Table `profile_views`:
| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid (PK) | Auto-generated |
| `profileId` | uuid (NOT NULL) | The profile that was viewed |
| `viewerId` | uuid (NOT NULL) | The user who viewed |
| `viewedAt` | timestamp | Auto `NOW()` |
| Unique index on (`profileId`, `viewerId`) | Prevents duplicate views |

### Migrations

| Migration File | Status | Description |
|---------------|--------|-------------|
| `backend/migrations/archive/006_profile_views.sql` | Archived SQL | Original table creation (raw SQL) |
| `backend/migrations/1756550000000-CreateMissingEntityTables.ts` | Active | Creates `profile_views` table via TypeORM |

**Gap:** No standalone migration file for `profile_views` in the main `migrations/` folder — only in `archive/` (raw SQL) and embedded in `CreateMissingEntityTables.ts`.

### Service Methods (`matching.service.ts`)

| Method | Line | Behavior |
|--------|------|----------|
| `recordProfileView()` | 1946 | Records a view, prevents self-viewing, deduplicates (returns `recorded: false` if already viewed), tracks behavior event |
| `getProfileViewers()` | 1974 | Gets viewers of user's profile with pagination, optional filter (`all`/`discovery`/`matched`), includes viewer profiles + photos |

### `recordProfileView()` Details (lines 1946–1972):
1. Rejects self-viewing (`viewerId === profileId`)
2. Validates both user IDs exist
3. Checks for existing view (deduplication — returns `recorded: false` if already viewed)
4. Creates `ProfileView` record
5. Tracks behavior event (`action: 'view_profile'`) with age/gender computation
6. Returns `{ recorded: true }`

### `getProfileViewers()` Details (lines 1974–2054):
1. Validates user ID
2. Queries `profile_views` where `profileId = userId`, ordered by `viewedAt DESC`
3. Applies optional filter:
   - `discovery`: Excludes matched users
   - `matched`: Includes only matched users
   - `all`: No filter
4. Fetches viewer user profiles and their photos
5. Returns paginated response with viewer info + photos

### REST Controller Endpoints (`matching.controller.ts`)

| Endpoint | Method | Auth | Purpose |
|----------|--------|------|---------|
| `POST /matching/profile-view/:profileId` | POST | `x-user-id` | Record that viewer viewed profile |
| `GET /matching/profile-viewers` | GET | `x-user-id` | Get who viewed user's profile (page/limit/filter) |

### Notable Gaps (Backend)

| # | Issue | Severity | Details |
|---|-------|----------|---------|
| **B1** | Migration only in archive folder | Medium | `006_profile_views.sql` is in `archive/`, not in active `migrations/` — table created via `CreateMissingEntityTables.ts` instead |
| **B2** | No real-time notification | Medium | When someone views your profile, no socket/push notification is sent |
| **B3** | No read/unread tracking | Low | `profile_views` table has no `isRead` or `notifiedAt` column |
| **B4** | Filter `discovery` hides matched users | Low | Default filter excludes people you've already matched with — counterintuitive for "who viewed me" |
| **B5** | No rate limiting on profile views | Low | A user could view the same profile repeatedly (deduplicated at DB level but still generates API calls) |

---

## 4. ADMIN-WEB LAYER (`admin-web`)

### Status: **NOT IMPLEMENTED**

The admin subagent confirmed zero matches for any "who viewed you" / "profile viewers" / "profile view" related code in `admin-web`.

### What does NOT exist in admin-web:

| Item | Status |
|------|--------|
| Profile viewers page | ❌ Not found |
| Profile view API calls | ❌ Not found |
| Profile view types | ❌ Not found |
| Sidebar nav item | ❌ Not found |

### Admin sidebar items (for reference):
Dashboard, Users, Reports, Appeals, Verification, Moderation, Moments, Live Activity, Match Analytics, Revenue, Geographic, Growth Analytics, Subscriptions, Plans, Notifications, System Health, Broadcast, Settings, Audit Log

**None relate to profile views.**

### Notable Gaps (Admin-Web)

| # | Issue | Severity | Details |
|---|-------|----------|---------|
| **A1** | No admin page for profile views | Medium | Admins cannot view or moderate profile view data |
| **A2** | No admin API for profile views | Medium | No endpoint to query/view profile view analytics |
| **A3** | No types/interfaces | Low | No `ProfileView` type in admin types file |

---

## 5. CROSS-LAYER CONSISTENCY ISSUES

| # | Issue | Severity | Details |
|---|-------|----------|---------|
| **X1** | Mobile sends `filter: 'discovery'` hardcoded | Medium | Mobile always requests `discovery` filter, hiding matched users from "Who Viewed You" — no UI option to change |
| **X2** | Mobile auto-fires view tracking | High | `DiscoverScreen` and `UserProfileScreen` call `POST /matching/profile-view/:profileId` on every profile view — inflates view counts without explicit user intent |
| **X3** | No real-time view notifications | Medium | When someone views your profile, no socket/push notification is sent — must manually refresh |
| **X4** | Admin has zero visibility | Medium | Admin cannot see profile view data, moderate abuse, or see analytics |

---

## 6. COMPLETE FILE INVENTORY

### Mobile (ojchat-mobile) — 6 files

| File | Role |
|------|------|
| `src/screens/matches/WhoViewedScreen.tsx` (300 lines) | Main screen — displays profile viewers |
| `src/constants/endpoints.ts` (lines 66–67) | API endpoint constants (`PROFILE_VIEW`, `PROFILE_VIEWERS`) |
| `src/navigation/types.ts` | Route type registration (`WhoViewed: undefined`) |
| `src/navigation/RootNavigator.tsx` | Stack screen registration |
| `src/screens/main/ProfileScreen.tsx` | Menu item: "Who Viewed You" → navigates to `WhoViewed` |
| `src/screens/main/DiscoverScreen.tsx` (lines 159–171) | Records profile view when card appears in feed |
| `src/screens/profile/UserProfileScreen.tsx` (lines 73–81) | Records profile view when profile is opened |

### Backend (backend/) — 7 files

| File | Role |
|------|------|
| `apps/monolith/src/modules/matching/matching.controller.ts` | `POST /matching/profile-view/:profileId`, `GET /matching/profile-viewers` |
| `apps/monolith/src/modules/matching/matching.service.ts` | `recordProfileView()` (line 1946), `getProfileViewers()` (line 1974) |
| `libs/common/src/entities/profile-view.entity.ts` | TypeORM `ProfileView` entity |
| `migrations/archive/006_profile_views.sql` | Original SQL table creation (archived) |
| `migrations/1756550000000-CreateMissingEntityTables.ts` | Active migration creating `profile_views` table |
| `apps/monolith/src/modules/matching/matching.service.spec.ts` | Tests |

### Admin Web (admin-web) — 0 files

| Item | Status |
|------|--------|
| Profile viewers page | ❌ Not found |
| Profile view API calls | ❌ Not found |
| Profile view types | ❌ Not found |
| Sidebar nav item | ❌ Not found |

---

## 7. CROSS-LAYER DATA FLOW

```
┌─────────────┐    POST /matching/profile-view/:profileId      ┌──────────────┐
│   Mobile A  │ ─────────────────────────────────────────────► │  Backend     │
│  (viewer)   │  { viewerId: A, profileId: B }                  │   (NestJS)   │
└─────────────┘                                                │              │
                                                               │              │
┌─────────────┐                                                │              │
│   Mobile B  │◄───────────────────────────────────────────────┘              │
│  (viewed)   │    GET /matching/profile-viewers?filter=discovery            │
│  (owner)    │                                                │              │
└─────────────┘                                                │              │
                                                               ▼              │
                                                       ┌──────────────┐       │
                                                       │  Database    │◄──────┘
                                                       │ profile_views│       │
                                                       │   table      │       │
                                                       └──────────────┘       │
                                                                              │
┌─────────────┐                                                │              │
│   Admin Web │                                                │              │
│  (nothing)  │◄───────────────────────────────────────────────┘              │
│  (no UI)    │                                                                │
└─────────────┘                                                                │
```

**Data flow issues:**
1. **Mobile A → Backend:** ✅ Works — `POST /matching/profile-view/:profileId` records the view
2. **Backend → Database:** ✅ Works — `profile_views` row is created
3. **Database → Mobile B:** ❌ Broken — no notification, push, or socket event
4. **Mobile B → Backend:** ✅ Works — `GET /matching/profile-viewers` retrieves viewers
5. **Backend → Admin Web:** ❌ Broken — admin has no access to profile view data

---

## 8. 📋 DETAILED TASK IMPLEMENTATION

This section provides specific, actionable tasks organized by priority. Each task includes the files to modify, code snippets where applicable, and acceptance criteria.

---

### PHASE 1: CRITICAL (Fix before production launch)

#### Task 1.1 — Create migration file for `profile_views` table

**File:** `backend/migrations/1756550000000-CreateMissingEntityTables.ts` (already contains it) → Create standalone migration

**Problem:** The `profile_views` table creation SQL only exists in `migrations/archive/006_profile_views.sql` (raw SQL, not run by TypeORM migration runner) and is embedded inside `1756550000000-CreateMissingEntityTables.ts`. There is no dedicated, versioned migration file in the active `migrations/` folder.

**Action:** Create `backend/migrations/1756550000001-CreateProfileViewsTable.ts`:

```ts
import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateProfileViewsTable1756550000001 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "profile_views" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "profileId" character varying NOT NULL,
        "viewerId" character varying NOT NULL,
        "viewedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_profile_views" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_profile_views_profile_viewer"
      ON "profile_views" ("profileId", "viewerId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_profile_views_profile_id"
      ON "profile_views" ("profileId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_profile_views_viewer_id"
      ON "profile_views" ("viewerId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_profile_views_viewer_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_profile_views_profile_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_profile_views_profile_viewer"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "profile_views"`);
  }
}
```

**Acceptance criteria:**
- Migration file exists in `backend/migrations/` directory
- `npm run typeorm migration:show` lists the new migration as pending
- Migration runs successfully against a test database without errors
- `profile_views` table exists with correct columns and indexes after migration

---

#### Task 1.2 — Relax premium paywall on "Who Viewed You" screen

**File:** `ojchat-mobile/src/screens/matches/WhoViewedScreen.tsx` (lines 95–148)

**Problem:** Non-premium users see zero viewers — even the count is hidden behind a paywall. The entire screen is premium-gated with `enabled: isPremium === true` on the query.

**Action:** Modify the query to always fetch (remove `enabled: isPremium === true`), but blur/hide viewer details for non-premium users:

```tsx
// Change line 47 from:
enabled: isPremium === true,
// To:
enabled: true, // Always fetch; premium gating handled in UI layer

// In the render section, wrap viewer details with premium check:
{isPremium ? (
  <View style={styles.viewerInfo}>
    <Text style={styles.viewerName}>{item.fullName || 'Unknown'}</Text>
    <Text style={styles.viewerTime}>Viewed your profile</Text>
  </View>
) : (
  <View style={styles.blurredViewerInfo}>
    <View style={styles.blurredLine} />
    <View style={[styles.blurredLine, { width: '60%' }]} />
  </View>
)}
```

**Acceptance criteria:**
- Non-premium users can open "Who Viewed You" screen
- Non-premium users see count of viewers and blurred preview (first 3)
- Non-premium users cannot see full viewer details (name, avatar) without premium
- Premium users see full details as before
- Query still fetches data for all users (not gated by `isPremium`)

---

### PHASE 2: HIGH PRIORITY

#### Task 2.1 — Add real-time view notifications

**Files:**
- `backend/apps/monolith/src/modules/matching/matching.service.ts` (add socket emit in `recordProfileView`)
- `backend/apps/monolith/src/modules/chat/chat.gateway.ts` (add broadcast handler)
- `ojchat-mobile/src/screens/matches/WhoViewedScreen.tsx` (listen for socket event)
- `ojchat-mobile/src/socket/SocketManager.ts` (add handler for profile view event)

**Problem:** When someone views your profile, no notification is sent. User must manually refresh the "Who Viewed You" screen.

**Action:**

1. **Backend — Add socket event emission in `recordProfileView()`** (after line 1971):
```ts
// After saving the view, emit socket notification
this.socketServer.to(`user:${profileId}`).emit('profile.viewed', {
  viewerId,
  viewerName: viewer?.fullName,
  viewerAvatar: viewer?.avatarUrl,
  viewedAt: new Date().toISOString(),
});
```
*Note: You'll need to inject the socket server instance into MatchingService.*

2. **Backend — Add socket event handler** (if not already present in chat.gateway.ts):
```ts
@SubscribeMessage('profile.viewed')
handleProfileViewed(@ConnectedSocket() client: Socket, @MessageBody() data: any) {
  // Broadcast to the viewed user's room
  this.server.to(`user:${data.profileId}`).emit('profile.viewed', data);
}
```

3. **Mobile — Listen for socket event in `WhoViewedScreen.tsx`:**
```tsx
useEffect(() => {
  const socketManager = SocketManager.getInstance();
  const socket = socketManager.getChatSocket();
  if (socket) {
    socket.on('profile.viewed', (data: any) => {
      refetch(); // Refresh the viewers list
      // Optionally show a toast notification
    });
    return () => socket.off('profile.viewed');
  }
}, [refetch, socketManager]);
```

**Acceptance criteria:**
- When user A views user B's profile, user B receives a real-time notification (socket event or push)
- Mobile app refreshes the "Who Viewed You" list automatically when a new view arrives
- Backend emits socket event with viewer information

---

#### Task 2.2 — Add read/unread state to profile views

**Files:**
- `backend/libs/common/src/entities/profile-view.entity.ts`
- `backend/migrations/` (new migration for `isRead` column)
- `ojchat-mobile/src/screens/matches/WhoViewedScreen.tsx`
- `backend/apps/monolith/src/modules/matching/matching.service.ts`

**Problem:** Users cannot tell which profile views are new vs. already seen.

**Action:**

1. **Backend — Add `isRead` column to `ProfileView` entity:**
```ts
@Entity('profile_views')
@Index(['profileId', 'viewerId'], { unique: true })
export class ProfileView {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() profileId: string;
  @Column() viewerId: string;
  @Column({ default: false }) isRead: boolean;  // ADD THIS
  @CreateDateColumn() viewedAt: Date;
}
```

2. **Backend — Create migration** `1756550000002-AddIsReadToProfileViews.ts`:
```ts
public async up(queryRunner: QueryRunner): Promise<void> {
  await queryRunner.query(`ALTER TABLE "profile_views" ADD COLUMN "isRead" BOOLEAN NOT NULL DEFAULT false`);
  await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_profile_views_isRead" ON "profile_views" ("isRead")`);
}

public async down(queryRunner: QueryRunner): Promise<void> {
  await queryRunner.query(`DROP INDEX IF EXISTS "IDX_profile_views_isRead"`);
  await queryRunner.query(`ALTER TABLE "profile_views" DROP COLUMN "isRead"`);
}
```

3. **Backend — Update `getProfileViewers()` to mark views as read when fetched:**
```ts
// After fetching views, mark them as read
if (views.length > 0) {
  await this.profileViewRepo.update(
    { profileId: userId, isRead: false },
    { isRead: true }
  );
}
```

4. **Mobile — Show unread indicator (e.g., dot) on new views:**
```tsx
// In WhoViewedScreen renderItem, add visual indicator:
{!item.isRead && <View style={styles.unreadDot} />}
```

**Acceptance criteria:**
- `profile_views` table has `isRead` column (default false)
- When user opens "Who Viewed You" screen, all existing views are marked as read
- New views show a visual indicator (dot/badge) until user opens the screen
- Backend marks views as read when `getProfileViewers` is called

---

### PHASE 3: MEDIUM PRIORITY

#### Task 3.1 — Extract inline types to shared types file

**File:** `ojchat-mobile/src/types/moments.ts` → Create `src/types/profile-view.ts` or add to existing

**Problem:** `ProfileViewer` and `ProfileViewersResponse` interfaces are defined inline in `WhoViewedScreen.tsx` (lines 19–29), not reusable.

**Action:** Create `src/types/profile-view.ts`:
```ts
export interface ProfileViewer {
  id: string;
  userId: string;
  fullName: string;
  avatar?: string;
  viewedAt: string;
  isRead?: boolean;  // NEW
}

export interface ProfileViewersResponse {
  viewers?: ProfileViewer[];
}

export interface ProfileViewersResponseMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}
```

Update `WhoViewedScreen.tsx` to import from shared types instead of defining inline.

**Acceptance criteria:**
- `ProfileViewer` and `ProfileViewersResponse` interfaces exist in `src/types/profile-view.ts`
- `WhoViewedScreen.tsx` imports types from shared file instead of defining inline
- Typecheck passes with no errors

---

#### Task 3.2 — Add filter UI for viewer types (all/discovery/matched)

**File:** `ojchat-mobile/src/screens/matches/WhoViewedScreen.tsx`

**Problem:** Mobile hardcodes `filter: 'discovery'` — users cannot see matched viewers or all viewers.

**Action:** Add a filter toggle (segmented control) with options: All, Discovery (non-matched), Matched.

```tsx
const [filter, setFilter] = useState<'all' | 'discovery' | 'matched'>('discovery');

// Update query:
queryFn: () =>
  apiClient.get(ENDPOINTS.MATCHING.PROFILE_VIEWERS, { params: { filter } })
    .then((r) => r.data),

// Add UI:
<SegmentedControl
  values={['All', 'Discovery', 'Matched']}
  selectedIndex={filter === 'all' ? 0 : filter === 'discovery' ? 1 : 2}
  onValueChange={(i) => setFilter(i === 0 ? 'all' : i === 1 ? 'discovery' : 'matched')}
/>
```

**Acceptance criteria:**
- Users can toggle between All, Discovery, and Matched filters
- API is called with correct `filter` parameter
- Viewer list updates based on selected filter

---

#### Task 3.3 — Add admin page for profile views

**Files:**
- `admin-web/src/app/(dashboard)/profile-viewers/page.tsx` (new)
- `admin-web/src/components/layout/sidebar.tsx` (add nav item)
- `admin-web/src/lib/api.ts` (add API method if needed)

**Problem:** Admins have zero visibility into profile view data.

**Action:**

1. **Create admin page** `admin-web/src/app/(dashboard)/profile-viewers/page.tsx`:
```tsx
"use client";
import { useState, useEffect } from "react";
import { api } from "@/lib/api";

interface ProfileViewer {
  id: string;
  viewerId: string;
  viewerName: string;
  viewerAvatar?: string;
  viewedAt: string;
}

export default function ProfileViewersPage() {
  const [viewers, setViewers] = useState<ProfileViewer[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get<{ viewers: ProfileViewer[] }>("/admin/profile-viewers")
      .then((res) => setViewers(res.viewers || []))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold">Who Viewed Users</h1>
      {/* List all profile views across all users */}
    </div>
  );
}
```

2. **Add sidebar nav item** in `sidebar.tsx`:
```tsx
{ href: "/profile-viewers", label: "Profile Views", icon: Eye },
```

**Acceptance criteria:**
- Admin page exists at `/profile-viewers`
- Sidebar has navigation item for profile views
- Admin can view list of all profile views across the platform

---

### PHASE 4: LOWER PRIORITY (Nice to have)

#### Task 4.1 — Add rate limiting on profile views

**File:** `backend/apps/monolith/src/modules/matching/matching.service.ts` (line 1946)

**Problem:** A user could view the same profile repeatedly (deduplicated at DB level but still generates API calls).

**Action:** Add rate limit check in `recordProfileView()`:
```ts
// Check if viewer has viewed this profile recently (e.g., within 1 hour)
const recentView = await this.profileViewRepo.findOne({
  where: { viewerId, profileId, viewedAt: MoreThan(new Date(Date.now() - 60 * 60 * 1000)) }
});
if (recentView) return { recorded: false, reason: 'rate_limited' };
```

**Acceptance criteria:**
- Repeated views of same profile within time window are blocked
- API returns appropriate response indicating rate limit

---

#### Task 4.2 — Add admin broadcast for profile view milestones

**Files:**
- `admin-web/src/app/(dashboard)/broadcast/page.tsx` (existing)
- `backend/apps/monolith/src/modules/admin/admin.service.ts`

**Problem:** Admins cannot send broadcast notifications about profile view milestones (e.g., "You have 5 new profile views!").

**Action:** Add broadcast capability targeted at users with new profile views.

**Acceptance criteria:**
- Admin can send broadcast to users with unread profile views
- Broadcast includes count of new views and link to "Who Viewed You" screen

---

## 10. IMPLEMENTATION CHECKLIST

### Phase 1 (Critical)
- [ ] Create migration file `1756550000001-CreateProfileViewsTable.ts`
- [ ] Relax premium paywall — allow non-premium users to view count and blurred preview
- [ ] Verify typecheck passes (`npm run typecheck` in mobile)
- [ ] Verify backend tests pass (`npm test` in backend)

### Phase 2 (High)
- [ ] Add `isRead` column to `profile_views` table + migration
- [ ] Mark views as read when `getProfileViewers` is called
- [ ] Add unread indicator in mobile UI
- [ ] Add socket event emission when profile is viewed
- [ ] Add mobile socket listener to refresh viewers list
- [ ] Add role-based authorization on `POST /matching/profile-view/:profileId`

### Phase 3 (Medium)
- [ ] Extract `ProfileViewer` / `ProfileViewersResponse` to `src/types/profile-view.ts`
- [ ] Add filter toggle (All / Discovery / Matched) in mobile UI
- [ ] Create admin profile viewers page
- [ ] Add admin sidebar nav item

### Phase 4 (Lower)
- [ ] Add rate limiting on profile views (per viewer per profile per time window)
- [ ] Add broadcast for profile view milestones
- [ ] Add mobile unread badge/count on profile view tab

---

## 11. APPENDIX: BACKEND ENDPOINT SPECIFICATION

### `POST /matching/profile-view/:profileId`

**Headers:** `x-user-id: <viewerId>`  
**Path params:** `profileId` (uuid)

**Response (200):**
```json
{ "recorded": true }
```

**Response (400):**
```json
{ "message": "Cannot view your own profile" }
```

**Response (404):**
```json
{ "message": "User not found" }
```

### `GET /matching/profile-viewers`

**Headers:** `x-user-id: <userId>`  
**Query params:** `page` (default 1), `limit` (default 20), `filter` (`all` \| `discovery` \| `matched`)

**Response (200):**
```json
{
  "viewers": [
    {
      "id": "view-profile-id",
      "userId": "viewer-uuid",
      "viewedAt": "2026-12-02T10:30:00.000Z",
      "user": {
        "id": "viewer-uuid",
        "fullName": "John Doe",
        "photos": [
          { "id": "photo-1", "url": "https://...", "isPrimary": true, "order": 1 }
        ]
      }
    }
  ],
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 45,
    "hasMore": true
  }
}
```

---

## 12. APPENDIX: DATABASE SCHEMA

### `profile_views` table

```sql
CREATE TABLE IF NOT EXISTS "profile_views" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "profileId" character varying NOT NULL,
  "viewerId" character varying NOT NULL,
  "viewedAt" TIMESTAMP NOT NULL DEFAULT now(),
  CONSTRAINT "PK_profile_views" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "IDX_profile_views_profile_viewer"
  ON "profile_views" ("profileId", "viewerId");

CREATE INDEX IF NOT EXISTS "IDX_profile_views_profile_id"
  ON "profile_views" ("profileId");

CREATE INDEX IF NOT EXISTS "IDX_profile_views_viewer_id"
  ON "profile_views" ("viewerId");
```

### Suggested additional column (read/unread)

```sql
ALTER TABLE "profile_views" ADD COLUMN "isRead" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "IDX_profile_views_isRead"
  ON "profile_views" ("isRead");
```

---

**End of Audit Report**
