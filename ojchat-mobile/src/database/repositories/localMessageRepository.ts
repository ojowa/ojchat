import { Message } from '../../types/chat';
import { getDatabase, type SQLiteDatabase } from '../connection';

interface PersistIncomingOptions {
  incrementUnread: boolean;
}

function toTimestamp(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : fallback;
}

function getReplyToId(message: Message): string | null {
  if (typeof message.replyTo === 'string') return message.replyTo;
  return message.replyTo?.id ?? null;
}

/**
 * `is_sent` is 0 = pending, 1 = sent, -1 = permanently failed. Anything that
 * is not 1 has not reached the server yet (audit H6).
 */
function statusFromIsSent(isSent: number | null | undefined): Message['status'] {
  if (isSent === 1) return 'sent';
  if (isSent === -1) return 'failed';
  return 'pending';
}

function rowToMessage(row: Record<string, any>): Message {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    content: row.content ?? '',
    type: (row.content_type as Message['type']) || 'text',
    status: statusFromIsSent(row.is_sent),
    mediaUrl: row.media_url ?? undefined,
    replyTo: row.reply_to_id ?? undefined,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export class LocalMessageRepository {
  /**
   * Persists an incoming message in the local-first tables. The conversation row
   * is created first because local_messages has a foreign key to it.
   */
  static async upsertIncoming(
    message: Message,
    { incrementUnread }: PersistIncomingOptions,
  ): Promise<void> {
    const db = await getDatabase();
    const now = Date.now();
    const createdAt = toTimestamp(message.createdAt, now);
    const existing = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM local_messages WHERE id = ? LIMIT 1',
      [message.id],
    );

    // For an incoming message the sender *is* the other participant, so the
    // sender id doubles as local_conversations.other_user_id.
    await LocalMessageRepository.upsertConversationParent(
      db,
      message,
      message.senderId,
      createdAt,
      now,
    );

    await db.runAsync(
      `INSERT INTO local_messages
         (id, conversation_id, sender_id, content, content_type, media_url,
          reply_to_id, is_sent, is_read, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         content = excluded.content,
         content_type = excluded.content_type,
         media_url = excluded.media_url,
         reply_to_id = excluded.reply_to_id,
         is_sent = MAX(local_messages.is_sent, excluded.is_sent),
         is_read = MAX(local_messages.is_read, excluded.is_read),
         updated_at = excluded.updated_at`,
      [
        message.id,
        message.conversationId,
        message.senderId,
        message.content,
        message.type,
        message.mediaUrl ?? null,
        getReplyToId(message),
        message.status === 'read' ? 1 : 0,
        createdAt,
        now,
      ],
    );

    if (incrementUnread && !existing) {
      await db.runAsync(
        `UPDATE local_conversations
         SET unread_count = COALESCE(unread_count, 0) + 1, updated_at = ?
         WHERE id = ?`,
        [now, message.conversationId],
      );
    }
  }

  /**
   * Creates/refreshes the conversation row a message hangs off. `local_messages`
   * has a foreign key to `local_conversations` and `other_user_id` is NOT NULL
   * with no default, so this must run first for both incoming and outgoing rows.
   */
  private static async upsertConversationParent(
    db: SQLiteDatabase,
    message: Message,
    otherUserId: string,
    createdAt: number,
    now: number,
  ): Promise<void> {
    await db.runAsync(
      `INSERT INTO local_conversations
         (id, other_user_id, last_message, last_message_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         last_message = CASE
           WHEN local_conversations.last_message_at IS NULL
             OR excluded.last_message_at >= local_conversations.last_message_at
           THEN excluded.last_message
           ELSE local_conversations.last_message
         END,
         last_message_at = MAX(
           COALESCE(local_conversations.last_message_at, 0),
           excluded.last_message_at
         ),
         updated_at = excluded.updated_at`,
      [message.conversationId, otherUserId, message.content, createdAt, now, now],
    );
  }

  /**
   * Shared writer for outgoing rows. `isSent` is 0 while the message is
   * queued or in flight (audit C3) and -1 once it has permanently failed
   * (audit H6); a row the server has already confirmed (`is_sent = 1`) is
   * never downgraded.
   */
  private static async upsertOutgoingRow(
    message: Message,
    otherUserId: string | undefined,
    isSent: 0 | -1,
  ): Promise<void> {
    const db = await getDatabase();
    const now = Date.now();
    const createdAt = toTimestamp(message.createdAt, now);

    // `local_conversations.other_user_id` is NOT NULL: fall back to the
    // cached conversation row when the caller does not know the other
    // participant, and fail loudly when neither exists — an insert that
    // violates the constraint would silently lose the send (audit C3).
    const parentOtherUser =
      otherUserId ||
      (
        await db.getFirstAsync<{ other_user_id: string }>(
          'SELECT other_user_id FROM local_conversations WHERE id = ? LIMIT 1',
          [message.conversationId],
        )
      )?.other_user_id;
    if (!parentOtherUser) {
      throw new Error(
        `Cannot persist outgoing message: unknown conversation ${message.conversationId}`,
      );
    }

    await LocalMessageRepository.upsertConversationParent(
      db,
      message,
      parentOtherUser,
      createdAt,
      now,
    );

    await db.runAsync(
      `INSERT INTO local_messages
         (id, conversation_id, sender_id, content, content_type, media_url,
          reply_to_id, is_sent, is_read, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ${isSent}, 0, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         content = excluded.content,
         content_type = excluded.content_type,
         media_url = excluded.media_url,
         reply_to_id = excluded.reply_to_id,
         is_sent = CASE WHEN local_messages.is_sent = 1 THEN 1 ELSE ${isSent} END,
         updated_at = excluded.updated_at`,
      [
        message.id,
        message.conversationId,
        message.senderId,
        message.content,
        message.type,
        message.mediaUrl ?? null,
        getReplyToId(message),
        createdAt,
        now,
      ],
    );
  }

  /**
   * Persists an outgoing message that is queued for the outbox or still in
   * flight, flagged `is_sent = 0`, so the conversation can render it as
   * pending instead of waiting on the network (audit C3).
   */
  static async upsertPendingOutgoing(message: Message, otherUserId?: string): Promise<void> {
    await LocalMessageRepository.upsertOutgoingRow(message, otherUserId, 0);
  }

  /**
   * Persists an outgoing message the server never acknowledged, flagged
   * `is_sent = -1`, so the conversation can render "Not sent" instead of the
   * message silently disappearing (audit H6).
   */
  static async upsertFailedOutgoing(message: Message, otherUserId: string): Promise<void> {
    await LocalMessageRepository.upsertOutgoingRow(message, otherUserId, -1);
  }

  /** Flags a local message as permanently failed (`is_sent = -1`, audit H6). */
  static async markSendFailed(id: string): Promise<void> {
    const db = await getDatabase();
    await db.runAsync(
      `UPDATE local_messages SET is_sent = -1, updated_at = ?
       WHERE id = ? AND is_sent <> 1`,
      [Date.now(), id],
    );
  }

  /** Returns a failed row to `is_sent = 0` while a retry is in flight (audit H6). */
  static async markSendPending(id: string): Promise<void> {
    const db = await getDatabase();
    await db.runAsync(
      `UPDATE local_messages SET is_sent = 0, updated_at = ?
       WHERE id = ? AND is_sent <> 1`,
      [Date.now(), id],
    );
  }

  /**
   * Local messages that never reached the server (`is_sent <> 1`), oldest
   * first. These are the rows the server list can never contain, so the
   * conversation merges them into the feed (audit H6).
   */
  static async getUnsent(conversationId?: string): Promise<Message[]> {
    const db = await getDatabase();
    const where = conversationId
      ? 'WHERE conversation_id = ? AND is_sent <> 1 AND is_deleted = 0'
      : 'WHERE is_sent <> 1 AND is_deleted = 0';
    const params = conversationId ? [conversationId] : [];
    const rows = await db.getAllAsync<Record<string, any>>(
      `SELECT * FROM local_messages ${where} ORDER BY created_at ASC`,
      params,
    );
    return rows.map(rowToMessage);
  }

  /**
   * Drops a local-only row after it finally reached the server. Rows already
   * reported as sent are left alone so a stale retry can never delete a
   * message the peer has seen (audit H6).
   */
  static async removeLocal(id: string): Promise<void> {
    const db = await getDatabase();
    await db.runAsync('DELETE FROM local_messages WHERE id = ? AND is_sent <> 1', [id]);
  }

  static async markConversationRead(conversationId: string, currentUserId: string): Promise<void> {
    const db = await getDatabase();
    const now = Date.now();

    await db.runAsync(
      'UPDATE local_conversations SET unread_count = 0, updated_at = ? WHERE id = ?',
      [now, conversationId],
    );
    await db.runAsync(
      `UPDATE local_messages
       SET is_read = 1, updated_at = ?
       WHERE conversation_id = ? AND sender_id <> ?`,
      [now, conversationId, currentUserId],
    );
  }

  static async markPeerRead(
    conversationId: string,
    currentUserId: string,
    messageId?: string,
  ): Promise<void> {
    const db = await getDatabase();
    const now = Date.now();

    if (messageId) {
      await db.runAsync(
        `UPDATE local_messages
         SET is_read = 1, updated_at = ?
         WHERE conversation_id = ? AND sender_id = ? AND id = ?`,
        [now, conversationId, currentUserId, messageId],
      );
      return;
    }

    await db.runAsync(
      `UPDATE local_messages
       SET is_read = 1, updated_at = ?
       WHERE conversation_id = ? AND sender_id = ?`,
      [now, conversationId, currentUserId],
    );
  }

  static async updateContent(id: string, content: string): Promise<void> {
    const db = await getDatabase();
    await db.runAsync('UPDATE local_messages SET content = ?, updated_at = ? WHERE id = ?', [
      content,
      Date.now(),
      id,
    ]);
  }

  static async softDelete(id: string): Promise<void> {
    const db = await getDatabase();
    await db.runAsync('UPDATE local_messages SET is_deleted = 1, updated_at = ? WHERE id = ?', [
      Date.now(),
      id,
    ]);
  }

  /** Resolves the local conversation belonging to another user, if cached. */
  static async findConversationIdByOtherUser(otherUserId: string): Promise<string | null> {
    const db = await getDatabase();
    const row = await db.getFirstAsync<{ id: string }>(
      `SELECT id FROM local_conversations
       WHERE other_user_id = ?
       ORDER BY COALESCE(last_message_at, updated_at) DESC
       LIMIT 1`,
      [otherUserId],
    );
    return row?.id ?? null;
  }

  /**
   * Removes a conversation and its messages from the local-first tables.
   * Messages go first because local_messages has a foreign key to the
   * conversation row.
   */
  static async removeConversation(conversationId: string): Promise<void> {
    const db = await getDatabase();
    await db.runAsync('DELETE FROM local_messages WHERE conversation_id = ?', [conversationId]);
    await db.runAsync('DELETE FROM local_conversations WHERE id = ?', [conversationId]);
  }
}
