import { getDatabase } from '../database/connection';
import { LocalMessageRepository } from '../database/repositories/localMessageRepository';
import { NetworkManager } from './NetworkManager';
import { Message } from '../types/chat';

export interface SyncOperation {
  operation: 'CREATE' | 'UPDATE' | 'DELETE';
  entityType: string;
  entityId: string;
  payload: Record<string, any>;
}

const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 300000;
const MAX_RETRY_COUNT = 5;

export class Outbox {
  static async enqueue(operation: SyncOperation): Promise<void> {
    const db = await getDatabase();
    const { entityType, entityId, operation: op, payload } = operation;

    const existing = await db.getFirstAsync<{ id: number }>(
      `SELECT id FROM local_sync_outbox
       WHERE entity_type = ? AND entity_id = ? AND operation = ? AND status IN ('pending', 'processing')
       LIMIT 1`,
      [entityType, entityId, op],
    );
    if (existing) return;

    await this.writeToLocal(entityType, entityId, payload);

    await db.runAsync(
      `INSERT INTO local_sync_outbox (operation, entity_type, entity_id, payload, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [op, entityType, entityId, JSON.stringify(payload), Date.now()],
    );

    if (NetworkManager.isConnected()) {
      const { SyncEngine } = await import('./SyncEngine');
      SyncEngine.getInstance().triggerSync();
    }
  }

  private static async writeToLocal(
    entityType: string,
    entityId: string,
    payload: Record<string, any>,
  ): Promise<void> {
    const db = await getDatabase();
    const now = Date.now();

    switch (entityType) {
      case 'message':
        // Route through the repository (audit C3): it creates the
        // local_conversations parent row first (FK + other_user_id NOT NULL)
        // and never downgrades a row the server has already confirmed. The
        // raw SQL below used to violate that FK on a fresh conversation and
        // stored `contentType` while callers send `type`, so every queued
        // voice/image message came back as plain text.
        await LocalMessageRepository.upsertPendingOutgoing(
          {
            id: entityId,
            conversationId: payload.conversationId,
            senderId: payload.senderId,
            content: payload.content,
            type: (payload.type || payload.contentType || 'text') as Message['type'],
            status: 'pending',
            mediaUrl: payload.mediaUrl,
            replyTo: payload.replyToId,
            duration: payload.duration,
            createdAt: payload.createdAt,
            updatedAt: payload.createdAt,
          },
          payload.otherUserId,
        );
        break;

      case 'preference':
        await db.runAsync(
          `INSERT OR REPLACE INTO local_preferences (key, value, updated_at, synced)
           VALUES (?, ?, ?, 0)`,
          [entityId, JSON.stringify(payload.value), now],
        );
        break;

      case 'profile':
        const existing = await db.getFirstAsync<{ data: string; version: number }>(
          'SELECT data, version FROM local_profile_cache WHERE user_id = ?',
          [entityId],
        );
        const version = existing ? existing.version + 1 : 1;
        await db.runAsync(
          `INSERT OR REPLACE INTO local_profile_cache (user_id, data, version, cached_at)
           VALUES (?, ?, ?, ?)`,
          [entityId, JSON.stringify(payload), version, now],
        );
        break;

      case 'like':
      case 'pass':
      case 'super_like':
        break;
    }
  }

  static async getPending(limit = 50): Promise<any[]> {
    const db = await getDatabase();
    const results = db.getAllAsync(
      `SELECT * FROM local_sync_outbox
       WHERE status = 'pending' AND retry_count < ?
       ORDER BY
         CASE entity_type
           WHEN 'message' THEN 0
           WHEN 'like' THEN 0
           WHEN 'super_like' THEN 0
           WHEN 'pass' THEN 0
           WHEN 'match' THEN 1
           WHEN 'profile' THEN 2
           WHEN 'preference' THEN 3
           ELSE 4
         END,
         created_at ASC
       LIMIT ?`,
      [MAX_RETRY_COUNT, limit],
    );
    return [...(await results)];
  }

  static async markSynced(id: number): Promise<void> {
    const db = await getDatabase();
    await db.runAsync("UPDATE local_sync_outbox SET status = 'synced' WHERE id = ?", [id]);
  }

  static async markFailed(id: number, retryCount: number): Promise<boolean> {
    const db = await getDatabase();
    if (retryCount >= MAX_RETRY_COUNT) {
      await db.runAsync(
        "UPDATE local_sync_outbox SET status = 'failed', retry_count = ?, last_retry_at = ? WHERE id = ?",
        [retryCount, Date.now(), id],
      );
      return true;
    }
    await db.runAsync(
      "UPDATE local_sync_outbox SET status = 'pending', retry_count = ?, last_retry_at = ? WHERE id = ?",
      [retryCount, Date.now(), id],
    );
    return false;
  }

  static async markMessageSynced(localId: string, serverId?: string): Promise<void> {
    const db = await getDatabase();
    await db.runAsync('UPDATE local_messages SET is_sent = 1, sent_at = ? WHERE id = ?', [
      Date.now(),
      localId,
    ]);
    // Without a server-issued id there is nothing to map, but the row is on
    // the server (a resolved POST), so it must still stop looking pending.
    if (serverId && serverId !== localId) {
      await db.runAsync(
        `INSERT OR REPLACE INTO id_mappings (local_id, server_id, entity_type, synced_at)
         VALUES (?, ?, 'message', datetime('now'))`,
        [localId, serverId],
      );
    }
  }

  static async cleanupFailed(): Promise<void> {
    const db = await getDatabase();
    const cutoff = Date.now() - 86400000 * 7;
    // A failed *message* row stays as long as its local message is still
    // `is_sent = -1`, so `retryFailed()` can pick it up whenever the user
    // taps retry — even long after the week-old sweep. Everything else ages
    // out on the normal schedule (audit H6).
    await db.runAsync(
      `DELETE FROM local_sync_outbox
       WHERE status = 'failed' AND last_retry_at < ?
         AND NOT (
           entity_type = 'message'
           AND entity_id IN (SELECT id FROM local_messages WHERE is_sent = -1)
         )`,
      [cutoff],
    );
  }

  /**
   * Requeues permanently failed items for an immediate retry. Pass an entity
   * id to retry just that row (used by "Tap to retry"), or omit it to sweep
   * every failed item. Returns how many rows were reset (audit H6).
   */
  static async retryFailed(entityId?: string): Promise<number> {
    const db = await getDatabase();
    const rows = entityId
      ? await db.getAllAsync<{ id: number; entity_type: string; entity_id: string }>(
          "SELECT id, entity_type, entity_id FROM local_sync_outbox WHERE status = 'failed' AND entity_id = ?",
          [entityId],
        )
      : await db.getAllAsync<{ id: number; entity_type: string; entity_id: string }>(
          "SELECT id, entity_type, entity_id FROM local_sync_outbox WHERE status = 'failed'",
        );
    if (rows.length === 0) return 0;

    await db.runAsync(
      `UPDATE local_sync_outbox
       SET status = 'pending', retry_count = 0, last_retry_at = NULL
       WHERE status = 'failed'${entityId ? ' AND entity_id = ?' : ''}`,
      entityId ? [entityId] : [],
    );

    const messageIds = rows
      .filter((row) => row.entity_type === 'message')
      .map((row) => row.entity_id);
    if (messageIds.length > 0) {
      await db.runAsync(
        `UPDATE local_messages SET is_sent = 0, updated_at = ?
         WHERE is_sent = -1 AND id IN (${messageIds.map(() => '?').join(', ')})`,
        [Date.now(), ...messageIds],
      );
    }

    if (NetworkManager.isConnected()) {
      const { SyncEngine } = await import('./SyncEngine');
      SyncEngine.getInstance().triggerSync();
    }

    return rows.length;
  }

  static getRetryDelay(attempt: number): number {
    const delay = Math.min(BACKOFF_BASE_MS * Math.pow(2, attempt), BACKOFF_MAX_MS);
    return delay + Math.random() * 1000;
  }

  static async getSecondsUntilRetry(item: any): Promise<number> {
    const retryCount = item.retry_count || 0;
    const lastRetry = item.last_retry_at || item.created_at;
    const delay = this.getRetryDelay(retryCount);
    const elapsed = Date.now() - lastRetry;
    return Math.max(0, (delay - elapsed) / 1000);
  }
}
