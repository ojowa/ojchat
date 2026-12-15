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
    const blockRepository = { find: jest.fn().mockResolvedValue([]) };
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
      blockRepository as unknown as Repository<any>,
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

describe('ChatService.sendMessage idempotency (audit C3)', () => {
  const buildService = (messageRepository: Record<string, jest.Mock>) => {
    const participantRepository = {
      findOne: jest
        .fn()
        .mockResolvedValue({ conversationId: 'conversation-1', userId: 'sender-1' }),
      update: jest.fn().mockResolvedValue(undefined),
      find: jest.fn().mockResolvedValue([{ userId: 'sender-1' }, { userId: 'recipient-1' }]),
    };
    const userRepository = { findOne: jest.fn().mockResolvedValue({ fullName: 'Sender' }) };
    const blockRepository = { find: jest.fn().mockResolvedValue([]) };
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
      blockRepository as unknown as Repository<any>,
      eventEmitter as any,
    );
    return { service, eventEmitter };
  };

  const CLIENT_ID = '3f1a8f0e-6f2b-4c9d-9a11-0b2c3d4e5f60';

  it('returns the stored row and skips side effects when the client id already exists', async () => {
    const existing = { id: CLIENT_ID, content: 'Hello' };
    const messageRepository = {
      findOne: jest.fn().mockResolvedValue(existing),
      create: jest.fn(),
      save: jest.fn(),
    };
    const { service, eventEmitter } = buildService(messageRepository);

    const result = await service.sendMessage('sender-1', 'conversation-1', {
      id: CLIENT_ID,
      content: 'Hello',
      type: 'text',
    });

    expect(result).toBe(existing);
    expect(messageRepository.create).not.toHaveBeenCalled();
    expect(messageRepository.save).not.toHaveBeenCalled();
    // Unread counts and notifications were already handled by the first
    // attempt; a replay must not repeat them.
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  it('persists a fresh send under the client id', async () => {
    const messageRepository = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((data) => ({ ...data })),
      save: jest.fn(async (message) => ({ ...message, id: message.id ?? 'server-id' })),
    };
    const { service } = buildService(messageRepository);

    await service.sendMessage('sender-1', 'conversation-1', {
      id: CLIENT_ID,
      content: 'Hello',
      type: 'text',
    });

    expect(messageRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ id: CLIENT_ID, conversationId: 'conversation-1' }),
    );
  });

  it('ignores a non-uuid legacy id and lets the server generate one', async () => {
    const messageRepository = {
      findOne: jest.fn(),
      create: jest.fn((data) => ({ ...data, id: 'server-generated' })),
      save: jest.fn(async (message) => ({ ...message })),
    };
    const { service } = buildService(messageRepository);

    await service.sendMessage('sender-1', 'conversation-1', {
      id: 'local-conv-1-123-abc',
      content: 'Hello',
      type: 'text',
    });

    // The uuid check rejects the legacy id, so no dedupe lookup happens...
    expect(messageRepository.findOne).not.toHaveBeenCalled();
    // ...and the row is stored without that id.
    expect(messageRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ id: undefined }),
    );
  });

  it('returns the winner row when two replays race on the same id', async () => {
    const winner = { id: CLIENT_ID, content: 'Hello' };
    const messageRepository = {
      findOne: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(winner),
      create: jest.fn((data) => ({ ...data })),
      save: jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('duplicate key'), { code: '23505' })),
    };
    const { service } = buildService(messageRepository);

    const result = await service.sendMessage('sender-1', 'conversation-1', {
      id: CLIENT_ID,
      content: 'Hello',
      type: 'text',
    });

    expect(result).toBe(winner);
  });
});
