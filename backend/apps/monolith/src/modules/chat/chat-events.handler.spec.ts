import { Message } from '@app/common/entities';

import { ChatEventsHandler } from './chat-events.handler';
import { ChatGateway } from './chat.gateway';
import { ChatMessageSentEvent } from './chat.events';

describe('ChatEventsHandler', () => {
  it('forwards REST-created messages to every recipient socket', () => {
    const sendToUser = jest.fn();
    const handler = new ChatEventsHandler({ sendToUser } as unknown as ChatGateway);
    const message = {
      id: 'message-1',
      conversationId: 'conversation-1',
      senderId: 'sender-1',
      content: 'Hello',
      type: 'text',
      status: 'sent',
      mediaUrl: null,
      duration: null,
      replyToId: null,
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
      updatedAt: new Date('2026-12-01T10:00:00.000Z'),
    } as unknown as Message;
    const event: ChatMessageSentEvent = {
      conversationId: 'conversation-1',
      message,
      recipientIds: ['recipient-1', 'recipient-2'],
    };

    handler.handleMessageSent(event);

    expect(sendToUser).toHaveBeenCalledTimes(2);
    expect(sendToUser).toHaveBeenNthCalledWith(
      1,
      'recipient-1',
      'message.received',
      expect.objectContaining({
        conversationId: 'conversation-1',
        messageId: 'message-1',
        senderId: 'sender-1',
        content: 'Hello',
        type: 'text',
        createdAt: '2026-12-01T10:00:00.000Z',
      }),
    );
    expect(sendToUser).toHaveBeenNthCalledWith(
      2,
      'recipient-2',
      'message.received',
      expect.any(Object),
    );
  });
});
