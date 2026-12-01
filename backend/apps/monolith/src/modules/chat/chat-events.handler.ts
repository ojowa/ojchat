import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { CHAT_EVENTS } from '@app/common/constants';

import { ChatGateway } from './chat.gateway';
import { CHAT_MESSAGE_SENT_EVENT, ChatMessageSentEvent } from './chat.events';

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
}

function toIsoString(value: Date | string | undefined): string | undefined {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
