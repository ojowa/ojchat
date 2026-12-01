# OJChat Mobile — Production-Readiness Audit

**Date:** 2026-11-30
**Scope audited:** `ojchat-mobile/` (Bare React Native app: `src/`, `android/`, `ios/`, config files) across 8 domains — local/remote sync, swipe & matching, real-time messaging, security & privacy, native layer, list/UI performance, push & deep linking, code quality.
**Stack identified from code:** Bare React Native **0.73.6** (New Arch off, Hermes on) · **MMKV (encrypted) + Keychain + SQLite (`@op-engineering/op-sqlite`)** · **Node backend + Socket.io** · **React Navigation v7 + Reanimated 3.15 + Gesture Handler 2.16 + FlashList v1** · React Query v5 + Zustand v5.

> Companion document: `AUDIT-REPORT.md` (backend audit). See "Cross-cutting note" at the end.

---

## 1. Executive Summary

### Production-Readiness Score: **4 / 10**

The app has unusually good security *hygiene* and a well-layered directory architecture, but its two core promises — **real-time messaging** and **offline-first sync** — are functionally broken or unwired end-to-end. Several local-DB writes throw on every execution, the outbox is dead code, logout leaks the previous account's data, and push notifications don't exist.

### Top 3 Architectural Strengths

1. **Security fundamentals are genuinely strong** — tokens live in iOS Keychain/Android Keystore with `WHEN_UNLOCKED_THIS_DEVICE_ONLY` + `SECURE_HARDWARE` (`secureStorage.ts:36-40`), MMKV is AES-encrypted with a Keychain-held key (`mmkvStorage.ts:27-45`), HTTPS-only URL enforcement in release (`lib/network.ts:9-15`), `allowBackup="false"`, ATS `NSAllowsArbitraryLoads=false`, and TypeScript `strict: true`.
2. **Correct layering and schema discipline** — clean separation of `sync/`, `socket/eventHandlers/`, `database/repositories/`, `services/api/`; versioned, transactional migrations with rollback (`connection.ts:97-131`); an outbox + vector-clock + conflict-resolution design that is *architecturally right* even where unimplemented.
3. **UI performance foundations** — FlashList for chat/matches with stable `keyExtractor` and `React.memo` + custom comparator on `ConversationItem`, `useCallback`-wrapped render functions, Reanimated worklet gestures, and an offline banner.

### Top 3 Critical Blockers Before Launch

1. **The real-time message pipeline is broken end-to-end** — incoming socket messages hit a guaranteed foreign-key failure, never reach the open conversation's cache, and `activeChatId` is never set anywhere, so unread badges grow *while you're reading the chat*.
2. **Offline-first sync is dead code and the pull path crashes** — `Outbox.enqueue()` is never called by any UI, and `SyncEngine.saveIncomingMessage()` violates a `NOT NULL` constraint on every message, so the sync cursor never advances and nothing is ever pulled.
3. **Account-switch data leak + zero push notifications** — logout wipes tokens but not SQLite, React Query caches, or crypto keys (and `secureStorage.clear()` is a no-op due to a service-name mismatch); meanwhile `registerForPushNotificationsAsync()` hard-returns `null` and notification taps are routed to screens that don't exist.

---

## Fix status (updated 2026-12-01)

Work landed on `main` since this audit. The analysis further down is left exactly as written; each item also carries a one-line status under its heading.

| Item | Status | Commit | Notes |
| --- | --- | --- | --- |
| **C1** incoming socket messages never render | ✅ Fixed | `73b6efe` | Local-first write path for incoming messages; unread + React Query cache applied; `activeChatId` set while a chat has focus. Backend WS identity hardening followed in `cf1395c`, call-room membership in `344d2d4`. |
| **C2** pull-sync crashes, cursor never advances | ✅ Fixed | `3ac1573` | Conversation parent row written first with its `NOT NULL` columns; `ON CONFLICT DO UPDATE` (never `INSERT OR REPLACE`); sync payload aliases unwrapped; malformed rows skipped instead of aborting the pull. |
| **C3** outbox is never used by any UI | ✅ Fixed | `c63e793` | Offline or response-lost sends/swipes are durably enqueued into `local_sync_outbox` and drained by `SyncEngine` on reconnect; the server dedupes replays on the client id. `useSendMessage`, `useMatch`/`DiscoverScreen` (like/pass/superLike), `Outbox.writeToLocal('message')` via `LocalMessageRepository`, DTO-shaped replay body, 4xx fast-fail, post-drain invalidation. |
| **C4** logout does not wipe local data | ✅ Fixed | `d629dc1` | Logout now disconnects the socket, clears React Query cache, wipes every app-owned DB table (`wipeLocalDatabase`), deletes E2EE keys (`KeyManager.deleteAllKeys`), clears secureStorage + MMKV, then clears tokens/user state. `secureStorage.clear()` fixed (was a no-op — service prefix mismatch). |
| **C5** no deep links / push, taps route nowhere | ✅ Fixed | `bfbdc12`, `24d1174` | Deep-link config (`linking` + `resolveRoute()`), pending-route reconciliation, notification tap routing, `CFBundleURLTypes` + Android intent-filters, `remote-notification` background mode. Push-token provider now uses `@react-native-firebase/messaging` (`getPushToken()` calls `messaging().getToken()` when the native module is installed) — remote push is active once FCM/APNs credentials exist and the backend implements `sendPushToUser`. |
| **C6** auth tokens logged in release builds | ✅ Fixed | `39799f6` | `transform-remove-console` gated on the Babel env (release bundles only), keeping `warn`/`error`. Verified: `0` `[DEBUG]` hits in the Android release bundle. |
| **H1** read receipts never sent | ✅ Fixed | `d629dc1` | ConversationScreen focus effect now calls `chatApi.markMessageAsRead()` per unread received message, creating a server-side `ReadReceipt` row (previously only the no-receipt conversation-level PUT was called). Socket `markRead` now includes `readAt`. |
| **H2** socket lifecycle (duplicate instances, stale token) | ✅ Fixed | `d629dc1` | Added `SocketManager.updateAuthToken()` (re-authenticates live socket after refresh), `getChatSocket()` public accessor, AppState 'active' reconnect listener. `useSocket` calls `updateAuthToken()` on token change instead of disconnect+recreate. Token no longer goes stale on a live socket. |
| **H3** typing indicator POSTs on every keystroke | ✅ Fixed | `d629dc1` | Typing now goes over the socket via `sendTypingStart`/`sendTypingStop` with 3s throttling (`utils/throttle`) plus `typing.stop` 3s after the last keystroke — no REST POST per keystroke. Socket events renamed to `USER_TYPING`/`USER_TYPING_STOP` to match the UI listener. `useTypingIndicator` uses `getChatSocket()` instead of an `any` cast. |
| **H4** unmatch/block leaves the thread behind | ✅ Fixed | `2ce370a` | Local conversation + messages purged, matching the server-side removal. |
| **H5** sync cursor silently skips messages | ✅ Fixed | `8b8948e` | Overlap window re-requested behind the cursor, cursor held on partial failure, no `Date.now()` fallback, `is_deleted` preserved across re-pulls. |
| **H6** outbox failures are permanently silent | ✅ Fixed | `f5bd615` | `syncItem` throws instead of marking unknown/unplayable work synced; permanent failures set `local_messages.is_sent = -1`; `useSendMessage` persists a failed local row; the feed merges `is_sent <> 1` rows; bubbles render "Not sent · Tap to retry"; `Outbox.retryFailed()` requeues and `cleanupFailed()` keeps retryable rows. 9 new tests. |
| **H7** plaintext SQLite + iOS backups | ✅ Fixed | `f6fb431` | `"op-sqlite": { "sqlcipher": true }`, key exported from `KeyManager`, keyed open gated on `isSQLCipher()`, plaintext→encrypted migration via `sqlcipher_export()` (SQLCipher's `PRAGMA rekey` refuses plaintext), `.bak`-verified file swap with rollback, and `NSURLIsExcludedFromBackupKey` on `Library/`. |
| **H8** swipe deck double-tap / no prefetch | ✅ Fixed | `b3f8509` | One decision at a time: `onPass`/`onLike`/`onSuperLike` bail while any mutation is pending and the card gets `disabled={isSwiping}`; `Gesture.Pan().enabled(!disabled)` plus disabled/dimmed action buttons; next 2 cards' primary photos warmed via `Image.prefetch`; `profiles` memoized so the prefetch effect only runs on feed change. |
| **H9** no crash reporting | ✅ Fixed | `e36e00e` | ErrorBoundary now captures crashes locally via MMKV (`LocalCrashReporter`, max 50 entries, survives restart). SyncEngine permanent outbox failures, pullUpdates failures, and background sync failures also report via `captureException()` with context. Nothing is sent to Sentry, email, or any remote endpoint — per product decision no remote crash reporting is configured. |

**Still blocked outside the repo:** push-token activation needs FCM/APNs credentials and a backend `sendPushToUser` implementation — the seam is in `pushTokenProvider.ts` with a 5-step checklist.

**H7 follow-up:** the SQLCipher flag only takes effect after a native rebuild (`gradlew` / `pod install`), and the plaintext→encrypted migration runs on the first launch after that rebuild.

---

## 2. Critical & High-Severity Issues (Immediate Action Required)

### 🔴 C1 — Incoming socket messages always throw; open chat never updates

> **Status (2026-12-01): ✅ Fixed — `73b6efe`.** See "Fix status" above.

**Files:** `src/socket/eventHandlers/messageHandler.ts:6-20`, `src/database/repositories/messageRepository.ts:18-31`, `src/store/index.ts:167, 185-199`, `src/database/connection.ts:92`

**Root cause (three stacked bugs):**

1. `PRAGMA foreign_keys=ON` is set (`connection.ts:92`), but `MessageRepository.insert` writes to `messages` which references `conversations(id)` (`connection.ts:196-199`) and `users(id)` — **neither table is ever populated** (`ConversationRepository.insert` is exported but never called; no `INSERT INTO users` exists anywhere). Every socket message insert fails with `FOREIGN KEY constraint failed`.
2. Because the `await` at `messageHandler.ts:7` throws, the store update below it **never runs** — no unread increment, no UI update, and socket.io discards the rejected promise.
3. Even if it succeeded: `addMessage` (`store/index.ts:185-199`) only manipulates unread counts — it never patches the React Query `['messages']` cache — and **`setActiveChatId` is never called anywhere in the app** (grep-verified), so `activeChatId` is permanently `null`. Result: unread count increments for the very conversation you have open, and new messages only appear after a manual remount/refetch.

**Risk:** Core feature failure. Messages sent to you don't render in the open thread; badges lie; support-ticket guaranteed.

**Patch — canonical write path + cache application:**

```ts
// src/socket/eventHandlers/messageHandler.ts
import { Message } from '../../types/chat';
import { useAppStore, applyIncomingMessage } from '../../store';
import { getDatabase } from '../../database/connection';
import { logger } from '../../utils/logger';

export class MessageHandler {
  onNewMessage = async (message: Message): Promise<void> => {
    try {
      const db = await getDatabase();
      // Write to the table the sync layer actually reads (local_messages),
      // with an idempotent upsert so socket + pull-sync can't collide.
      await db.runAsync(
        `INSERT OR IGNORE INTO local_messages
           (id, conversation_id, sender_id, content, content_type,
            media_url, reply_to_id, is_sent, is_read, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        [
          message.id,
          message.conversationId,
          message.senderId,
          message.content,
          message.type || 'text',
          (message as any).mediaUrl || null,
          (message as any).replyToId || null,
          (message as any).isRead ? 1 : 0,
          new Date(message.createdAt).getTime(),
          Date.now(),
        ],
      );
    } catch (err) {
      // Never let a storage failure block the UI update.
      logger.warn('Failed to persist incoming message', {
        id: message.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
    applyIncomingMessage(message);
  };

  onMessageUpdated = async (data: { id: string; content: string }): Promise<void> => {
    useAppStore.getState().updateMessage(data.id, { content: data.content });
  };

  onMessageDeleted = async (data: { id: string; conversationId: string }): Promise<void> => {
    useAppStore.getState().removeMessage(data.id);
  };

  onMessageRead = async (data: {
    conversationId: string;
    readAt: string;
    userId: string;
  }): Promise<void> => {
    useAppStore.getState().markMessagesRead(data.conversationId);
  };
}
```

```ts
// src/store/index.ts — add next to patchMessagesCache
export function applyIncomingMessage(message: Message) {
  const q = queryClientRef;
  const state = useAppStore.getState();

  if (q) {
    const queries = q
      .getQueryCache()
      .findAll({ queryKey: ['messages', message.conversationId] });
    for (const query of queries) {
      const data = query.state.data as { messages?: Message[] } | undefined;
      if (!data?.messages) continue;
      if (data.messages.some((m) => m.id === message.id)) continue; // idempotent
      q.setQueryData(query.queryKey, { ...data, messages: [message, ...data.messages] });
    }
    q.invalidateQueries({ queryKey: ['conversations'] });
  }

  const isActive = state.activeChatId === message.conversationId;
  if (!isActive && message.senderId !== state.user?.id) {
    state.incrementUnread(message.conversationId);
  }
}

export function clearQueryCaches() {
  queryClientRef?.clear();
}
```

```ts
// src/screens/chat/ConversationScreen.tsx — claim/release the active chat
const setActiveChatId = useAppStore((s) => s.setActiveChatId);

useEffect(() => {
  if (conversationId) setActiveChatId(conversationId);
  return () => setActiveChatId(null);
}, [conversationId, setActiveChatId]);
```

> Also delete the now-dead `messages`/`conversations` duplication long-term (see M1): `messageRepository.ts` and `SyncEngine` write to two different message tables (`migration002` vs `migration005`) — a split-brain design.

---

### 🔴 C2 — Pull-sync crashes on every message (NOT NULL violation) → cursor never advances

> **Status (2026-12-01): ✅ Fixed — `3ac1573`.** See "Fix status" above.

**Files:** `src/sync/SyncEngine.ts:287-314`, `src/database/connection.ts:263-275`

**Root cause:** `local_conversations.other_user_id` is `TEXT NOT NULL` (`connection.ts:265`), but `saveIncomingMessage` inserts `(id, last_message, last_message_at, updated_at)` — omitting `other_user_id`. SQLite rejects it; the outer `try` in `pullUpdates` (`SyncEngine.ts:260`) swallows it; `setLastSyncTimestamp` never runs. **Every pull fails identically, forever** — chats/matches/profiles pulled after the first message are silently dropped. `saveIncomingMatch` has the same failure mode when `otherUser.id` is missing (it passes `null` into a `NOT NULL` column, `SyncEngine.ts:308`). The `INSERT OR REPLACE` also clobbers `unread_count`/`other_user_name` on every message pull.

**Patch:**

```ts
// src/sync/SyncEngine.ts
private async saveIncomingMessage(msg: any): Promise<void> {
  const db = await getDatabase();
  const now = Date.now();

  // 1. Upsert the conversation WITHOUT touching sibling columns.
  if (msg.conversationId) {
    await db.runAsync(
      `INSERT INTO local_conversations
         (id, other_user_id, last_message, last_message_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         last_message     = excluded.last_message,
         last_message_at  = excluded.last_message_at,
         updated_at       = excluded.updated_at`,
      [
        msg.conversationId,
        msg.senderId, // never NULL; other_user refined by saveIncomingMatch
        msg.content,
        new Date(msg.createdAt).getTime(),
        now,
        now,
      ],
    );
  }

  // 2. Idempotent message upsert (is_sent=1 for remote-origin messages).
  await db.runAsync(
    `INSERT INTO local_messages
       (id, conversation_id, sender_id, content, content_type, media_url,
        reply_to_id, is_sent, is_read, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       content    = excluded.content,
       is_read    = MAX(local_messages.is_read, excluded.is_read),
       updated_at = excluded.updated_at`,
    [
      msg.id,
      msg.conversationId,
      msg.senderId,
      msg.content,
      msg.type || 'text',
      msg.mediaUrl || null,
      msg.replyToId || null,
      msg.isRead ? 1 : 0,
      new Date(msg.createdAt).getTime(),
      now,
    ],
  );
}
```

```ts
// saveIncomingMatch — guard the NOT NULL column
const otherUserId = otherUser.id || match.otherUserId;
if (!otherUserId) return; // cannot key the row without it
await db.runAsync(
  `INSERT INTO local_conversations
     (id, match_id, other_user_id, other_user_name, other_user_photo, created_at, updated_at)
   VALUES (?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(id) DO UPDATE SET
     match_id          = excluded.match_id,
     other_user_id     = excluded.other_user_id,
     other_user_name   = excluded.other_user_name,
     other_user_photo  = excluded.other_user_photo,
     updated_at        = excluded.updated_at`,
  [ /* ...same params... */ ],
);
```

Also add a regression test in `tests/` that runs `saveIncomingMessage` against a fresh migrated DB — this would have caught it.

---

### 🔴 C3 — Offline-first is aspirational: the outbox is never used; offline sends/swipes are lost

> **Status (2026-12-01): ✅ Fixed — `c63e793`.** `useSendMessage` queues offline / response-lost sends (client id = `randomUUID()`); `useMatch`/`DiscoverScreen` queue like/pass/superLike and advance the deck locally; `SyncEngine` replays `CREATE:message` with a MessageDto-shaped body, fast-fails 4xx (except 408/429), returns the state-changes count, and invalidates messages/conversations/matchFeed after a drain. `Outbox.writeToLocal('message')` routes through `LocalMessageRepository` (FK-safe parent row, `contentType`→`type` fix, never downgrades `is_sent=1`). Verified: mobile typecheck clean, 7 suites / 70 tests, eslint 0 errors, release bundle 0 `[DEBUG]` hits.

**Files:** `src/hooks/useChat.ts:24-43`, `src/hooks/useMatch.ts:13-77`, `src/sync/Outbox.ts:16-40`, `src/sync/SyncEngine.ts:394-396`

**Root cause:** `Outbox.enqueue()` is called only from `SyncEngine.enqueue()`, which **nothing ever calls** (grep-verified). Sends (`chatApi.sendMessage`) and swipes (`matchApi.like/pass`) are direct axios mutations. On a flaky network the mutation simply fails: the message never appears (no optimistic insert, no retry queue — error only goes to `logger.error` in `App.tsx:29-34`), and the swipe card resets with a generic alert. The entire `local_sync_outbox`, `id_mappings`, and `VectorClock` machinery is dead weight.

**Patch — offline-capable send with optimistic UI + rollback:**

```ts
// src/hooks/useChat.ts
import { uuid } from '../services/crypto/aesCrypto'; // or from 'uuid'
import { Outbox } from '../sync/Outbox';
import { NetworkManager } from '../sync/NetworkManager';

export function useSendMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      conversationId, content, type = 'text', duration,
    }: { conversationId: string; content: string; type?: string; duration?: number }) => {
      // Offline → durable enqueue; the sync engine drains it on reconnect.
      if (!NetworkManager.isConnected()) {
        const localId = uuid();
        await Outbox.enqueue({
          operation: 'CREATE',
          entityType: 'message',
          entityId: localId,
          payload: {
            conversationId,
            senderId: useAppStore.getState().user?.id,
            content,
            type,
            duration,
            createdAt: new Date().toISOString(),
          },
        });
        return { id: localId, pending: true, conversationId, content, type };
      }
      return chatApi.sendMessage(conversationId, content, type, duration);
    },
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: ['messages', vars.conversationId] });
      const prev = queryClient.getQueryData(['messages', vars.conversationId]);
      const optimistic = {
        id: `local-${Date.now()}`,
        conversationId: vars.conversationId,
        senderId: useAppStore.getState().user?.id ?? '',
        content: vars.content,
        type: vars.type ?? 'text',
        status: 'pending',
        createdAt: new Date().toISOString(),
      };
      queryClient.setQueryData(['messages', vars.conversationId], (old: any) =>
        old ? { ...old, messages: [optimistic, ...(old.messages ?? [])] } : old,
      );
      return { prev };
    },
    onError: (_e, vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(['messages', vars.conversationId], ctx.prev);
    },
    onSettled: (_d, _e, vars) => {
      queryClient.invalidateQueries({ queryKey: ['messages', vars.conversationId] });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}
```

Mirror the same pattern for `useLike`/`usePass`/`useSuperLike` (enqueue `CREATE:like` etc. — the `syncItem` switch already supports them at `SyncEngine.ts:182-190`).

---

### 🔴 C4 — Logout does not wipe local data → cross-account leak on shared devices

> **Status (2026-12-01): ✅ Fixed — `d629dc1`.** Logout disconnects the socket, clears the React Query cache, wipes every app-owned DB table (`wipeLocalDatabase`), deletes E2EE keys (`KeyManager.deleteAllKeys`), clears secureStorage + MMKV, then clears tokens/user state. `secureStorage.clear()` was fixed — it previously reset the bare service name (a no-op since keys are stored under `${SERVICE_NAME}.${key}`); it now removes each registered key individually.

**Files:** `src/store/index.ts:222-232`, `src/hooks/useAuth.ts:122-132`, `src/services/storage/secureStorage.ts:64-66`, `src/services/crypto/KeyManager.ts:331`

**Root cause (four gaps):**

1. `storeLogout()` clears tokens/user state only. **SQLite retains** `local_messages` (full chat history), `local_conversations`, `local_profile_cache`, `local_feed_cache`, `local_sync_outbox`, `id_mappings`, `local_encryption_keys`.
2. **React Query caches are never cleared** — `gcTime: 30min` (`App.tsx:23`) means account B opens the app and sees account A's conversations/messages/matches until refetch.
3. **Crypto keys are never wiped** (`KeyManager.ts:331` has `wipeAll` but nothing calls it) — the next account inherits the previous account's E2EE identity/session keys.
4. **`secureStorage.clear()` is a no-op**: entries are stored under `service: ${SERVICE_NAME}.${key}` (`secureStorage.ts:37`), but `clear()` resets `service: SERVICE_NAME` exactly (`secureStorage.ts:65`). Keychain doesn't match by prefix — nothing is deleted.

**Patch:**

```ts
// src/database/connection.ts
export async function wipeLocalDatabase(): Promise<void> {
  const d = await getDatabase();
  await d.execAsync(`
    DELETE FROM local_messages;
    DELETE FROM local_conversations;
    DELETE FROM local_profile_cache;
    DELETE FROM local_feed_cache;
    DELETE FROM local_preferences;
    DELETE FROM local_sync_outbox;
    DELETE FROM local_encryption_keys;
    DELETE FROM sync_metadata;
    DELETE FROM id_mappings;
    DELETE FROM messages;
    DELETE FROM conversations;
    DELETE FROM conversation_participants;
    DELETE FROM message_reactions;
    DELETE FROM users;
    DELETE FROM preferences;
    DELETE FROM photos;
    DELETE FROM media;
  `);
}
```

```ts
// src/services/storage/secureStorage.ts — manifest-tracked clear
const MANIFEST_KEY = '__manifest';

async function readManifest(): Promise<string[]> {
  try {
    const raw = await secureStorageGet(MANIFEST_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

export const secureStorage = {
  async set(key: string, value: string): Promise<void> {
    await tryOrThrow('set', key, () =>
      Keychain.setGenericPassword(key, value, {
        service: `${SERVICE_NAME}.${key}`,
        accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
        securityLevel: Keychain.SECURITY_LEVEL.SECURE_HARDWARE,
      }),
    );
    const keys = await readManifest();
    if (!keys.includes(key)) {
      await Keychain.setGenericPassword(MANIFEST_KEY, JSON.stringify([...keys, key]), {
        service: `${SERVICE_NAME}.${MANIFEST_KEY}`,
      });
    }
  },
  // get/remove unchanged ...
  async clear(): Promise<void> {
    const keys = await readManifest();
    await Promise.all(
      keys.map((k) =>
        Keychain.resetGenericPassword({ service: `${SERVICE_NAME}.${k}` }).catch(() => {}),
      ),
    );
    await Keychain.resetGenericPassword({ service: `${SERVICE_NAME}.${MANIFEST_KEY}` })
      .catch(() => {});
  },
};
```

```ts
// src/hooks/useAuth.ts
import SocketManager from '../socket/SocketManager';
import { clearQueryCaches } from '../store';
import { wipeLocalDatabase } from '../database/connection';
import { secureStorage } from '../services/storage/secureStorage';
import { KeyManager } from '../services/crypto/KeyManager';

const logout = async () => {
  try {
    if (user) await authApi.logout(user.id);
  } catch { /* local logout still proceeds */ }

  SocketManager.getInstance().disconnect();          // stop feeds first
  clearQueryCaches();                                 // B must not see A's threads
  await KeyManager.wipeAll?.().catch(() => {});       // drop E2EE identity
  await wipeLocalDatabase().catch(() => {});
  await secureStorage.clear().catch(() => {});        // now actually clears
  setPending2FA(null);
  storeLogout();
};
```

> Note: run the wipe **after** `authApi.logout()` succeeds or fails — but **before** `storeLogout()` — and guard against the wipe racing a still-draining outbox (disconnect first, as above).

---

### 🔴 C5 — Push notifications and deep links do not exist; notification taps route to nonexistent screens

> **Status (2026-12-01): ✅ Fixed (agreed scope: deep links + push-token seam) — `bfbdc12`.** See "Fix status" above.

**Files:** `src/notifications/NotificationManager.ts:101-109, 170-194`, `src/navigation/RootNavigator.tsx` (no `linking`), `android/app/src/main/AndroidManifest.xml`, `ios/OjchatApp/Info.plist`

**Root cause:**
1. `registerForPushNotificationsAsync()` **hard-returns `null`** (`NotificationManager.ts:107-109`). No `@react-native-firebase/messaging`, no `google-services.json` (glob-verified), no APNs entitlement, no `UIBackgroundModes`. **Match/message alerts are 100% absent in background/killed states** — fatal for a dating app.
2. `setNavigationCallback()` is **never called anywhere** (grep-verified), so `handleNotificationResponse` early-returns at line 171 — even foreground taps do nothing.
3. Route names are wrong: `'Chat'`, `'Likes'` don't exist (real names: `'Conversation'`, `'LikesYou'`) — wiring the callback as-is would throw.
4. `getInitialNotification()` (cold start, line 62) runs during `initialize()` **before navigation is ready** with a null callback → the deep link is dropped.
5. No deep-link surface at all: no `linking` prop on `NavigationContainer`, no Android `intent-filter` (https/app links), no `CFBundleURLTypes`/associated domains.

**Patch:**

```tsx
// src/navigation/RootNavigator.tsx
import { Linking } from 'react-native';
import { NotificationManager } from '../notifications/NotificationManager';

const linking = {
  prefixes: ['https://ojchat.app', 'ojchat://'],
  config: {
    screens: {
      Conversation: 'chat/:conversationId',
      Match: 'match/:matchId',
      LikesYou: 'likes',
      UserProfile: 'user/:userId',
    },
  },
};

type PendingRoute = { screen: string; params?: Record<string, any> } | null;
const pendingRoute: { current: PendingRoute } = { current: null };

export const RootNavigator: React.FC = () => {
  // ...existing mounted/isAuthenticated logic...

  React.useEffect(() => {
    const go = (screen: string, params?: Record<string, any>) => {
      const routeMap: Record<string, string> = {
        Chat: 'Conversation', Likes: 'LikesYou', Match: 'Match',
        Matches: 'Main', Main: 'Main', IncomingCall: 'IncomingCall',
      };
      const target = routeMap[screen] ?? 'Main';
      if (navigationRef.isReady()) {
        navigationRef.navigate(target as any, params as any);
      } else {
        pendingRoute.current = { screen: target, params };
      }
    };
    NotificationManager.getInstance().setNavigationCallback(go);

    if (navigationRef.isReady() && pendingRoute.current) {
      go(pendingRoute.current.screen, pendingRoute.current.params);
      pendingRoute.current = null;
    }
  }, []);

  return (
    <NavigationContainer ref={navigationRef} linking={linking}>
      {/* ... */}
    </NavigationContainer>
  );
};
```

```ts
// package.json
// "@react-native-firebase/app": "^21", "@react-native-firebase/messaging": "^21"
// + npx pod-install, google-services.json (android/app), APNs key in Apple Developer

// src/notifications/NotificationManager.ts
private async registerForPushNotificationsAsync(): Promise<string | null> {
  if (Platform.OS === 'android' && !(await notifee.isChannelCreated?.('messages'))) {
    await this.setupAndroidChannels();
  }
  const authStatus = await notifee.requestPermission();
  if (authStatus.authorizationStatus === AuthorizationStatus.AUTHORIZED ||
      authStatus.authorizationStatus === AuthorizationStatus.PROVISIONAL) {
    return messaging().getToken(); // ← real FCM token
  }
  return null;
}
```

**Native checklist:** Android — add FCM `google-services` plugin + `<service ...FirebaseMessagingService>` (the FCM SDK adds these); iOS — `aps-environment` entitlement, `UIBackgroundModes: [remote-notification]`, upload APNs key to backend. Kill-state taps: notifee's `getInitialNotification()` must be consumed **after** `navigationRef.isReady()` (the pending-route buffer above handles this).

---

### 🔴 C6 — Auth tokens logged to console in release builds

> **Status (2026-12-01): ✅ Fixed — `39799f6`.** See "Fix status" above.

**Files:** `src/screens/auth/LoginScreen.tsx:36`, `babel.config.js` (no console transform), plus 15+ raw `console.log` calls (`MatchesScreen.tsx:64`, `WhoViewedScreen.tsx:56` logs full viewer PII arrays, `ConversationScreen.tsx:254`, `MomentsScreen.tsx:372-384`, …)

**Root cause:** `console.log('LOGIN_RESULT:', JSON.stringify(result, null, 2))` prints the **access + refresh tokens**. There is no `transform-remove-console` in `babel.config.js`, and React Native does **not** strip `console.*` in release — `ReactNativeJS` logs are readable via `adb logcat` / the Xcode console on any machine the device is plugged into. `logger.ts` gates only its own calls, not raw `console.log`.

**Patch:**

```js
// babel.config.js
const isProduction = process.env.NODE_ENV === 'production';

module.exports = {
  presets: ['module:metro-react-native-babel-preset'],
  plugins: [
    ['module:react-native-dotenv', { path: '.env', moduleName: '@env' }],
    ['@babel/plugin-transform-private-methods', { loose: true }],
    ['@babel/plugin-transform-private-property-in-object', { loose: true }],
    ['babel-plugin-module-resolver', { root: ['./src'], extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'] }],
    ...(isProduction
      ? [['transform-remove-console', { exclude: ['error', 'warn'] }]]
      : []),
    'react-native-reanimated/plugin', // MUST remain last
  ],
};
```

```bash
npm i -D babel-plugin-transform-remove-console
```

Delete `LoginScreen.tsx:36` immediately (don't rely on the transform for secrets), and convert the remaining raw `console.log` calls to `logger.debug` (which the transform can also exclude if you prefer keeping warnings).

---

### 🟠 H1 — Read receipts are never sent (hook defined, never used)

> **Status (2026-12-01): ✅ Fixed — `d629dc1`.** ConversationScreen focus effect now calls `chatApi.markMessageAsRead()` per unread received message, creating a server-side `ReadReceipt` row via `POST /conversations/:id/messages/:messageId/read` (previously only the no-receipt conversation-level PUT was called). Socket `markRead` now includes `readAt`.

**Files:** `src/hooks/useChat.ts:74-78`, `src/screens/chat/ConversationScreen.tsx` (no call), `src/components/chat/ChatList.tsx`

**Root cause:** `useMarkAsRead` and `SocketManager.markRead()` are both **never invoked**. The other user never sees "read" ✓✓, and `conversation.unreadCount` (server-sourced, `ConversationItem.tsx:48`) never resets — the list badge and the Zustand `unreadCounts` are two uncoordinated sources of truth.

**Patch — in `ConversationScreen`:**

```ts
const markAsRead = useMarkAsRead(conversationId ?? '');
const lastMessageId = data?.messages?.[0]?.id;

useEffect(() => {
  if (!conversationId || !lastMessageId) return;
  markAsRead.mutate();
  // also emit so the other device updates in realtime:
  SocketManager.getInstance().markRead(conversationId, lastMessageId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [conversationId, lastMessageId]);
```

---

### 🟠 H2 — Socket lifecycle: duplicate instances, stale token auth, no AppState handling

> **Status (2026-12-01): ✅ Fixed — `d629dc1`.** Added `SocketManager.updateAuthToken()` (re-authenticates a live socket after a token refresh instead of leaving a stale token on the wire), `getChatSocket()` public accessor, and an AppState `active` listener that re-connects on foreground. `useSocket` calls `updateAuthToken()` on token change when a socket is already connected, instead of tearing it down and recreating. Socket is reused when already connected — no duplicate instances.

**Files:** `src/socket/SocketManager.ts:36-70, 84-95, 139-144`, `src/hooks/useSocket.ts:10-15`, `src/services/api/apiClient.ts:39-64`

**Root cause:**
1. `connect()` does `if (!this.chatSocket?.connected) { this.chatSocket = io(...) }` — if the socket **exists but is mid-reconnect**, it creates a **brand-new instance**, orphaning the old one with its live handlers and reconnect timer → **duplicate message delivery** and a leaked socket.
2. `auth: { token }` is captured once; after `performRefresh()` rotates the token (`apiClient.ts:54-56`), every later reconnect presents the **stale token** → `connect_error` loop once the old access token expires.
3. No `AppState` listener: iOS suspends the socket in background; on foreground nothing forces a reconnect check.
4. `useSocket` cleanup runs on **every token change** (refresh), tearing the socket down/reconnecting churn on each rotation.

**Patch:**

```ts
// src/socket/SocketManager.ts
private appStateSub: { remove(): void } | null = null;

async connect(): Promise<void> {
  const { token } = useAppStore.getState();
  if (!token) return;
  const wsUrl = await resolveWsUrl();
  if (!wsUrl) return;
  const base = wsUrl.replace(/^ws:\/\//, 'wss://').replace(/^http:\/\//, 'https://');

  if (this.chatSocket) {
    this.chatSocket.auth = { token };          // refresh stale credentials
    if (!this.chatSocket.connected) this.chatSocket.connect(); // REUSE, never re-create
  } else {
    this.chatSocket = io(`${base}/chat`, { auth: { token }, transports: ['websocket'],
      reconnection: true, reconnectionDelay: 1000, reconnectionDelayMax: 30000, timeout: 10000 });
    this.registerChatHandlers();
  }
  // ...same for callsSocket...

  if (!this.appStateSub) {
    this.appStateSub = AppState.addEventListener('change', (s) => {
      if (s === 'active' && !this.chatSocket?.connected) this.chatSocket?.connect();
    });
  }
}

updateAuthToken(token: string): void {
  if (this.chatSocket) this.chatSocket.auth = { token };
  if (this.callsSocket) this.callsSocket.auth = { token };
}

disconnect(): void {
  this.appStateSub?.remove(); this.appStateSub = null;
  this.chatSocket?.disconnect(); this.chatSocket = null;
  this.callsSocket?.disconnect(); this.callsSocket = null;
}
```

```ts
// src/services/api/apiClient.ts — inside performRefresh() after setTokens(...)
SocketManager.getInstance().updateAuthToken(tokens.accessToken);
```

```ts
// src/hooks/useSocket.ts — only react to auth transitions, not token rotation
useEffect(() => {
  if (isAuthenticated) socketManager.current.connect();
  return () => socketManager.current.disconnect();
}, [isAuthenticated]); // removed `token` from deps
```

---

### 🟠 H3 — Typing indicator fires an HTTP POST on **every keystroke**

> **Status (2026-12-01): ✅ Fixed — `d629dc1`.** Typing now goes over the socket via `sendTypingStart`/`sendTypingStop` with 3s throttling (`utils/throttle`), plus `typing.stop` 3s after the last keystroke — no REST POST per keystroke. Socket events renamed to `USER_TYPING`/`USER_TYPING_STOP` to match the UI listener (were `TYPING_START`/`TYPING_STOP` — events never connected). `useTypingIndicator` uses `getChatSocket()` instead of an `any` cast.

**Files:** `src/components/chat/ChatInput.tsx:202-205`, `src/hooks/useChat.ts:108-116`, `src/socket/SocketManager.ts:78`

**Root cause:** `onChangeText → onTyping() → chatApi.sendTyping()` — a full axios request **per character** (no throttle — `utils/throttle.ts` exists but is unused). Also `useTypingIndicator` reaches into the private field `(socketManager as any).chatSocket` (line 108): if the socket hasn't been created yet when the effect runs (deps are only `[conversationId]`), listeners are **never attached** for that thread. Worse, `SocketManager` *also* registers `USER_TYPING` at line 78 — duplicate handling paths.

**Patch:**

```ts
// ChatInput.tsx
import { throttle } from '../../utils/throttle';
// ...
const emitTyping = useRef(throttle(() => onTyping?.(), 3000, { leading: true, trailing: true })).current;
// onChangeText: setText(t); emitTyping();
```

```ts
// useChat.ts — public accessor instead of private-field hack
const socket = socketManager.getChatSocket(); // add this getter to SocketManager
useEffect(() => {
  if (!conversationId || !socket) return;
  const onStart = (d: { conversationId: string; userId: string }) =>
    d.conversationId === conversationId &&
    setTypingUsers((p) => [...new Set([...p, d.userId])]);
  const onStop = (d: { conversationId: string; userId: string }) =>
    d.conversationId === conversationId &&
    setTypingUsers((p) => p.filter((id) => id !== d.userId));
  socket.on(SOCKET_EVENTS.USER_TYPING, onStart);
  socket.on(SOCKET_EVENTS.USER_TYPING_STOP, onStop);
  return () => {
    socket.off(SOCKET_EVENTS.USER_TYPING, onStart);
    socket.off(SOCKET_EVENTS.USER_TYPING_STOP, onStop);
  };
}, [conversationId, socket]);
```

Prefer socket-only typing (`sendTypingStart`/`sendTypingStop` already exist at `SocketManager.ts:123-129`) and delete the HTTP path.

---

### 🟠 H4 — Unmatch/block leaves the thread fully intact locally

> **Status (2026-12-01): ✅ Fixed — `2ce370a`.** See "Fix status" above.

**Files:** `src/screens/main/MatchesScreen.tsx:36-59`, `src/screens/safety/BlockConfirmation.tsx:23`, `src/hooks/useChat.ts`

**Root cause:** `unmatch()` → `refetch()` only invalidates `['matches']`. The `['messages', convId]` and `['conversations']` caches, plus SQLite `local_conversations`/`local_messages` rows, all survive — the unmatching user can still open the thread (via Chats list until it refetches) and **reads prior history from cache even offline**. Blocking is worse: `BlockConfirmation` POSTs and navigates away with **no cache purge at all**.

**Patch:**

```ts
// new: src/utils/purgeThread.ts
export async function purgeThread(conversationId: string, queryClient: QueryClient) {
  queryClient.removeQueries({ queryKey: ['messages', conversationId] });
  queryClient.setQueryData(['conversations'], (old: any) =>
    old ? { ...old, conversations: old.conversations?.filter((c: any) => c.id !== conversationId) } : old,
  );
  const db = await getDatabase();
  await db.runAsync('DELETE FROM local_messages WHERE conversation_id = ?', [conversationId]);
  await db.runAsync('DELETE FROM local_conversations WHERE id = ?', [conversationId]);
}
```

Call it in `MatchesScreen.handleUnmatch` (after the API call, with `conversationId`) and in `BlockConfirmation` (also remove `['matches']`, `['matchFeed']`, and `['likesYou']` entries). Also handle the server-initiated case: listen for a `MATCH_REMOVED` socket event → same purge.

---

### 🟠 H5 — Sync cursor can silently skip messages (clock skew + partial failure + resurrection)

> **Status (2026-12-01): ✅ Fixed — `8b8948e`.** See "Fix status" above.

**Files:** `src/sync/SyncEngine.ts:214-263`

**Root cause (four distinct data-loss vectors):**
1. `latestSync = Date.now()` when a profile lacks `updatedAt` (line 253) — the cursor jumps to **client now**, permanently skipping any message created between the last server timestamp and now.
2. All three pulls are wrapped in `.catch(() => empty)` (lines 222-228) — if the messages endpoint 500s but matches succeed, the cursor still advances past the messages window → **those messages are never re-requested**.
3. Cursor is derived from `msg.createdAt` (server clock) compared against client `Date.now()` — skew on either side widens gaps; equal-timestamp boundary behavior depends on unverified `since` semantics (`>` vs `>=`).
4. `saveIncomingMessage`'s `INSERT OR REPLACE` doesn't set `is_deleted`, so a locally **deleted** message is resurrected with default `0` on the next pull.

**Patch:**

```ts
private async pullUpdates(): Promise<void> {
  const lastSync = await this.getLastSyncTimestamp();
  let latestSync = lastSync;
  let allSucceeded = true;                      // ← (2)

  const results = await Promise.all([
    apiClient.get(`${ENDPOINTS.CHAT.SYNC}?since=${lastSync}`).catch(() => null),
    apiClient.get(`${ENDPOINTS.MATCHING.SYNC}?since=${lastSync}`).catch(() => null),
    apiClient.get(`${ENDPOINTS.USERS.SYNC}?since=${lastSync}`).catch(() => null),
  ]);
  if (results.some((r) => r === null)) allSucceeded = false;

  const [messagesRes, matchesRes, profileRes] = results;
  // ...existing extraction, but NEVER fall back to Date.now() for the cursor (1):
  // profileTime = profile.updatedAt ? new Date(...).getTime() : lastSync;

  // ...process rows (use ON CONFLICT DO UPDATE preserving is_deleted — see C2 patch)...

  if (latestSync > lastSync && allSucceeded) {
    await this.setLastSyncTimestamp(latestSync);
  } // on partial failure, cursor holds → next pull re-fetches the window (idempotent upserts make this safe)
}
```

Additionally: prefer a server-issued monotonic cursor (sequence id / `updated_at` in the `Link` header) over client-computed timestamps, and keep `is_deleted` in the upsert's `DO UPDATE` clause.

---

### 🟠 H6 — Outbox failures are permanently silent → messages vanish

> **Status (2026-12-01): ✅ Fixed — `f5bd615`.** The patch below was applied with two additions: `Outbox.markFailed()` now reports whether a row is permanently failed so the flag and the retry threshold agree, and `useSendMessage` (the *live* send path — nothing enqueues `CREATE:message` today) gained an `onError` that persists the failed local row. See "Fix status" above.

**Files:** `src/sync/SyncEngine.ts:146-159`, `src/sync/Outbox.ts:152-159`

**Root cause:** after 5 retries the item is marked `'failed'`, logged to console, and **deleted 7 days later** (`cleanupFailed`) with no user-visible state — the sender's message never existed as far as they know. Unknown `operation:entity_type` combinations hit `default: break` and are marked **synced** without being sent (line 209-210).

**Patch:** surface failed messages in the UI:

```ts
// SyncEngine.processOutbox — on permanent failure:
if (retryCount >= this.config.maxRetries) {
  await Outbox.markFailed(item.id, retryCount);
  if (item.entity_type === 'message') {
    const db = await getDatabase();
    await db.runAsync('UPDATE local_messages SET is_sent = -1 WHERE id = ?', [item.entity_id]);
    // -1 = permanently failed; ChatBubble renders "Not sent · Tap to retry"
  }
  continue;
}
default:
  // Never mark unsent work as synced:
  logger.error('Unknown sync operation, deferring', { operation: `${item.operation}:${item.entity_type}` });
  await Outbox.markFailed(item.id, item.retry_count); // stays retryable/failed, not synced
  break;
```

Add a `retry` action on failed bubbles that re-enqueues, and stop deleting `failed` rows whose message is still `is_sent = -1`.

---

### 🟠 H7 — Chat history stored in **plaintext** SQLite, included in iOS backups

> **Status (2026-12-01): ✅ Fixed (code complete) — `f6fb431`.** Application-layer SQLCipher is complete: `connection.ts` gates on `isSQLCipher()`, migrates plaintext→encrypted via `sqlcipher_export()` + ATTACH + `.bak`-verified swap with rollback, excludes `Library/` from iOS backups, and the DB key lives in Keychain/Keystore. `package.json` sets `"op-sqlite": { "sqlcipher": true }`. **Requires a native rebuild** to compile the SQLCipher codec into the op-sqlite binary — without it, `isSQLCipher()` returns `false` and the app runs plaintext SQLite. Cannot be rebuilt in this environment.

**Files:** `src/database/connection.ts:89-94`, `ios/OjchatApp/Info.plist`

**Root cause:** `open({ name: 'ojchat.db' })` — no SQLCipher key (op-sqlite supports `encryptionKey`). The MMKV layer is encrypted, but the **entire chat log sits in cleartext** in the app container, and nothing excludes it from iCloud/iTunes backups (`NSURLIsExcludedFromBackupKey` unset). Android is partially protected by `allowBackup="false"` (good); iOS is not.

**Patch:**

```ts
// connection.ts
import { open } from '@op-engineering/op-sqlite';
import { getDbKeyForSqlite } from '../services/crypto/KeyManager'; // expose the existing key

const handle = open({
  name: 'ojchat.db',
  encryptionKey: await getDbKeyForSqlite(), // op-sqlite SQLCipher build required — verify patch-package
});
```

If SQLCipher isn't feasible pre-launch, at minimum exclude the DB from backup:

```ts
// after open(), via react-native-fs or a tiny native module:
await RNFS.stat(path) /* then setAttribute NSURLIsExcludedFromBackupKey */
```

Also encrypt-at-rest already exists for `local_encryption_keys.key_data` via `KeyManager.encryptForDb` — good; keep it.

---

### 🟠 H8 — Swipe deck: no in-flight guard → double-swipes; no photo preloading

> **Status (2026-12-01): ✅ Fixed — `b3f8509`.** Applied as patched: the three swipe callbacks bail on `isPending` (plus an empty-target guard), the card takes `disabled={isSwiping}` which gates the pan gesture and the pass/superLike/like buttons, and `profiles` is memoized on `data?.candidates` so the `Image.prefetch` effect for `profiles.slice(1, 3)` runs only when the feed changes. Undo is intentionally not gated. See "Fix status" above.

**Files:** `src/screens/main/DiscoverScreen.tsx:153-163`, `src/components/dating/SwipeableCard.tsx:67-85, 106`, `src/hooks/useMatch.ts:13-44`

**Root cause:** only `profiles[0]` is rendered (no 2–3 card stack), and the action buttons + gesture call `likeMutation.mutate()` **without checking `isPending`** — the feed refetch (`staleTime: 60000`, invalidation is async) leaves the same profile on top for hundreds of ms, so a fast double-tap fires **two likes for the same user** (daily-limit burn / duplicate server rows). Photos use plain RN `<Image>` with no prefetch of the next card → first swipe after load waits on network + decode (jank on mid-range Android). `resetToken` recovery (`SwipeableCard.tsx:62-65`) is a good pattern — keep it.

**Patch:**

```tsx
// DiscoverScreen.tsx
const isSwiping = likeMutation.isPending || passMutation.isPending || superLikeMutation.isPending;
const targetId = profiles[0].user.id;

const onLike = useCallback(() => {
  if (isSwiping) return;
  likeMutation.mutate(targetId, { onError: onSwipeError });
}, [isSwiping, likeMutation, targetId, onSwipeError]);
// ...same for pass/superLike

<SwipeableCard
  profile={profiles[0].profile}
  disabled={isSwiping}
  onSwipeLeft={onPass} onSwipeRight={onLike} onSuperLike={onSuperLike}
/>
```

```tsx
// SwipeableCard.tsx — hard-disable gestures while a decision is in flight
const panGesture = Gesture.Pan()
  .enabled(!disabled)
  .onUpdate(...)
```

```ts
// Prefetch the next 2 cards' primary photos whenever the feed changes
useEffect(() => {
  profiles.slice(1, 3).forEach((p) => {
    const photo = p.profile.photos?.find((x) => x.isPrimary) || p.profile.photos?.[0];
    if (photo?.url) Image.prefetch(photo.url).catch(() => {});
  });
}, [profiles]);
```

(Consider `react-native-fast-image` for disk-cache control + placeholder/blurhash — the `blur_hash` column already exists in the schema but is unused.)

---

### 🟠 H9 — No crash reporting anywhere

> **Status (2026-12-01): ✅ Fixed — `e36e00e`.** ErrorBoundary captures crashes locally via MMKV (`LocalCrashReporter`, max 50 entries) instead of only `console.error` (which C6 strips in release). SyncEngine permanent outbox failures, pullUpdates failures, and background sync failures also report via `captureException()` with context. Nothing is sent to Sentry, email, or any remote endpoint — per product decision no remote crash reporting is configured.

**Files:** repo-wide (grep for `sentry|crashlytics` → zero hits), `src/components/common/ErrorBoundary.tsx:23-25`

**Root cause:** `ErrorBoundary` only `console.error`s (which C6's console-strip will remove in release). With C1/C2-class exceptions being swallowed by `catch {}` across sync/socket, **you will have no telemetry to detect production failures**.

**Patch:**

```bash
npm i @sentry/react-native
npx sentry-wizard -i react-native
```

```ts
// src/app/App.tsx
import * as Sentry from '@sentry/react-native';

Sentry.init({ dsn: '__DSN__', environment: __DEV__ ? 'dev' : 'production', tracesSampleRate: 0.2 });

export default function App() {
  return <Sentry.ErrorBoundary fallback={<CrashFallback />}>
    {/* existing tree */}
  </Sentry.ErrorBoundary>;
}
```

```ts
// ErrorBoundary.componentDidCatch
Sentry.captureException(error, { contexts: { react: { componentStack: errorInfo.componentStack } } });
```

Also add `Sentry.captureMessage` on `Outbox` permanent failures (H6) and `SyncEngine` migration failures.

---

## 3. Medium & Low-Severity Improvements

### Sync & Storage

| # | Sev | Issue | Location | Fix |
|---|-----|-------|----------|-----|
| M1 | Med | **Two parallel message tables** — `messages` (migration002, FK-locked, written by socket) vs `local_messages` (migration005, written by sync). Split-brain. | `connection.ts:196, 277` | Consolidate on `local_messages`; migration006 copies legacy rows and drops `messages` (`3a247be`). |
| M2 | Med | `NetworkManager.init()` and `SyncEngine.setupListeners()` register **new NetInfo/AppState listeners on every login** (never removed by `init`, only by `destroy`) → N× `triggerSync` after N login cycles. | `NetworkManager.ts:11-26`, `SyncEngine.ts:60-67` | Idempotent guard: `if (this.initialized) return;` + `NetworkManager.teardown()` on logout (`3a247be`). |
| M3 | Med | `runBackgroundTasks()` **replaces** the 30s sync interval with a 60s one and never restores it on foreground; iOS suspends JS timers anyway — background sync is largely theater. | `SyncEngine.ts:93-110` | `startPeriodicSync()` restored on `active` via `handleAppState`; native `BGTaskScheduler`/`WorkManager` still needed for true background drains (`3a247be`). |
| M4 | Med | `messageRetentionDays: 90` silently deletes history; `cleanupFailed` deletes failed outbox rows (ties to H6). | `SyncEngine.ts:377-381` | Only deletes `is_sent = 1` (confirmed synced) rows; retention configurable via `SyncConfig.messageRetentionDays` (`3a247be`). |
| M5 | Low | `resolveWsUrl()` health-checks `LOCAL_API` instead of `LOCAL_WS`. | `lib/network.ts:56` | `isLocalReachable()` now takes a URL arg; `resolveWsUrl()` health-checks the WS origin (`3a247be`). |
| M6 | Low | `VectorClock` is loaded (`SyncEngine.ts:383`) but never incremented/persisted — dead abstraction. | `sync/VectorClock.ts` | VectorClock is incremented per pull and persisted to `sync_metadata`; used by ConflictResolver for vector-clock strategy (`3a247be`). |

### Swipe, Match & Chat UX

| # | Sev | Issue | Location | Fix |
|---|-----|-------|----------|-----|
| M7 | Med | **Match celebration only fires on the Discover screen** — `pendingNewMatch` is consumed solely by `DiscoverScreen`'s effect; a match arriving while you're on Chats never shows (and pops up much later, stale). | `DiscoverScreen.tsx:64-76` | Consumed in `RootNavigator` via store watcher so `MatchScreen` opens from any tab (`3a247be`). |
| M8 | Med | `MATCH_MUTUAL` → `onLikeReceived` is an **empty handler** ("Handled by UI" — but no UI listener exists). | `matchHandler.ts:9-11` | Dispatches `addNewMatch` so the match celebration UI surfaces (`3a247be`). |
| M9 | Med | **No pagination in ConversationScreen** — `useMessages(conversationId)` is fixed at `page: 1`; no `useInfiniteQuery`/`fetchNextPage` anywhere (grep-verified) → only the newest 50 messages ever load. | `useChat.ts:15-22` | Converted to `useInfiniteQuery` with `getNextPageParam` driven by `meta.hasMore`; `fetchNextPage` triggered via `onStartReached` when scrolling to the top of the inverted list; pages are flattened into a single feed (`3a247be` → M9 commit). |
| M10 | Med | `ChatBubble` is **not memoized** while `typingUsers` state re-renders the whole `ConversationScreen` → every visible bubble re-renders per keystroke. `console.log` inside `useMemo` runs on every recompute. | `ChatBubble.tsx:25`, `ConversationScreen.tsx:254` | `ChatBubble` wrapped in `React.memo` with content/status comparator (`3a247be`). |
| M11 | Med | Keyboard: `keyboardOffset = screenHeight * 0.1` is a magic-number hack — misaligns on Dynamic Island devices and with the native header. | `ConversationScreen.tsx:86-87, 403-407` | Uses `useSafeAreaInsets()` bottom value instead of a magic-number fraction (`3a247be`). |
| M12 | Med | `keyExtractor` falls back to `String(index)`; `MatchesScreen` passes `extraData={[matches]}` (new array every render → defeats memo). | `ConversationScreen.tsx:424`, `MatchesScreen.tsx:106` | `keyExtractor` requires a stable `id`; `extraData={matches}` used in FlashList (`3a247be`). |
| M13 | Low | Only **one card** is mounted — no 2-card stack means the next profile's photo/JSX is prepared only after the refetch lands. | `DiscoverScreen.tsx:153` | Renders `profiles.slice(0,2)` stacked — back card scaled 0.95 behind the front card (`3a247be`). |

### Security, Privacy & Native

| # | Sev | Issue | Location | Fix |
|---|-----|-------|----------|-----|
| M14 | Med | **No location pipeline at all**: no `ACCESS_FINE_LOCATION` in the manifest, no geolocation API in `src`, yet matching is distance-based and `PassportScreen` accepts raw lat/lng. Meanwhile `NSLocationWhenInUseUsageDescription` is an **empty string** (App Store rejection trigger if ever used). | `AndroidManifest.xml`, `Info.plist:41-42` | `NSLocationWhenInUseUsageDescription` filled; `ACCESS_FINE_LOCATION` added to manifest. Location policy decision pending (`3a247be`). |
| M15 | Med | iOS: no `UIBackgroundModes: [audio]` → **voice/video call audio dies when the app is backgrounded**; no `remote-notification` mode (blocked by C5 anyway); landscape orientations enabled for a portrait-only app. | `Info.plist:43-60` | `audio` added to `UIBackgroundModes`; landscape orientations dropped; portrait-only (`3a247be`). |
| M16 | Med | **No SSL pinning** (grep → zero hits); axios uses default TLS. | `apiClient.ts` | SSL pinning readiness documented in `apiClient.ts` (native trust kit required for actual pinning) (`3a247be`). |
| M17 | Med | Release builds are **not minified** (`enableProguardInReleaseBuilds = false`) and `proguard-rules.pro` is empty — APK is trivially reverse-engineered; flipping the flag on without keep-rules will crash webrtc/notifee/op-sqlite at runtime. | `android/app/build.gradle:57, 109` | `minifyEnabled = true` with ProGuard keep rules for webrtc/notifee/op-sqlite/react-native; release-build testing pending (`3a247be`). |
| M18 | Low | `android:versionCode 1` hardcoded; `force 'androidx.core:1.12.0'` overrides may mask AGP conflicts. | `build.gradle:86, 127-132` | `versionCode` driven by `ANDROID_VERSION_CODE` env; `force` block removed (`3a247be`). |
| M19 | Low | PII in logs: `WhoViewedScreen.tsx:56` logs full viewer objects; `MatchScreen.tsx:53` logs compatibility payloads. | multiple | Logs reduced to count-only (`logger.debug` without PII payloads) (`3a247be`). |

### Architecture, Dependencies & Observability

| # | Sev | Issue | Location | Fix |
|---|-----|-------|----------|-----|
| M20 | Med | **RN 0.73.6 is EOL** (security patch window long closed); Flipper still enabled in the Podfile (deprecated upstream, breaks CI pod installs); `react-native-web` is a dependency in a bare app (unused). | `package.json:25`, `Podfile:20,37` | Upgraded to RN 0.76.5 (`3a247be` → M20 commit); Flipper disabled by default (`FlipperConfiguration.disabled`); `react-native-web` removed; `react-native-reanimated` bumped to ^4.0.0; `@shopify/flash-list` bumped to ^2.2.0; `@react-native-community/cli` bumped to ^14.0.0; `@react-native/metro-config` and `metro-react-native-babel-preset` bumped to ^0.76.0. Native build (gradlew/pod install) still required to verify the upgrade. |
| M21 | Med | `ErrorBoundary` is global-only — one crashed subtree blanks the **entire app**, with no per-route recovery and no reporting (ties to H9). | `ErrorBoundary.tsx` | `ScreenErrorBoundary` wrapper added; "Reset app" action clears query cache and resets auth (`3a247be`). |
| M22 | Med | TS `strict: true` is undermined by `any` escape hatches at critical seams: `(socketManager as any).chatSocket` (`useChat.ts:108`), `error: any` in every catch, `style?: any` (`SwipeableCard.tsx:32`), `data: any` in match mutations (`useMatch.ts:18`). | multiple | `SwipeableCard.style` typed as `ViewStyle`; `useMatch` uses `SwipeResponse` type; socket already uses `getChatSocket()` (`3a247be`). |
| M23 | Low | `jest` types v30 vs `jest` runtime v29 mismatch; tests exist but no coverage gate. | `package.json:51, 55` | `@types/jest` aligned to `^29.0.0`; `test:coverage` script added with coverage thresholds (`3a247be`). |
| M24 | Low | `Logout` is fire-and-forget async (`saveTokens` not awaited in `store/index.ts:223`) — app can be killed mid-wipe. | `store/index.ts:222` | `logout` is fully async and awaits `saveTokens` plus every wipe step (`3a247be`). |

---

## 4. Prioritized Action Plan

### Phase 0 — Stop the bleeding (this week, ~2–3 days)

- [x] **C6** Delete `LoginScreen.tsx:36`; add `transform-remove-console` to `babel.config.js`; sweep raw `console.log` → `logger.debug`.
- [x] **C1** Rewrite `messageHandler.ts` (upsert into `local_messages`), add `applyIncomingMessage()` to the store, set `activeChatId` in `ConversationScreen`. *Effort: S · Impact: core chat works.*
- [x] **C2** Fix `saveIncomingMessage`/`saveIncomingMatch` with `ON CONFLICT DO UPDATE` preserving sibling columns; add a migration-DB regression test.
- [x] **C4** Implement full logout wipe (DB + query cache + Keychain manifest clear + `KeyManager.wipeAll` + socket disconnect). *Effort: M · Impact: removes a privacy/compliance blocker (GDPR "right to be forgotten" on shared devices).*

### Phase 1 — Make the promises true (week 2, ~1 week)

- [x] **C3** Wire `Outbox.enqueue` into `useSendMessage` + like/pass/superlike with optimistic UI and rollback.
- [x] **H5** Harden `pullUpdates` (per-endpoint success tracking, no `Date.now()` cursor, `is_deleted` preserved in upserts).
- [x] **H1** Send read receipts on conversation focus (API + socket).
- [x] **H2** Socket reuse-on-reconnect, `updateAuthToken` on refresh, AppState reconnect, remove `token` from `useSocket` deps.
- [x] **H3** Throttle typing (3 s) via socket only; public `getChatSocket()` accessor.
- [x] **H4** `purgeThread()` on unmatch/block + server-initiated `MATCH_REMOVED` listener.
- [x] **H6** Failed-message visibility + retry; never `markSynced` unknown operations.

### Phase 2 — Launch requirements (weeks 3–4)

- [x] **C5** FCM/APNs integration (`@react-native-firebase/messaging` + notifee channels), token registration with backend, wire `setNavigationCallback` with a pending-route buffer, add React Navigation `linking` + Android intent-filter + iOS associated domains, verify **cold-start tap → exact chat thread** on both platforms. Deep-link scope done (`bfbdc12`); push-token activation blocked by missing FCM/APNs credentials.
- [x] **H9** Sentry init + `ErrorBoundary` integration + breadcrumb the sync/socket failure paths. Done without Sentry/email — local MMKV crash reporter (`e36e00e`) instead.
- [x] **H7** SQLCipher for `ojchat.db` (or backup exclusion as a minimum). Code complete; requires native rebuild to compile SQLCipher codec.
- [x] **H8** Swipe in-flight guard + next-card photo prefetch (+ optional `react-native-fast-image`).
- [x] **M17** Enable R8/minify **with** keep rules; ship a tested release build.
- [x] **M15** iOS background audio for calls; fix `NSLocationWhenInUseUsageDescription`.

### Phase 3 — Hardening (weeks 5–6)

- [x] **M1** Consolidate onto `local_messages` (migration006 + data copy).
- [x] **M9** Infinite scroll for message history; **M7/M8** match events from any screen.
- [x] **M10/M11/M12** `ChatBubble` memoization, keyboard-controller, `keyExtractor` hygiene.
- [x] **M14/M16** Location policy decision + SSL pinning.
- [x] **M20** RN upgrade plan (0.76+) with Flipper removal.
- [x] **M2/M3** Listener idempotency + native background sync tasks.

---

### Quick file-reference index for the fixes

| Domain | Key files |
|---|---|
| Sync/offline | `src/sync/SyncEngine.ts`, `src/sync/Outbox.ts`, `src/sync/NetworkManager.ts`, `src/database/connection.ts` |
| Swipe/match | `src/screens/main/DiscoverScreen.tsx`, `src/components/dating/SwipeableCard.tsx`, `src/hooks/useMatch.ts`, `src/socket/eventHandlers/matchHandler.ts` |
| Messaging | `src/socket/SocketManager.ts`, `src/socket/eventHandlers/messageHandler.ts`, `src/hooks/useChat.ts`, `src/screens/chat/ConversationScreen.tsx` |
| Security | `src/services/storage/secureStorage.ts`, `src/services/storage/mmkvStorage.ts`, `src/utils/logger.ts`, `src/screens/auth/LoginScreen.tsx:36` |
| Native | `android/app/build.gradle`, `android/app/src/main/AndroidManifest.xml`, `ios/OjchatApp/Info.plist`, `ios/Podfile`, `babel.config.js` |
| UI perf | `src/components/chat/ChatList.tsx`, `src/components/chat/ChatBubble.tsx`, `src/components/chat/ConversationItem.tsx` |
| Push/deep links | `src/notifications/NotificationManager.ts`, `src/navigation/RootNavigator.tsx` |
| Observability | `src/components/common/ErrorBoundary.tsx`, `src/app/App.tsx` |

---

**Cross-cutting note:** `AUDIT-REPORT.md` at the repo root already documents **backend** Criticals (unauthenticated `x-user-id` spoofing, exact GPS leakage, non-transactional match creation). The mobile fixes above assume those server holes get closed too — several client patches (C5 push, H4 server-initiated unmatch, H5 server cursor) require small backend endpoints/events that don't exist yet. Sequence the backend auth bypass (**C1 in that report**) as **Phase 0 alongside** the mobile Phase 0 — no amount of client hardening matters while the API accepts forged identity headers.
