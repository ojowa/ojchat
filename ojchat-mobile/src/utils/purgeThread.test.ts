import { QueryClient } from '@tanstack/react-query';

import { logger } from './logger';
import { purgeThread } from './purgeThread';
import { getDatabase } from '../database/connection';
import { ConversationsResponse } from '../services/api/chatApi';
import { bindQueryClient, useAppStore } from '../store';
import { Match } from '../types/match';

jest.mock('../database/connection', () => ({
  getDatabase: jest.fn(),
}));

jest.mock('../services/storage/mmkvStorage', () => ({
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

jest.mock('../services/storage/secureStorage', () => ({
  secureStorage: {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    remove: jest.fn().mockResolvedValue(undefined),
    clear: jest.fn().mockResolvedValue(undefined),
  },
}));

const mockedGetDatabase = jest.mocked(getDatabase);
const runAsync = jest.fn();
const getFirstAsync = jest.fn();

const currentUserId = 'current-user';
const otherUserId = 'other-user';

const conversations: ConversationsResponse = {
  conversations: [
    {
      id: 'conversation-1',
      participantIds: [currentUserId, otherUserId],
      participantNames: {},
      participantAvatars: {},
      unreadCount: 3,
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-01T10:00:00.000Z',
    },
    {
      id: 'conversation-2',
      participantIds: [currentUserId, 'someone-else'],
      participantNames: {},
      participantAvatars: {},
      unreadCount: 1,
      createdAt: '2026-11-02T10:00:00.000Z',
      updatedAt: '2026-11-02T10:00:00.000Z',
    },
  ],
  meta: { page: 1, limit: 20, hasMore: false },
};

const matches: Match[] = [
  {
    id: 'match-1',
    user1Id: currentUserId,
    user2Id: otherUserId,
    matchedAt: '2026-11-01T10:00:00.000Z',
    conversationId: 'conversation-1',
    otherUser: { id: otherUserId, fullName: 'Other User' },
  },
];

describe('purgeThread', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    jest.clearAllMocks();
    runAsync.mockResolvedValue({ lastInsertRowId: 0, changes: 1 });
    getFirstAsync.mockResolvedValue(null);
    mockedGetDatabase.mockResolvedValue({
      runAsync,
      execAsync: jest.fn().mockResolvedValue(undefined),
      getFirstAsync,
      getAllAsync: jest.fn().mockResolvedValue([]),
    } as any);

    queryClient = new QueryClient();
    bindQueryClient(queryClient);

    queryClient.setQueryData(['messages', 'conversation-1', 1], {
      messages: [{ id: 'message-1', conversationId: 'conversation-1' }],
      meta: { page: 1, limit: 50, hasMore: true },
    });
    queryClient.setQueryData(['messages', 'conversation-1', 2], {
      messages: [{ id: 'message-2', conversationId: 'conversation-1' }],
      meta: { page: 2, limit: 50, hasMore: false },
    });
    queryClient.setQueryData(['messages', 'conversation-2', 1], {
      messages: [{ id: 'message-3', conversationId: 'conversation-2' }],
      meta: { page: 1, limit: 50, hasMore: false },
    });
    queryClient.setQueryData(['conversations', 1], conversations);
    queryClient.setQueryData(['matches', 1], { matches });

    useAppStore.setState({
      user: { id: currentUserId } as any,
      matches: [...matches],
      pendingNewMatch: matches[0],
      unreadCounts: { 'conversation-1': 3, 'conversation-2': 1 },
      totalUnread: 4,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    queryClient.clear();
  });

  test('removes every cached page of the purged thread', async () => {
    await purgeThread({
      matchId: 'match-1',
      conversationId: 'conversation-1',
      otherUserId,
    });

    expect(queryClient.getQueryData(['messages', 'conversation-1', 1])).toBeUndefined();
    expect(queryClient.getQueryData(['messages', 'conversation-1', 2])).toBeUndefined();
    expect(queryClient.getQueryData(['messages', 'conversation-2', 1])).toBeDefined();
    expect(queryClient.getQueryData(['conversations', 1])).toEqual({
      conversations: [conversations.conversations[1]],
      meta: conversations.meta,
    });
    expect(queryClient.getQueryData(['matches', 1])).toBeUndefined();

    expect(useAppStore.getState().matches).toEqual([]);
    expect(useAppStore.getState().pendingNewMatch).toBeNull();
    expect(useAppStore.getState().unreadCounts['conversation-1']).toBe(0);
    expect(useAppStore.getState().totalUnread).toBe(1);
  });

  test('deletes the local-first rows for the conversation', async () => {
    await purgeThread({ conversationId: 'conversation-1' });

    expect(runAsync).toHaveBeenCalledTimes(2);
    expect(runAsync.mock.calls[0][0]).toContain('DELETE FROM local_messages');
    expect(runAsync.mock.calls[0][1]).toEqual(['conversation-1']);
    expect(runAsync.mock.calls[1][0]).toContain('DELETE FROM local_conversations');
    expect(runAsync.mock.calls[1][1]).toEqual(['conversation-1']);
  });

  test('derives the conversation from the other user when the id is unknown', async () => {
    await purgeThread({ otherUserId });

    expect(queryClient.getQueryData(['messages', 'conversation-1', 1])).toBeUndefined();
    expect(queryClient.getQueryData(['conversations', 1])).toEqual({
      conversations: [conversations.conversations[1]],
      meta: conversations.meta,
    });
    expect(useAppStore.getState().matches).toEqual([]);
    expect(runAsync).toHaveBeenCalledTimes(2);
  });

  test('falls back to the local conversation row when no cache has it', async () => {
    queryClient.removeQueries({ queryKey: ['conversations'] });
    queryClient.removeQueries({ queryKey: ['matches'] });
    useAppStore.setState({ matches: [] });
    getFirstAsync.mockResolvedValue({ id: 'conversation-1' });

    await purgeThread({ otherUserId });

    expect(getFirstAsync.mock.calls[0][0]).toContain('other_user_id');
    expect(getFirstAsync.mock.calls[0][1]).toEqual([otherUserId]);
    expect(runAsync).toHaveBeenCalledTimes(2);
  });

  test('keeps the cache intact when the database is unavailable', async () => {
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mockedGetDatabase.mockRejectedValue(new Error('database unavailable'));

    await expect(purgeThread({ conversationId: 'conversation-1' })).resolves.toBeUndefined();

    expect(queryClient.getQueryData(['messages', 'conversation-1', 1])).toBeUndefined();
    expect(queryClient.getQueryData(['conversations', 1])).toEqual({
      conversations: [conversations.conversations[1]],
      meta: conversations.meta,
    });
    expect(warnSpy).toHaveBeenCalledWith(
      'Failed to delete local conversation',
      expect.objectContaining({ conversationId: 'conversation-1' }),
    );
  });
});
