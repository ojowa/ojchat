import { LocalMessageRepository } from '../../database/repositories/localMessageRepository';
import { useAppStore, applyIncomingMessage } from '../../store';
import { Message } from '../../types/chat';
import { logger } from '../../utils/logger';

const MESSAGE_TYPES: ReadonlySet<Message['type']> = new Set([
  'text',
  'image',
  'voice',
  'audio',
  'video',
  'gif',
  'call',
]);
const MESSAGE_STATUSES: ReadonlySet<Message['status']> = new Set([
  'pending',
  'sent',
  'delivered',
  'read',
]);

export interface IncomingMessagePayload {
  id?: string;
  messageId?: string;
  conversationId?: string;
  senderId?: string;
  content?: string | null;
  type?: string;
  status?: string;
  mediaUrl?: string;
  duration?: number;
  reactions?: Message['reactions'];
  replyTo?: Message['replyTo'];
  replyToId?: string;
  createdAt?: string;
  updatedAt?: string;
  isRead?: boolean;
}

function isMessageType(value: string | undefined): value is Message['type'] {
  return !!value && MESSAGE_TYPES.has(value as Message['type']);
}

function isMessageStatus(value: string | undefined): value is Message['status'] {
  return !!value && MESSAGE_STATUSES.has(value as Message['status']);
}

/**
 * Normalizes the socket payload before it reaches the cache or local database.
 * The chat gateway currently sends `messageId`, while REST responses use `id`.
 */
export function normalizeIncomingMessage(payload: IncomingMessagePayload): Message | null {
  const id = payload.id?.trim() || payload.messageId?.trim();
  const conversationId = payload.conversationId?.trim();
  const senderId = payload.senderId?.trim();

  if (!id || !conversationId || !senderId) {
    logger.warn('Ignoring invalid incoming message', {
      hasId: Boolean(id),
      hasConversationId: Boolean(conversationId),
      hasSenderId: Boolean(senderId),
    });
    return null;
  }

  const now = new Date().toISOString();
  const createdAt = payload.createdAt || now;
  const updatedAt = payload.updatedAt || createdAt;
  const status = isMessageStatus(payload.status)
    ? payload.status
    : payload.isRead
      ? 'read'
      : 'sent';

  return {
    id,
    conversationId,
    senderId,
    content: payload.content ?? '',
    type: isMessageType(payload.type) ? payload.type : 'text',
    status,
    mediaUrl: payload.mediaUrl,
    duration: payload.duration,
    reactions: payload.reactions,
    replyTo: payload.replyTo ?? payload.replyToId,
    createdAt,
    updatedAt,
  };
}

export class MessageHandler {
  onNewMessage = async (payload: IncomingMessagePayload): Promise<void> => {
    const message = normalizeIncomingMessage(payload);
    if (!message) return;

    // Apply the realtime update first. A database failure must never prevent
    // the open conversation from rendering the message.
    try {
      await applyIncomingMessage(message);
    } catch (error) {
      logger.error('Failed to apply incoming message to the UI', {
        id: message.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }

    const state = useAppStore.getState();
    const incrementUnread =
      state.activeChatId !== message.conversationId && message.senderId !== state.user?.id;

    try {
      await LocalMessageRepository.upsertIncoming(message, { incrementUnread });
    } catch (error) {
      logger.warn('Failed to persist incoming message', {
        id: message.id,
        conversationId: message.conversationId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  onMessageUpdated = async (data: { id: string; content: string }): Promise<void> => {
    useAppStore.getState().updateMessage(data.id, { content: data.content });

    try {
      await LocalMessageRepository.updateContent(data.id, data.content);
    } catch (error) {
      logger.warn('Failed to persist updated message', {
        id: data.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  onMessageDeleted = async (data: { id: string; conversationId: string }): Promise<void> => {
    useAppStore.getState().removeMessage(data.id);

    try {
      await LocalMessageRepository.softDelete(data.id);
    } catch (error) {
      logger.warn('Failed to persist deleted message', {
        id: data.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  onMessageRead = async (data: {
    conversationId: string;
    messageId?: string;
    readAt: string;
    userId: string;
  }): Promise<void> => {
    const currentUserId = useAppStore.getState().user?.id;
    if (!currentUserId || data.userId === currentUserId) return;

    // A peer read receipt applies only to messages that the current user sent.
    if (data.messageId) {
      useAppStore.getState().updateMessage(data.messageId, { status: 'read' });
    }

    try {
      await LocalMessageRepository.markPeerRead(data.conversationId, currentUserId, data.messageId);
    } catch (error) {
      logger.warn('Failed to persist read receipt', {
        conversationId: data.conversationId,
        messageId: data.messageId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };
}
