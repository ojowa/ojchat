import { getDatabase } from '../database/connection';
import { ENDPOINTS } from '../constants/endpoints';
import { apiClient } from '../services/api/apiClient';
import { SyncEngine } from './SyncEngine';

jest.mock('../database/connection', () => ({
  getDatabase: jest.fn(),
}));

jest.mock('../services/api/apiClient', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
}));

jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: { addEventListener: jest.fn(() => jest.fn()), fetch: jest.fn() },
  addEventListener: jest.fn(() => jest.fn()),
}));

const runAsync = jest.fn();
const getFirstAsync = jest.fn();
const engine = SyncEngine.getInstance();

beforeEach(() => {
  jest.clearAllMocks();
  runAsync.mockResolvedValue({ changes: 1, lastInsertRowId: 1 });
  getFirstAsync.mockResolvedValue(null);
  jest.mocked(getDatabase).mockResolvedValue({
    runAsync,
    getFirstAsync,
    execAsync: jest.fn().mockResolvedValue(undefined),
    getAllAsync: jest.fn().mockResolvedValue([]),
  } as any);
});

describe('C2: pull-sync persistence', () => {
  test('writes the conversation parent first with its NOT NULL columns, without INSERT OR REPLACE', async () => {
    await (engine as any).saveIncomingMessage({
      id: 'msg-1',
      conversationId: 'conv-1',
      senderId: 'peer-1',
      content: 'hello',
      createdAt: '2026-12-01T10:00:00.000Z',
    });

    // getFirstAsync runs the duplicate check first; runAsync then writes
    // parent row before the message row (FK on conversation_id).
    expect(runAsync).toHaveBeenCalledTimes(2);

    const [conversationSql, conversationParams] = runAsync.mock.calls[0];
    expect(conversationSql).toContain('INSERT INTO local_conversations');
    // other_user_id / created_at are TEXT NOT NULL with no default — omitting
    // them was the exact violation that killed every pull.
    expect(conversationSql).toContain('other_user_id');
    expect(conversationSql).toContain('created_at');
    expect(conversationSql).toMatch(/ON CONFLICT\(id\) DO UPDATE/);
    expect(conversationSql).not.toContain('INSERT OR REPLACE');
    expect(conversationParams).toEqual(expect.arrayContaining(['conv-1', 'peer-1']));

    const [messageSql, messageParams] = runAsync.mock.calls[1];
    expect(messageSql).toContain('INSERT INTO local_messages');
    expect(messageSql).toMatch(/ON CONFLICT\(id\) DO UPDATE/);
    expect(messageParams.slice(0, 3)).toEqual(['msg-1', 'conv-1', 'peer-1']);
  });

  test('maps pull-sync payload aliases (replyToId, isRead) onto the message row', async () => {
    await (engine as any).saveIncomingMessage({
      id: 'msg-2',
      conversationId: 'conv-1',
      senderId: 'peer-1',
      content: 'a reply',
      type: 'audio',
      replyToId: 'msg-1',
      isRead: true,
      createdAt: '2026-12-01T10:05:00.000Z',
    });

    const [, params] = runAsync.mock.calls[1];
    expect(params[4]).toBe('audio'); // content_type
    expect(params[6]).toBe('msg-1'); // reply_to_id
    expect(params[7]).toBe(1); // is_read
  });

  test('skips messages that cannot satisfy NOT NULL keys instead of aborting the pull', async () => {
    await (engine as any).saveIncomingMessage({
      id: 'msg-3',
      senderId: 'peer-1',
      content: 'no conversation',
    });
    await (engine as any).saveIncomingMessage({
      conversationId: 'conv-1',
      senderId: 'peer-1',
      content: 'no id',
    });
    await (engine as any).saveIncomingMessage({
      id: 'msg-4',
      conversationId: 'conv-1',
      content: 'no sender',
    });

    expect(runAsync).not.toHaveBeenCalled();
  });

  test('skips a match row that has no other_user_id rather than violating NOT NULL', async () => {
    await (engine as any).saveIncomingMatch({
      id: 'match-1',
      conversationId: 'conv-1',
      matchedAt: '2026-12-01T09:00:00.000Z',
    });

    expect(runAsync).not.toHaveBeenCalled();
  });

  test('upserts match metadata without wiping columns written by the message pull', async () => {
    await (engine as any).saveIncomingMatch({
      id: 'match-1',
      conversationId: 'conv-1',
      matchedAt: '2026-12-01T09:00:00.000Z',
      otherUser: { id: 'peer-1', fullName: 'Peer One', avatarUrl: 'https://cdn/peer.png' },
    });

    expect(runAsync).toHaveBeenCalledTimes(1);
    const [sql, params] = runAsync.mock.calls[0];
    expect(sql).toContain('INSERT INTO local_conversations');
    expect(sql).toMatch(/ON CONFLICT\(id\) DO UPDATE/);
    expect(sql).not.toContain('INSERT OR REPLACE');
    // These belong to the message pull and must survive a match upsert.
    expect(sql).not.toContain('unread_count');
    expect(sql).not.toContain('last_message');
    expect(sql).not.toContain('is_archived');
    expect(params[0]).toBe('conv-1');
    expect(params[1]).toBe('match-1');
    expect(params[2]).toBe('peer-1');
    expect(params[5]).toBe(new Date('2026-12-01T09:00:00.000Z').getTime());
  });

  test('pullUpdates persists rows and advances the sync cursor (the C2 headline)', async () => {
    const messageTime = new Date('2026-12-01T12:00:00.000Z').getTime();
    jest.mocked(apiClient.get).mockImplementation(((url: string) => {
      const target = String(url);
      if (target.startsWith(ENDPOINTS.CHAT.SYNC)) {
        // Backend answers `{ messages: [...] }`, not a bare array.
        return Promise.resolve({
          data: {
            messages: [
              {
                id: 'msg-9',
                conversationId: 'conv-1',
                senderId: 'peer-1',
                content: 'hi',
                createdAt: '2026-12-01T12:00:00.000Z',
              },
            ],
          },
        }) as any;
      }
      if (target.startsWith(ENDPOINTS.MATCHING.SYNC)) {
        return Promise.resolve({ data: { matches: [] } }) as any;
      }
      return Promise.resolve({ data: { data: null } }) as any;
    }) as any);

    await (engine as any).pullUpdates();

    // The message was written...
    expect(runAsync).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO local_conversations'),
      expect.arrayContaining(['conv-1']),
    );

    // ...and the cursor advanced past its timestamp (previously unreachable
    // because every save threw and the outer catch swallowed it).
    const cursorCall = runAsync.mock.calls.find(([sql]) =>
      String(sql).includes('last_sync_timestamp'),
    );
    expect(cursorCall).toBeDefined();
    expect(Number(cursorCall![1][0])).toBe(messageTime);
  });

  test('pullUpdates unwraps bare-array sync responses and still advances the cursor', async () => {
    const bareMessageTime = new Date('2026-12-01T13:00:00.000Z').getTime();
    jest.mocked(apiClient.get).mockImplementation(((url: string) => {
      const target = String(url);
      if (target.startsWith(ENDPOINTS.CHAT.SYNC)) {
        return Promise.resolve({
          data: [
            {
              id: 'msg-10',
              conversationId: 'conv-2',
              senderId: 'peer-2',
              content: 'bare',
              createdAt: '2026-12-01T13:00:00.000Z',
            },
          ],
        }) as any;
      }
      if (target.startsWith(ENDPOINTS.MATCHING.SYNC)) {
        return Promise.resolve({ data: [] }) as any;
      }
      return Promise.resolve({ data: { data: null } }) as any;
    }) as any);

    await (engine as any).pullUpdates();

    expect(runAsync).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO local_messages'),
      expect.arrayContaining(['msg-10']),
    );
    const cursorCall = runAsync.mock.calls.find(([sql]) =>
      String(sql).includes('last_sync_timestamp'),
    );
    expect(cursorCall).toBeDefined();
    expect(Number(cursorCall![1][0])).toBe(bareMessageTime);
  });
});
