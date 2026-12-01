import { Repository } from 'typeorm';

import { ChatService } from './chat.service';

describe('ChatService.sendMessage realtime event', () => {
  it('emits the persisted message with the recipient ids', async () => {
    const participantRepository = {
      findOne: jest
        .fn()
        .mockResolvedValue({ conversationId: 'conversation-1', userId: 'sender-1' }),
      update: jest.fn().mockResolvedValue(undefined),
      find: jest.fn().mockResolvedValue([{ userId: 'sender-1' }, { userId: 'recipient-1' }]),
    };
    const messageRepository = {
      create: jest.fn((data) => ({ ...data, id: 'message-1' })),
      save: jest.fn(async (message) => ({
        ...message,
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
        updatedAt: new Date('2026-12-01T10:00:00.000Z'),
      })),
    };
    const userRepository = {
      findOne: jest.fn().mockResolvedValue({ fullName: 'Sender' }),
    };
    const eventEmitter = { emit: jest.fn() };
    const service = new ChatService(
      {} as Repository<any>,
      participantRepository as unknown as Repository<any>,
      messageRepository as unknown as Repository<any>,
      {} as Repository<any>,
      {} as Repository<any>,
      userRepository as unknown as Repository<any>,
      {} as Repository<any>,
      {} as Repository<any>,
      {} as Repository<any>,
      eventEmitter as any,
    );

    await service.sendMessage('sender-1', 'conversation-1', { content: 'Hello', type: 'text' });

    expect(eventEmitter.emit).toHaveBeenCalledWith(
      'chat.message_sent',
      expect.objectContaining({
        conversationId: 'conversation-1',
        message: expect.objectContaining({ id: 'message-1', content: 'Hello' }),
        recipientIds: ['recipient-1'],
      }),
    );
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      'notification.send',
      expect.objectContaining({ userId: 'recipient-1', type: 'new_message' }),
    );
  });
});
