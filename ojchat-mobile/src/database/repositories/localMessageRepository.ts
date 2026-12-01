import { Message } from '../../types/chat';
import { getDatabase } from '../connection';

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
      [message.conversationId, message.senderId, message.content, createdAt, now, now],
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
