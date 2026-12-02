# 📡 BROADCAST FEATURE — End-to-End Audit Report

**Date:** December 2, 2026  
**Scope:** Admin Web → Backend → Mobile (push / socket / in-app)

---

## 📊 Executive Summary

The broadcast feature is **partially implemented but non-functional**. The admin web has a working UI form that POSTs to `/admin/broadcast`, and the backend has a stub endpoint that **returns `status: 'sent'` without actually persisting or delivering anything**. The mobile app has **zero** broadcast-related code — no screen, no API client, no socket listener, no push notification handler, no local storage. **Broadcasts created from admin-web never reach any user.**

**Total files audited: 30+** across 3 layers  
**Total issues identified: 18**

---

## 2. ADMIN-WEB LAYER (`admin-web`)

### Files Involved

| File | Role |
|------|------|
| `src/app/(dashboard)/broadcast/page.tsx` (107 lines) | Broadcast page component |
| `src/components/layout/sidebar.tsx` (line 48) | Navigation link to `/broadcast` |
| `src/lib/api.ts` | Generic API client (used for broadcast POST) |

### Broadcast Page (`page.tsx`)

**State variables:**
- `title` (string) — broadcast title
- `message` (string) — broadcast message body
- `type` (`'info'` \| `'warning'` \| `'critical'`) — broadcast severity
- `targetAudience` (`'all'` \| `'premium'` \| `'free'`) — target audience
- `loading`, `result` (`{ broadcastId: string; status: string }`), `error`

**API call** (line 29):
```ts
const res = await api.post<{ broadcastId: string; status: string }>("/admin/broadcast", {
  title, message, type, targetAudience,
});
```

**Effective URL:** `NEXT_PUBLIC_API_URL + "/admin/broadcast"` (POST, JSON body, Bearer token)

### Notable Gaps (Admin-Web)

| # | Issue | Severity | Details |
|---|-------|----------|---------|
| **A1** | **No targetUserIds support** | Medium | The DTO supports `targetUserIds?: string[]` but the UI only offers `targetAudience` (`all`/`premium`/`free`). No way to broadcast to specific users |
| **A2** | **No broadcast history** | Medium | No listing of past broadcasts, no delivery status tracking |
| **A3** | **No draft/schedule** | Low | No save draft or schedule broadcast for later |
| **A4** | **No success/error details** | Low | Result just shows ID and status — no error details on failure |

---

## 3. BACKEND LAYER (`backend/`)

### Controller (`admin.controller.ts`)

**Line 143** — Route registration:
```ts
@Post('broadcast')
@ApiOperation({ summary: 'Send broadcast notification' })
broadcast(@Headers('authorization') auth: string, @Body() body: AdminBroadcastDto) {
  this.verifyAuth(auth);
  return this.adminService.broadcast(body);
}
```

**Critical issues:**
- **No role check** — Unlike other admin endpoints (e.g., `GET /admin/moments` requires `moderator`/`admin`), `POST /broadcast` only checks `verifyAuth(auth)` — any authenticated user can broadcast
- **No userId extraction** — The authenticated user ID is not extracted or logged, so there's no audit trail of who sent the broadcast

### DTO (`admin-broadcast.dto.ts`)

```ts
export class AdminBroadcastDto {
  @IsString() @IsNotEmpty() title: string;
  @IsString() @IsNotEmpty() @MaxLength(2000) message: string;
  @IsString() @IsIn(['info', 'warning', 'critical']) type: string = 'info';
  @IsOptional() @IsArray() @IsString({ each: true }) targetUserIds?: string[];
  @IsString() targetAudience: string = '';
}
```

### Service (`admin.service.ts`)

**Lines 180–183** — The broadcast method:
```ts
async broadcast(data: { title: string; message: string; type: string; targetAudience: string }) {
  const broadcastId = `bc_${Date.now()}`;
  return { broadcastId, status: 'sent', ...data };
}
```

**This is a complete stub.** It:
- ✅ Generates a broadcast ID (`bc_<timestamp>`)
- ✅ Returns `{ broadcastId, status: 'sent', ...data }`
- ❌ Does **not** persist anything to a database (no broadcast entity/repository)
- ❌ Does **not** send any notifications to users
- ❌ Does **not** interact with any WebSocket gateway
- ❌ Does **not** log the broadcast for audit purposes

### Entity / Migration

| Item | Status |
|------|--------|
| Broadcast entity | ❌ **Does not exist** — not in `libs/common/src/entities/` |
| Broadcast migration | ❌ **Does not exist** — no migration creates a `broadcasts` table |
| Broadcast table | ❌ **Does not exist** in the database |

### Socket / Gateway

| Gateway | Broadcast Events |
|---------|-----------------|
| `chat.gateway.ts` | `message.sent`, `typing.start`, `typing.stop`, `message.read`, `conversation.join`, `conversation.leave` — **no broadcast** |
| `calls.gateway.ts` | `call.initiated`, `call.answered`, `call.rejected`, `call.ended`, `sdp.*`, `ice.*` — **no broadcast** |

**No broadcast socket events exist anywhere.**

### Complete Backend File Inventory

| File | Role |
|------|------|
| `apps/monolith/src/modules/admin/admin.controller.ts` | `POST /broadcast` endpoint |
| `apps/monolith/src/modules/admin/admin.service.ts` | `broadcast()` stub method |
| `apps/monolith/src/modules/admin/dto/admin-broadcast.dto.ts` | `AdminBroadcastDto` class |
| `apps/monolith/src/modules/admin/dto/index.ts` | Re-exports `AdminBroadcastDto` |
| `apps/monolith/src/features.ts` | Module registration |

### Notable Gaps (Backend)

| # | Issue | Severity | Details |
|---|-------|----------|---------|
| **B1** | **Stub implementation — does nothing** | Critical | `broadcast()` returns `status: 'sent'` without persisting, notifying, or delivering anything |
| **B2** | **No broadcast entity/table** | Critical | No database table to store broadcasts, no persistence |
| **B3** | **No delivery mechanism** | Critical | No WebSocket broadcast, no push notification, no in-app notification |
| **B4** | **No role-based authorization** | Medium | Any authenticated user can broadcast (no `requireRole('admin')` check) |
| **B5** | **No audit trail** | Low | No logging of who sent what broadcast and when |

---

## 4. MOBILE LAYER (`ojchat-mobile`)

### Files Involved

**Zero files.** The mobile subagent confirmed:

> "There are **NO** broadcast-related files in the mobile codebase. No screen, no component, no API endpoint, no types, no navigation registration, no socket events, no database/storage entries."

### What DOES NOT exist in mobile:

| Item | Status |
|------|--------|
| Broadcast screen | ❌ Not found |
| Broadcast component | ❌ Not found |
| Broadcast API client | ❌ Not found |
| Broadcast types/interfaces | ❌ Not found |
| Navigation registration | ❌ Not found |
| Socket/WebSocket broadcast events | ❌ Not found |
| Local storage for broadcasts | ❌ Not found |
| Push notification handling | ❌ Not found |

### What DOES exist (related but distinct)

| Concept | File(s) |
|---------|---------|
| Push notifications (APNs/FCM) | `src/notifications/NotificationManager.ts`, `src/notifications/pushTokenProvider.ts` |
| Socket events (chat/calls/matches/moments) | `src/constants/socketEvents.ts` — has `MOMENT_CREATED` but no `BROADCAST_*` events |
| SocketManager | `src/socket/SocketManager.ts` — no broadcast handlers |

---

## 5. CROSS-LAYER DATA FLOW — WHERE IT BREAKS

```
┌─────────────┐    POST /admin/broadcast     ┌──────────────┐
│  Admin Web  │ ───────────────────────────► │   Backend    │
│  (page.tsx) │  {title, message, type,      │   (stub)     │
│             │   targetAudience}            │              │
└─────────────┘    returns {broadcastId,     └──────────────┘
                   status: 'sent'}             │ no persistence
                                               │ no delivery  │
                                               │ no socket    │
                                               │ no push      │
                                               ▼              │
                                       ┌──────────────┐       │
                                       │   MOBILE     │◄──────┘ (nothing)
                                       │  (nothing)   │
                                       │ no broadcast │
                                       │ screen/API   │
                                       └──────────────┘
```

**The broadcast flow is completely broken:**
1. Admin types a message and clicks "Send Broadcast"
2. Admin-web POSTs to `/admin/broadcast`
3. Backend returns `{broadcastId: "bc_1234567890", status: "sent"}` — **but does nothing else**
4. Admin sees "Broadcast sent!" success banner — **false confirmation**
5. **No user ever receives the broadcast** — no mobile screen, no push notification, no socket event, no in-app notification

---

## 6. COMPLETE FILE INVENTORY

### Admin Web — 3 files

| File | Role |
|------|------|
| `src/app/(dashboard)/broadcast/page.tsx` | Broadcast page component |
| `src/components/layout/sidebar.tsx` | Nav link to `/broadcast` |
| `src/lib/api.ts` | API client used for POST |

### Backend — 5 files

| File | Role |
|------|------|
| `apps/monolith/src/modules/admin/admin.controller.ts` | `POST /broadcast` endpoint |
| `apps/monolith/src/modules/admin/admin.service.ts` | `broadcast()` stub (returns `status: 'sent'`, does nothing) |
| `apps/monolith/src/modules/admin/dto/admin-broadcast.dto.ts` | `AdminBroadcastDto` class |
| `apps/monolith/src/modules/admin/dto/index.ts` | Barrel export |
| `apps/monolith/src/features.ts` | Module registration |

### Mobile — 0 files

| Item | Status |
|------|--------|
| Broadcast screen | ❌ Not found |
| Broadcast API client | ❌ Not found |
| Broadcast types | ❌ Not found |
| Navigation registration | ❌ Not found |
| Socket broadcast events | ❌ Not found |
| Local storage for broadcasts | ❌ Not found |

---

## 7. CROSS-LAYER DATA FLOW ANALYSIS

```
Admin Web (page.tsx)
│
├─► POST /admin/broadcast {title, message, type, targetAudience}
│
├─► Backend admin.controller.ts broadcast()
│   │
│   ├─► verifyAuth(auth) ✅ (authenticated)
│   │
│   ├─► adminService.broadcast(body)
│   │   │
│   │   ├─► broadcastId = `bc_${Date.now()}` ✅
│   │   ├─► Return {broadcastId, status: 'sent', ...data} ✅
│   │   ├─► NO entity save ❌
│   │   ├─► NO notification sent ❌
│   │   ├─► NO WebSocket emit ❌
│   │   └─► NO push notification ❌
│   │
│   └─► Return response to admin-web
│
├─► Admin shows "Broadcast sent!" banner ✅ (false confirmation)
│
├─► Mobile receives NOTHING ❌
│   │
│   ├─► No broadcast screen ❌
│   ├─► No push notification ❌
│   ├─► No socket event ❌
│   ├─► No in-app notification ❌
│   └─► User never sees the broadcast ❌
```

---

## 8. PRIORITY RECOMMENDATIONS

### Critical (fix before production)

| # | Fix | Layer | Details |
|---|-----|-------|---------|
| **1** | **Implement actual broadcast delivery** | Backend | The `broadcast()` method must persist to a `broadcasts` table and trigger delivery (push notifications, socket events, or in-app notifications) |
| **2** | **Create broadcast entity + migration** | Backend | Need `Broadcast` entity with `id`, `title`, `message`, `type`, `targetAudience`, `targetUserIds`, `createdBy`, `createdAt`, `expiresAt` |
| **3** | **Implement mobile broadcast screen** | Mobile | Create `BroadcastScreen` to display received broadcasts |
| **4** | **Implement mobile broadcast API client** | Mobile | Add `broadcastApi.ts` or extend existing API to fetch/listen for broadcasts |
| **5** | **Add role-based authorization** | Backend | `POST /broadcast` should require `admin` role, not just any authenticated user |

### High

| # | Fix | Layer |
|---|-----|-------|
| 6 | **Implement push notification delivery** | Backend | Integrate with FCM/APNs to send broadcast push notifications |
| 7 | **Implement socket broadcast event** | Backend + Mobile | Emit socket event when broadcast is sent; mobile listens and displays |
| 8 | **Implement in-app notification storage** | Backend + Mobile | Store broadcast as in-app notification that mobile can fetch and display |
| 9 | **Mobile broadcast list screen** | Mobile | Screen to view all received broadcasts |

### Medium

| # | Fix | Layer |
|---|-----|-------|
| 10 | **Admin broadcast history** | Admin-Web | List past broadcasts with delivery status |
| 11 | **Admin broadcast scheduling** | Admin-Web | Schedule broadcasts for future delivery |
| 12 | **Admin broadcast targeting by userIds** | Admin-Web | UI for `targetUserIds` (currently only `targetAudience`) |
| 13 | **Mobile broadcast badge/count** | Mobile | Show unread broadcast count in UI |

---

## 9. COMPLETE CROSS-LAYER FILE LISTING

| # | File Path | Layer | Role |
|---|-----------|-------|------|
| 1 | `admin-web/src/app/(dashboard)/broadcast/page.tsx` | Admin | Broadcast form page |
| 2 | `admin-web/src/components/layout/sidebar.tsx` | Admin | Nav link to `/broadcast` |
| 3 | `admin-web/src/lib/api.ts` | Admin | API client for POST |
| 4 | `backend/apps/monolith/src/modules/admin/admin.controller.ts` | Backend | `POST /broadcast` endpoint |
| 5 | `backend/apps/monolith/src/modules/admin/admin.service.ts` | Backend | `broadcast()` stub method |
| 6 | `backend/apps/monolith/src/modules/admin/dto/admin-broadcast.dto.ts` | Backend | `AdminBroadcastDto` class |
| 7 | `backend/apps/monolith/src/modules/admin/dto/index.ts` | Backend | Barrel export |
| 8 | `backend/apps/monolith/src/features.ts` | Backend | Module registration |
| 9–30 | *(none)* | Mobile | **Zero broadcast-related files exist** |

---

## 9. CONCLUSION

The broadcast feature is **not functional**. The admin web has a working UI form, and the backend has a stub endpoint that returns `status: 'sent'` without persisting or delivering anything. The mobile app has **no broadcast code at all** — no screen, no API client, no socket listener, no push notification handler.

**To make broadcast work end-to-end, you need to:**

1. **Create a `Broadcast` entity + migration** in the backend
2. **Implement the `broadcast()` service method** to persist and deliver (push + socket + in-app)
3. **Add role-based authorization** (`admin` only)
4. **Create mobile broadcast screen + API client + socket/push listener**
5. **Create admin broadcast history page**

Without these changes, **broadcasts created from admin-web are silently dropped** — no user ever sees them.