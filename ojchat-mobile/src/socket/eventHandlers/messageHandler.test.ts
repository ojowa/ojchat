import { QueryClient } from '@tanstack/react-query';

import { MessageHandler, normalizeIncomingMessage } from './messageHandler';
import { getDatabase } from '../../database/connection';
import { bindQueryClient, useAppStore } from '../../store';
import { User } from '../../types/auth';
import { Message } from '../../types/chat';
import { logger } from '../../utils/logger';

jest.mock('../../database/connection', () => ({
  getDatabase: jest.fn(),
}));

jest.mock('../../services/storage/mmkvStorage', () => ({
  mmkvStorage: {
    waitForInit: jest.fn().mockResolvedValue(undefined),
    getString: jest.fn().mockReturnValue(null),
    set: jest.fn(),
    remove: jest.fn(),
    contains: jest.fn().mockReturnValue(false),
    getAllKeys: jest.fn().mockReturnValue([]),
    clearAll: jest.fn(),
  },
}));

jest.mock('../../services/storage/secureStorage', () => ({
  secureStorage: {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    remove: jest.fn().mockResolvedValue(undefined),
    clear: jest.fn().mockResolvedValue(undefined),
  },
}));

const mockedGetDatabase = jest.mocked(getDatabase);
const runAsync = jest.fn().mockResolvedValue({ lastInsertRowId: 0, changes: 1 });

const user = {
  id: 'current-user',
} as User;

const incomingMessage = {
  id: 'message-1',
  conversationId: 'conversation-1',
  senderId: 'other-user',
  content: 'Hello',
  type: 'text',
  status: 'sent',
  createdAt: '2026-11-30T12:00:00.000Z',
  updatedAt: '2026-11-30T12:00:00.000Z',
} satisfies Message;

describe('incoming message handling', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    jest.clearAllMocks();
    runAsync.mockResolvedValue({ lastInsertRowId: 0, changes: 1 });
    mockedGetDatabase.mockResolvedValue({
      runAsync,
      execAsync: jest.fn().mockResolvedValue(undefined),
      getFirstAsync: jest.fn().mockResolvedValue(null),
      getAllAsync: jest.fn().mockResolvedValue([]),
    } as any);

    queryClient = new QueryClient();
    bindQueryClient(queryClient);
    queryClient.setQueryData(['messages', incomingMessage.conversationId, 1], {
      messages: [],
      meta: { page: 1, limit: 50, hasMore: false },
    });

    useAppStore.setState({
      user,
      activeChatId: incomingMessage.conversationId,
      unreadCounts: {},
      totalUnread: 0,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    queryClient.clear();
  });

  test('normalizes the gateway messageId alias', () => {
    const normalized = normalizeIncomingMessage({
      messageId: 'gateway-message',
      conversationId: 'conversation-1',
      senderId: 'other-user',
      content: 'Hello',
      type: 'text',
      createdAt: '2026-11-30T12:00:00.000Z',
    });

    expect(normalized).toMatchObject({
      id: 'gateway-message',
      conversationId: 'conversation-1',
      senderId: 'other-user',
      status: 'sent',
    });
  });

  test('preserves the backend audio message type', () => {
    const normalized = normalizeIncomingMessage({
      id: 'audio-message',
      conversationId: 'conversation-1',
      senderId: 'other-user',
      content: 'https://cdn.example/voice.m4a',
      type: 'audio',
      createdAt: '2026-11-30T12:00:00.000Z',
    });

    expect(normalized?.type).toBe('audio');
  });

  test('persists to local-first tables and updates the open conversation cache', async () => {
    const handler = new MessageHandler();

    await handler.onNewMessage(incomingMessage);

    expect(runAsync).toHaveBeenCalledTimes(2);
    expect(runAsync.mock.calls[0][0]).toContain('INSERT INTO local_conversations');
    expect(runAsync.mock.calls[1][0]).toContain('INSERT INTO local_messages');

    const cached = queryClient.getQueryData<{ messages: Message[] }>([
      'messages',
      incomingMessage.conversationId,
      1,
    ]);
    expect(cached?.messages.map((message) => message.id)).toEqual([incomingMessage.id]);
    expect(useAppStore.getState().totalUnread).toBe(0);
  });

  test('updates the cache even when persistence fails', async () => {
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mockedGetDatabase.mockRejectedValueOnce(new Error('database unavailable'));
    const handler = new MessageHandler();
    const message = { ...incomingMessage, id: 'message-db-failure' };

    await expect(handler.onNewMessage(message)).resolves.toBeUndefined();

    const cached = queryClient.getQueryData<{ messages: Message[] }>([
      'messages',
      incomingMessage.conversationId,
      1,
    ]);
    expect(cached?.messages.map((item) => item.id)).toEqual([message.id]);
    expect(warnSpy).toHaveBeenCalledWith(
      'Failed to persist incoming message',
      expect.objectContaining({ id: message.id }),
    );
  });

  test('does not treat API cache membership as an unread signal', async () => {
    useAppStore.setState({ activeChatId: null });
    const message = { ...incomingMessage, id: 'message-already-fetched' };
    queryClient.setQueryData(['messages', incomingMessage.conversationId, 1], {
      messages: [message],
      meta: { page: 1, limit: 50, hasMore: false },
    });
    const handler = new MessageHandler();

    await handler.onNewMessage(message);

    expect(useAppStore.getState().unreadCounts[incomingMessage.conversationId]).toBeUndefined();
    expect(useAppStore.getState().totalUnread).toBe(0);
  });

  test('keeps duplicate socket deliveries idempotent', async () => {
    useAppStore.setState({ activeChatId: null });
    const handler = new MessageHandler();
    const message = { ...incomingMessage, id: 'message-duplicate' };

    await handler.onNewMessage(message);
    await handler.onNewMessage(message);

    const cached = queryClient.getQueryData<{ messages: Message[] }>([
      'messages',
      incomingMessage.conversationId,
      1,
    ]);
    expect(cached?.messages.filter((item) => item.id === message.id)).toHaveLength(1);
    expect(useAppStore.getState().totalUnread).toBe(0);
  });

  test('persists unread state in the local conversation row for an inactive chat', async () => {
    useAppStore.setState({ activeChatId: null });
    const handler = new MessageHandler();
    const message = { ...incomingMessage, id: 'message-local-unread' };

    await handler.onNewMessage(message);

    expect(runAsync).toHaveBeenCalledTimes(3);
    expect(runAsync.mock.calls[2][0]).toContain('unread_count = COALESCE(unread_count, 0) + 1');
  });

  test('does not let an in-flight REST response overwrite a socket message', async () => {
    let resolveRequest: (value: {
      messages: Message[];
      meta: { page: number; limit: number; hasMore: boolean };
    }) => void = () => undefined;
    const request = new Promise<{
      messages: Message[];
      meta: { page: number; limit: number; hasMore: boolean };
    }>((resolve) => {
      resolveRequest = resolve;
    });
    let markRequestStarted: () => void = () => undefined;
    const requestStarted = new Promise<void>((resolve) => {
      markRequestStarted = resolve;
    });
    const pendingRequest = queryClient
      .fetchQuery({
        queryKey: ['messages', incomingMessage.conversationId, 1],
        queryFn: () => {
          markRequestStarted();
          return request;
        },
      })
      .catch(() => undefined);
    await requestStarted;

    const handler = new MessageHandler();
    const message = { ...incomingMessage, id: 'message-during-request' };
    await handler.onNewMessage(message);

    resolveRequest({
      messages: [{ ...incomingMessage, id: 'stale-api-message' }],
      meta: { page: 1, limit: 50, hasMore: false },
    });
    await pendingRequest;

    const cached = queryClient.getQueryData<{ messages: Message[] }>([
      'messages',
      incomingMessage.conversationId,
      1,
    ]);
    expect(cached?.messages.map((item) => item.id)).toContain(message.id);
    expect(cached?.messages.map((item) => item.id)).not.toContain('stale-api-message');
  });

  test('treats a peer read receipt as an outgoing-message receipt', async () => {
    const outgoingMessage: Message = {
      ...incomingMessage,
      id: 'outgoing-message',
      senderId: user.id,
      status: 'sent',
    };
    queryClient.setQueryData(['messages', incomingMessage.conversationId, 1], {
      messages: [outgoingMessage],
      meta: { page: 1, limit: 50, hasMore: false },
    });
    useAppStore.setState({
      unreadCounts: { [incomingMessage.conversationId]: 2 },
      totalUnread: 2,
    });
    const handler = new MessageHandler();

    await handler.onMessageRead({
      conversationId: incomingMessage.conversationId,
      messageId: outgoingMessage.id,
      readAt: '2026-12-01T10:05:00.000Z',
      userId: 'other-user',
    });

    expect(useAppStore.getState().unreadCounts[incomingMessage.conversationId]).toBe(2);
    const cached = queryClient.getQueryData<{ messages: Message[] }>([
      'messages',
      incomingMessage.conversationId,
      1,
    ]);
    expect(cached?.messages[0].status).toBe('read');
    expect(runAsync.mock.calls[0][0]).toContain('sender_id = ?');
  });
});
