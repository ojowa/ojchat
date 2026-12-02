import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { CHAT_EVENTS, MATCH_EVENTS, MOMENT_EVENTS } from '@app/common/constants';

import { ChatGateway } from './chat.gateway';
import { CHAT_MESSAGE_SENT_EVENT, ChatMessageSentEvent } from './chat.events';

/** Emitted by MatchingService.unmatch()/UsersService.blockUser(). */
export interface MatchUnmatchEvent {
  matchId: string;
  userId: string;
  user1Id: string;
  user2Id: string;
  conversationId: string | null;
}

export interface MomentCreatedEvent {
  momentId: string;
  userId: string;
  recipientIds: string[];
}

@Injectable()
export class ChatEventsHandler {
  constructor(private readonly chatGateway: ChatGateway) {}

  @OnEvent(CHAT_MESSAGE_SENT_EVENT)
  handleMessageSent(event: ChatMessageSentEvent): void {
    const { message } = event;
    const payload = {
      conversationId: event.conversationId,
      messageId: message.id,
      senderId: message.senderId,
      content: message.content,
      type: message.type,
      status: message.status,
      mediaUrl: message.mediaUrl,
      duration: message.duration,
      replyToId: message.replyToId,
      createdAt: toIsoString(message.createdAt) ?? new Date().toISOString(),
      updatedAt: toIsoString(message.updatedAt) ?? new Date().toISOString(),
    };

    for (const recipientId of event.recipientIds) {
      this.chatGateway.sendToUser(recipientId, CHAT_EVENTS.MESSAGE_RECEIVED, payload);
    }
  }

  /**
   * Both sides of an unmatch/block purge their local thread, so the event has
   * to reach the other participant's device too — not only the one that
   * triggered the REST call (audit H4).
   */
  @OnEvent(MATCH_EVENTS.UNMATCH)
  handleUnmatch(event: MatchUnmatchEvent): void {
    const payload = {
      matchId: event.matchId,
      conversationId: event.conversationId ?? null,
      removedBy: event.userId,
    };

    for (const participantId of new Set([event.user1Id, event.user2Id])) {
      this.chatGateway.sendToUser(participantId, MATCH_EVENTS.MATCH_REMOVED, payload);
    }
  }

  @OnEvent(MOMENT_EVENTS.CREATED)
  handleMomentCreated(event: MomentCreatedEvent): void {
    const payload = { momentId: event.momentId, userId: event.userId };
    for (const recipientId of new Set(event.recipientIds)) {
      this.chatGateway.sendToUser(recipientId, MOMENT_EVENTS.CREATED, payload);
    }
  }
}

function toIsoString(value: Date | string | undefined): string | undefined {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
