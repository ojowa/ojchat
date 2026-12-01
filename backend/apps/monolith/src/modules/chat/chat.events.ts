import { Message } from '@app/common/entities';

export const CHAT_MESSAGE_SENT_EVENT = 'chat.message_sent';

export interface ChatMessageSentEvent {
  conversationId: string;
  message: Message;
  recipientIds: string[];
}
