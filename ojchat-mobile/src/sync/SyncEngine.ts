import { AppState, AppStateStatus } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { getDatabase } from '../database/connection';
import { LocalMessageRepository } from '../database/repositories/localMessageRepository';
import { Outbox, SyncOperation } from './Outbox';
import { ConflictResolver, STRATEGY_MATRIX } from './strategies/conflictResolution';
import { NetworkManager } from './NetworkManager';
import { apiClient } from '../services/api/apiClient';
import { ENDPOINTS } from '../constants/endpoints';
import { FeedCacheRepository } from '../database/repositories/feedCacheRepository';
import { VectorClock } from './VectorClock';
import { Message } from '../types/chat';
import { getQueryClient, useAppStore } from '../store';
import { captureException } from '../utils/localCrashReporter';

/**
 * The sync endpoints answer with either a bare array or an object keyed by
 * entity (`{ messages: [...] }`, `{ matches: [...] }`); axios may also wrap it
 * in `{ data }`. Anything else yields [] instead of throwing, so one odd
 * payload cannot abort the whole pull.
 */
function unwrapList(payload: any, key: string): any[] {
  const body = payload?.data ?? payload;
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body[key])) return body[key];
  return [];
}

export interface SyncConfig {
  maxRetries: number;
  batchSize: number;
  syncIntervalMs: number;
  pullIntervalMs: number;
  feedCacheMaxAgeMs: number;
  messageRetentionDays: number;
}

const DEFAULT_CONFIG: SyncConfig = {
  maxRetries: 5,
  batchSize: 50,
  syncIntervalMs: 30000,
  pullIntervalMs: 300000,
  feedCacheMaxAgeMs: 86400000,
  messageRetentionDays: 90,
};

export class SyncEngine {
  /**
   * Window (ms) re-requested behind the stored cursor on every pull, so a
   * row sitting exactly on the cursor boundary is never skipped.
   */
  private static readonly PULL_OVERLAP_MS = 5000;
  private static instance: SyncEngine;
  private isSyncing = false;
  private syncInterval: ReturnType<typeof setInterval> | null = null;
  private pullInterval: ReturnType<typeof setInterval> | null = null;
  private conflictResolver = new ConflictResolver();
  private config: SyncConfig;
  private localVectorClock: VectorClock | null = null;
  private appStateSubscription: any = null;
  private netInfoUnsubscribe: (() => void) | null = null;

  private constructor(config?: Partial<SyncConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  static getInstance(config?: Partial<SyncConfig>): SyncEngine {
    if (!SyncEngine.instance) {
      SyncEngine.instance = new SyncEngine(config);
    }
    return SyncEngine.instance;
  }

  async initialize(): Promise<void> {
    await getDatabase();
    NetworkManager.init();
    this.localVectorClock = await this.loadVectorClock();
    this.setupListeners();
    this.startPeriodicSync();
  }

  private setupListeners(): void {
    this.appStateSubscription = AppState.addEventListener('change', this.handleAppState);
    this.netInfoUnsubscribe = NetInfo.addEventListener((info) => {
      if (info.isConnected) {
        this.triggerSync();
      }
    });
  }

  private handleAppState = (state: AppStateStatus): void => {
    if (state === 'active') {
      this.triggerSync();
    } else if (state === 'background') {
      this.runBackgroundTasks();
    }
  };

  private startPeriodicSync(): void {
    if (this.syncInterval) clearInterval(this.syncInterval);
    this.syncInterval = setInterval(() => {
      if (NetworkManager.isConnected()) {
        this.triggerSync();
      }
    }, this.config.syncIntervalMs);

    if (this.pullInterval) clearInterval(this.pullInterval);
    this.pullInterval = setInterval(() => {
      if (NetworkManager.isConnected()) {
        this.pullUpdates();
      }
    }, this.config.pullIntervalMs);
  }

  private async runBackgroundTasks(): Promise<void> {
    if (this.syncInterval) clearInterval(this.syncInterval);

    await this.checkpointDatabase();
    await FeedCacheRepository.clearExpired(this.config.feedCacheMaxAgeMs);
    await Outbox.cleanupFailed();
    await this.cleanupOldMessages();

    this.syncInterval = setInterval(async () => {
      if (NetworkManager.isConnected()) {
        try {
          await this.processOutbox();
        } catch (e) {
          console.error('Background outbox sync failed:', e);
          void captureException(e, { source: 'SyncEngine.backgroundSync' });
        }
      }
    }, 60000);
  }

  private async checkpointDatabase(): Promise<void> {
    try {
      const db = await getDatabase();
      await db.execAsync('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch (e) {
      console.error('WAL checkpoint failed:', e);
    }
  }

  async triggerSync(): Promise<void> {
    if (this.isSyncing || !NetworkManager.isConnected()) return;
    this.isSyncing = true;

    try {
      const stateChanges = await this.processOutbox();
      if (stateChanges > 0) this.invalidateAfterOutboxDrain();
      await this.pullUpdates();
      await this.cleanupCompletedItems();
    } catch (error) {
      console.error('Sync failed:', error);
    } finally {
      this.isSyncing = false;
    }
  }

  /**
   * A queued send or swipe just landed on the server (or failed for good).
   * The screens render server-backed queries, so they must refetch to show
   * the new state — this is what flips a pending bubble to sent, surfaces
   * "Not sent", and drops a queued swipe's profile from the deck (audit C3).
   */
  private invalidateAfterOutboxDrain(): void {
    const queryClient = getQueryClient();
    if (!queryClient) return;
    for (const queryKey of [
      ['messages'],
      ['conversations'],
      ['matchFeed'],
      ['matches'],
      ['planInfo'],
    ]) {
      queryClient.invalidateQueries({ queryKey });
    }
  }

  /**
   * Drains the outbox and returns how many rows changed state — synced, or
   * failed permanently. Callers refresh the UI only when that is non-zero so
   * an idle sync does not trigger refetches (audit C3).
   */
  private async processOutbox(): Promise<number> {
    const pending = await Outbox.getPending(this.config.batchSize);
    let stateChanges = 0;

    for (const item of pending) {
      const secondsUntilRetry = await Outbox.getSecondsUntilRetry(item);
      if (secondsUntilRetry > 0) {
        continue;
      }

      try {
        await this.syncItem(item);
        await Outbox.markSynced(item.id);
        stateChanges += 1;
      } catch (error: any) {
        const retryCount = (item.retry_count || 0) + 1;
        const status = error?.response?.status;
        // A 4xx (408/429 excluded — timeout and rate limit are temporary) is
        // an answer, not a transport failure: the server rejected this item
        // for good (blocked, not a participant, quota reached), so the
        // backoff ladder cannot help and the UI must see the failure now
        // instead of minutes later (audit C3/H6).
        const rejected =
          typeof status === 'number' &&
          status >= 400 &&
          status < 500 &&
          status !== 408 &&
          status !== 429;
        // `markFailed` reports whether the row has exhausted its retries. Only
        // then is the failure permanent — `console.error` and the local-message
        // flag have to agree with that threshold, otherwise the message would
        // show "Not sent" while the outbox keeps retrying (audit H6).
        const permanent = rejected
          ? await Outbox.markFailed(item.id, this.config.maxRetries)
          : await Outbox.markFailed(item.id, retryCount);
        if (permanent) {
          stateChanges += 1;
          console.error(
            rejected
              ? `Sync item ${item.id} rejected by the server (HTTP ${status}):`
              : `Sync item ${item.id} failed permanently after ${retryCount} attempts:`,
            error.message,
          );
          // Capture permanent sync failures locally for post-restart debugging
          // (audit H9 — no remote crash reporting, local MMKV only).
          void captureException(error, {
            source: 'SyncEngine.processOutbox',
            itemId: item.id,
            operation: item.operation,
            entityType: item.entity_type,
            entityId: item.entity_id,
            rejected,
            status,
            retryCount,
          });
          // A message that will never be retried by the outbox must stop
          // sitting in `is_sent = 0` forever; the conversation offers a manual
          // retry instead (audit H6).
          if (item.entity_type === 'message') {
            await LocalMessageRepository.markSendFailed(item.entity_id);
          }
        }
      }
    }
    return stateChanges;
  }

  private async syncItem(item: any): Promise<void> {
    const { operation, entity_type, entity_id, payload } = item;
    // A row that cannot be replayed must fail loudly. Returning normally would
    // mark it `synced` and delete it on the next sweep, silently dropping the
    // user's data (audit H6).
    if (!payload) {
      throw new Error(`Outbox item ${item.id} has no payload to replay`);
    }
    const data = JSON.parse(payload);

    switch (`${operation}:${entity_type}`) {
      case 'CREATE:message': {
        const conversationId = data.conversationId;
        if (!conversationId) {
          throw new Error('CREATE:message payload is missing conversationId');
        }
        // The payload doubles as the local-row source and carries fields the
        // API rejects under `forbidNonWhitelisted` (senderId, otherUserId,
        // createdAt), so the replay body is shaped to MessageDto (audit C3).
        const body = {
          id: data.id,
          content: data.content,
          type: data.type || data.contentType || 'text',
          mediaUrl: data.mediaUrl,
          duration: data.duration,
        };
        const msgResult = await apiClient.post(ENDPOINTS.CHAT.SEND(conversationId), body);
        // axios rejects on non-2xx, so a resolved POST means the server took
        // the message. The client id IS the server id, so the usual case is
        // an exact match; the response body covers rows queued without one.
        const serverId = msgResult.data?.id ?? msgResult.data?.data?.id;
        await Outbox.markMessageSynced(entity_id, serverId);
        break;
      }
      case 'UPDATE:profile':
        await apiClient.patch(ENDPOINTS.USERS.ME, data);
        break;
      case 'UPDATE:preference':
        await apiClient.put(ENDPOINTS.USERS.PREFERENCES, data);
        break;
      case 'CREATE:like':
        await apiClient.post(ENDPOINTS.MATCHING.LIKE(entity_id));
        break;
      case 'CREATE:pass':
        await apiClient.post(ENDPOINTS.MATCHING.PASS(entity_id));
        break;
      case 'CREATE:super_like':
        await apiClient.post(ENDPOINTS.MATCHING.SUPER_LIKE(entity_id));
        break;
      case 'CREATE:message_reaction': {
        const convId = data.conversationId;
        if (!convId) throw new Error('CREATE:message_reaction payload is missing conversationId');
        await apiClient.post(ENDPOINTS.CHAT.REACT(convId, entity_id), { emoji: data.emoji });
        break;
      }
      case 'DELETE:message': {
        const convId = data.conversationId;
        if (!convId) throw new Error('DELETE:message payload is missing conversationId');
        await apiClient.delete(ENDPOINTS.CHAT.DELETE(convId, entity_id));
        break;
      }
      case 'UPDATE:message_read': {
        const convId = data.conversationId;
        if (!convId) throw new Error('UPDATE:message_read payload is missing conversationId');
        await apiClient.put(ENDPOINTS.CHAT.READ(convId));
        break;
      }
      default:
        // Unknown operation: fail instead of pretending it synced (audit H6).
        throw new Error(`Unknown sync operation ${operation}:${entity_type}`);
    }
  }

  private async pullUpdates(): Promise<void> {
    const lastSync = await this.getLastSyncTimestamp();
    // Re-request a small window behind the cursor. The server's `since`
    // boundary (> vs >=) is unverified and either clock may drift, so a row
    // sitting exactly on the cursor has to be fetched again rather than
    // skipped. Every write below is an idempotent upsert, so the overlap is
    // free (audit H5 #3).
    const since = Math.max(0, lastSync - SyncEngine.PULL_OVERLAP_MS);
    let latestSync = lastSync;
    let allSucceeded = true;

    const results = await Promise.all([
      apiClient.get(`${ENDPOINTS.CHAT.SYNC}?since=${since}`).catch(() => null),
      apiClient.get(`${ENDPOINTS.MATCHING.SYNC}?since=${since}`).catch(() => null),
      apiClient.get(`${ENDPOINTS.USERS.SYNC}?since=${since}`).catch(() => null),
    ]);

    if (results.some((result) => result === null)) {
      // A failed endpoint must not look like "no new rows": the cursor is
      // held so the next pull re-requests the whole window (audit H5 #2).
      allSucceeded = false;
      console.warn('Pull updates partially failed; holding sync cursor', { lastSync });
    }

    const [messagesRes, matchesRes, profileRes] = results;

    try {
      const msgData = messagesRes?.data?.data ?? messagesRes?.data;
      const matchData = matchesRes?.data?.data ?? matchesRes?.data;
      const profileData = profileRes?.data?.data ?? profileRes?.data;

      const messages = unwrapList(msgData, 'messages');
      const matches = unwrapList(matchData, 'matches');
      const profile = profileData && typeof profileData === 'object' ? profileData : null;

      for (const msg of messages) {
        await this.saveIncomingMessage(msg);
        const msgTime = new Date(msg.createdAt).getTime();
        if (msgTime > latestSync) latestSync = msgTime;
      }

      for (const match of matches) {
        await this.saveIncomingMatch(match);
        const matchTime = new Date(match.matchedAt || match.createdAt).getTime();
        if (matchTime > latestSync) latestSync = matchTime;
      }

      if (profile) {
        await this.saveIncomingProfile(profile);
        // Never fall back to Date.now() (audit H5 #1): the cursor is compared
        // against server timestamps, so jumping to the client clock would
        // permanently skip every row created between the last server
        // timestamp and now. Without a server timestamp the cursor simply
        // does not move.
        const parsedProfileTime = profile.updatedAt ? new Date(profile.updatedAt).getTime() : NaN;
        const profileTime = Number.isFinite(parsedProfileTime) ? parsedProfileTime : lastSync;
        if (profileTime > latestSync) latestSync = profileTime;
      }

      if (allSucceeded && latestSync > lastSync) {
        await this.setLastSyncTimestamp(latestSync);
        // Increment and persist the vector clock so conflict resolution can
        // order concurrent profile/preference updates (audit M6).
        this.localVectorClock?.increment(useAppStore.getState().user?.id ?? 'device');
        await this.saveVectorClock();
      }
    } catch (error) {
      // Nothing is written on a throw, so the cursor stays where it was and
      // the failed window is re-requested on the next pull.
      console.error('Pull updates failed:', error);
      // Capture pull-update failures locally for post-restart debugging
      // (audit H9 — no remote crash reporting, local MMKV only).
      void captureException(error, { source: 'SyncEngine.pullUpdates' });
    }
  }

  private async saveIncomingMessage(msg: any): Promise<void> {
    // Rows are keyed by id/conversation_id/sender_id (all NOT NULL) and
    // local_messages has a foreign key to local_conversations. The old
    // INSERT OR REPLACE omitted other_user_id/created_at, so SQLite rejected
    // every row, the outer catch swallowed it, and the cursor never advanced
    // (C2). Route through the repository that inserts the parent row first
    // and upserts without clobbering sibling columns (unread_count, names).
    if (!msg?.id || !msg.conversationId || !msg.senderId) return;

    await LocalMessageRepository.upsertIncoming(
      {
        ...msg,
        type: msg.type || 'text',
        // Pull-sync payloads carry replyToId/isRead; the repository reads
        // replyTo/status.
        replyTo: msg.replyTo ?? msg.replyToId ?? null,
        status: msg.status ?? (msg.isRead ? 'read' : 'sent'),
      } as Message,
      // Unread counts are reconciled from the server's conversations
      // endpoint, so a re-pulled historical message must not bump the badge.
      { incrementUnread: false },
    );
  }

  private async saveIncomingMatch(match: any): Promise<void> {
    const db = await getDatabase();
    const now = Date.now();

    const otherUser = match.otherUser || {};
    const conversationId = match.conversationId || match.id;
    const otherUserId = otherUser.id || match.otherUserId;
    // other_user_id is TEXT NOT NULL: without it SQLite rejects the row and
    // the whole pull aborts (C2), so skip rather than crash the sync.
    if (!conversationId || !otherUserId) return;

    const matchedAt = new Date(match.matchedAt || match.createdAt).getTime();
    const createdAt = Number.isFinite(matchedAt) ? matchedAt : now;

    // ON CONFLICT DO UPDATE (never INSERT OR REPLACE) so columns written by
    // the message pull — last_message, unread_count, is_archived — survive.
    await db.runAsync(
      `INSERT INTO local_conversations
         (id, match_id, other_user_id, other_user_name, other_user_photo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         match_id = excluded.match_id,
         other_user_id = excluded.other_user_id,
         other_user_name = COALESCE(excluded.other_user_name, local_conversations.other_user_name),
         other_user_photo = COALESCE(excluded.other_user_photo, local_conversations.other_user_photo),
         updated_at = excluded.updated_at`,
      [
        conversationId,
        match.id,
        otherUserId,
        otherUser.fullName || match.otherUserName || null,
        otherUser.avatarUrl || match.otherUserPhoto || null,
        createdAt,
        now,
      ],
    );
  }

  private async saveIncomingProfile(profile: any): Promise<void> {
    const db = await getDatabase();
    const now = Date.now();

    const existing = await db.getFirstAsync<{ data: string; version: number }>(
      'SELECT data, version FROM local_profile_cache WHERE user_id = ?',
      [profile.userId],
    );

    if (existing) {
      const localData = JSON.parse(existing.data);
      const remoteUpdated = profile.updatedAt ? new Date(profile.updatedAt).getTime() : 0;
      const localUpdated = localData.updatedAt || 0;

      if (remoteUpdated <= localUpdated) return;

      const strategy = this.conflictResolver.getStrategyForEntity('profile');
      const resolved = this.conflictResolver.resolve(
        { ...localData, updatedAt: localUpdated, vectorClock: localData.vectorClock },
        { ...profile, updatedAt: remoteUpdated, vectorClock: profile.vectorClock },
        strategy,
      );
      await db.runAsync(
        `INSERT OR REPLACE INTO local_profile_cache (user_id, data, version, cached_at)
         VALUES (?, ?, ?, ?)`,
        [profile.userId, JSON.stringify(resolved), existing.version + 1, now],
      );
    } else {
      await db.runAsync(
        `INSERT OR REPLACE INTO local_profile_cache (user_id, data, version, cached_at)
         VALUES (?, ?, ?, ?)`,
        [profile.userId, JSON.stringify(profile), 1, now],
      );
    }
  }

  private async getLastSyncTimestamp(): Promise<number> {
    const db = await getDatabase();
    const row = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM sync_metadata WHERE key = 'last_sync_timestamp'",
    );
    return row ? parseInt(row.value, 10) : 0;
  }

  private async setLastSyncTimestamp(timestamp: number): Promise<void> {
    const db = await getDatabase();
    await db.runAsync(
      `INSERT OR REPLACE INTO sync_metadata (key, value, updated_at)
       VALUES ('last_sync_timestamp', ?, ?)`,
      [String(timestamp), Date.now()],
    );
  }

  private async cleanupCompletedItems(): Promise<void> {
    const db = await getDatabase();
    await db.runAsync("DELETE FROM local_sync_outbox WHERE status = 'synced' AND created_at < ?", [
      Date.now() - 86400000,
    ]);
  }

  private async cleanupOldMessages(): Promise<void> {
    const db = await getDatabase();
    const cutoff = Date.now() - this.config.messageRetentionDays * 86400000;
    await db.runAsync('DELETE FROM local_messages WHERE created_at < ? AND is_sent = 1', [cutoff]);
  }

  private async loadVectorClock(): Promise<VectorClock> {
    const db = await getDatabase();
    const row = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM sync_metadata WHERE key = 'vector_clock'",
    );
    if (row) {
      return new VectorClock(row.value);
    }
    return new VectorClock();
  }

  private async saveVectorClock(): Promise<void> {
    if (!this.localVectorClock) return;
    const db = await getDatabase();
    await db.runAsync(
      `INSERT INTO sync_metadata (key, value, updated_at) VALUES ('vector_clock', ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [this.localVectorClock.serialize()],
    );
  }

  async enqueue(operation: SyncOperation): Promise<void> {
    await Outbox.enqueue(operation);
  }

  getConflictResolver(): ConflictResolver {
    return this.conflictResolver;
  }

  destroy(): void {
    if (this.syncInterval) clearInterval(this.syncInterval);
    if (this.pullInterval) clearInterval(this.pullInterval);
    this.syncInterval = null;
    this.pullInterval = null;
    this.appStateSubscription?.remove();
    this.appStateSubscription = null;
    this.netInfoUnsubscribe?.();
    this.netInfoUnsubscribe = null;
  }
}
