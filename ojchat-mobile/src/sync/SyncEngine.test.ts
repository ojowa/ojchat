import { Outbox } from './Outbox';
import { SyncEngine } from './SyncEngine';
import { ENDPOINTS } from '../constants/endpoints';
import { getDatabase } from '../database/connection';
import { apiClient } from '../services/api/apiClient';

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

describe('H5: sync cursor safety', () => {
  const STORED_CURSOR = 1700000000000;

  const mockStoredCursor = (value: number | null) => {
    jest
      .mocked(getFirstAsync)
      .mockImplementation(((sql: string) =>
        String(sql).includes('last_sync_timestamp')
          ? Promise.resolve(value === null ? null : { value: String(value) })
          : Promise.resolve(null)) as any);
  };

  const findCursorWrite = () =>
    runAsync.mock.calls.find(([sql]) => String(sql).includes('last_sync_timestamp'));

  const emptyEndpoints = (url: string) => {
    const target = String(url);
    if (target.startsWith(ENDPOINTS.CHAT.SYNC)) return Promise.resolve({ data: { messages: [] } });
    if (target.startsWith(ENDPOINTS.MATCHING.SYNC))
      return Promise.resolve({ data: { matches: [] } });
    return Promise.resolve({ data: { data: null } });
  };

  test('holds the cursor when one endpoint fails instead of skipping its window', async () => {
    mockStoredCursor(STORED_CURSOR);
    jest.mocked(apiClient.get).mockImplementation(((url: string) => {
      const target = String(url);
      if (target.startsWith(ENDPOINTS.MATCHING.SYNC)) return Promise.reject(new Error('500'));
      if (target.startsWith(ENDPOINTS.CHAT.SYNC)) {
        return Promise.resolve({
          data: {
            messages: [
              {
                id: 'msg-h5',
                conversationId: 'conv-1',
                senderId: 'peer-1',
                content: 'hi',
                createdAt: '2026-12-01T14:00:00.000Z',
              },
            ],
          },
        }) as any;
      }
      return emptyEndpoints(url);
    }) as any);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    await (engine as any).pullUpdates();

    // The endpoint that answered still lands...
    expect(runAsync).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO local_conversations'),
      expect.arrayContaining(['conv-1']),
    );
    // ...but the cursor must not advance past the window we failed to read,
    // otherwise those messages are never requested again.
    expect(findCursorWrite()).toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  test('never jumps the cursor to the client clock when the profile has no updatedAt', async () => {
    mockStoredCursor(STORED_CURSOR);
    jest.mocked(apiClient.get).mockImplementation(((url: string) => {
      const target = String(url);
      if (target.startsWith(ENDPOINTS.USERS.SYNC)) {
        return Promise.resolve({ data: { data: { userId: 'user-1', fullName: 'No Timestamps' } } });
      }
      return emptyEndpoints(url);
    }) as any);

    await (engine as any).pullUpdates();

    expect(findCursorWrite()).toBeUndefined();
  });

  test('advances the cursor to a server-issued profile timestamp', async () => {
    mockStoredCursor(STORED_CURSOR);
    const profileTime = new Date('2026-12-01T15:00:00.000Z').getTime();
    jest.mocked(apiClient.get).mockImplementation(((url: string) => {
      const target = String(url);
      if (target.startsWith(ENDPOINTS.USERS.SYNC)) {
        return Promise.resolve({
          data: { data: { userId: 'user-1', updatedAt: '2026-12-01T15:00:00.000Z' } },
        });
      }
      return emptyEndpoints(url);
    }) as any);

    await (engine as any).pullUpdates();

    const cursorCall = findCursorWrite();
    expect(cursorCall).toBeDefined();
    expect(Number(cursorCall![1][0])).toBe(profileTime);
  });

  test('re-requests an overlap window so boundary rows are not skipped', async () => {
    mockStoredCursor(STORED_CURSOR);
    jest.mocked(apiClient.get).mockImplementation(((url: string) => emptyEndpoints(url)) as any);

    await (engine as any).pullUpdates();

    const urls = jest
      .mocked(apiClient.get)
      .mock.calls.map(([url]) => String(url))
      .filter((url) => url.includes('since='));
    expect(urls).toHaveLength(3);
    for (const url of urls) {
      expect(url).toContain(`since=${STORED_CURSOR - 5000}`);
    }
  });

  test('keeps the first pull on since=0', async () => {
    mockStoredCursor(null);
    jest.mocked(apiClient.get).mockImplementation(((url: string) => emptyEndpoints(url)) as any);

    await (engine as any).pullUpdates();

    const urls = jest
      .mocked(apiClient.get)
      .mock.calls.map(([url]) => String(url))
      .filter((url) => url.includes('since='));
    expect(urls).toHaveLength(3);
    for (const url of urls) {
      expect(url).toContain('since=0');
    }
  });

  test('a re-pulled message never resets is_deleted (audit H5 #4)', async () => {
    await (engine as any).saveIncomingMessage({
      id: 'msg-deleted',
      conversationId: 'conv-1',
      senderId: 'peer-1',
      content: 'deleted once',
      createdAt: '2026-12-01T16:00:00.000Z',
    });

    const [messageSql] = runAsync.mock.calls[1];
    expect(messageSql).toContain('ON CONFLICT(id) DO UPDATE');
    // Writing is_deleted = 0 here would resurrect a message the user deleted.
    expect(messageSql).not.toMatch(/is_deleted/);
  });

  test('the outbox placeholder write also preserves is_deleted', async () => {
    await (Outbox as any).writeToLocal('message', 'msg-local-1', {
      conversationId: 'conv-1',
      senderId: 'me',
      otherUserId: 'peer-1',
      content: 'pending',
    });

    // writeToLocal now routes through the repository, which upserts the
    // parent conversation first; find the message row among the writes.
    const [messageSql, messageParams] = runAsync.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO local_messages'),
    )!;
    expect(messageSql).toContain('ON CONFLICT(id) DO UPDATE');
    // Writing is_deleted = 0 here would resurrect a message the user deleted.
    expect(messageSql).not.toMatch(/is_deleted/);
    expect(messageSql).not.toContain('INSERT OR REPLACE');
    expect(messageParams).toEqual(expect.arrayContaining(['msg-local-1']));
  });
});

describe('C3: outbox replays idempotent sends and fast-fails rejections', () => {
  beforeEach(() => {
    jest.mocked(apiClient.post).mockReset();
  });

  test('CREATE:message replays a DTO-shaped body, not the raw outbox payload', async () => {
    const post = jest.mocked(apiClient.post);
    post.mockResolvedValue({ data: { id: 'msg-local-1' } } as any);

    await (engine as any).syncItem({
      id: 7,
      operation: 'CREATE',
      entity_type: 'message',
      entity_id: 'msg-local-1',
      payload: JSON.stringify({
        id: 'msg-local-1',
        conversationId: 'conv-1',
        senderId: 'me',
        otherUserId: 'peer-1',
        content: 'hi',
        createdAt: '2026-12-01T17:00:00.000Z',
      }),
    });

    const body = (post.mock.calls[0] as any[])[1];
    // The payload carries senderId/otherUserId/createdAt, which the API's
    // forbidNonWhitelisted ValidationPipe rejects; the replay must shape it
    // down to MessageDto fields only.
    expect(body).toEqual({
      id: 'msg-local-1',
      content: 'hi',
      type: 'text',
      mediaUrl: undefined,
      duration: undefined,
    });
    expect(body.senderId).toBeUndefined();
    expect(body.otherUserId).toBeUndefined();
    expect(body.createdAt).toBeUndefined();
    // The local row is marked sent under its client id (no id_mappings row).
    const sentWrite = runAsync.mock.calls.find(([sql]) => String(sql).includes('is_sent = 1'));
    expect(sentWrite![1]).toEqual(expect.arrayContaining(['msg-local-1']));
    expect(runAsync.mock.calls.some(([sql]) => String(sql).includes('id_mappings'))).toBe(false);
  });

  test('processOutbox returns the state-changes count and invalidates after a drain', async () => {
    const getAllAsync = jest.fn().mockResolvedValue([
      {
        id: 11,
        operation: 'CREATE',
        entity_type: 'message',
        entity_id: 'msg-11',
        payload: JSON.stringify({
          id: 'msg-11',
          conversationId: 'conv-1',
          content: 'drained',
        }),
        retry_count: 0,
        last_retry_at: Date.now() - 60000,
        created_at: Date.now() - 120000,
        status: 'pending',
      },
    ]);
    jest.mocked(getDatabase).mockResolvedValue({
      runAsync,
      getFirstAsync: jest.fn().mockResolvedValue({ other_user_id: 'peer-1' }),
      execAsync: jest.fn().mockResolvedValue(undefined),
      getAllAsync,
    } as any);
    jest.mocked(apiClient.post).mockResolvedValue({ data: { id: 'msg-11' } } as any);

    const count = await (engine as any).processOutbox();
    expect(count).toBe(1);

    // Synced (not failed), and the local message is marked is_sent = 1.
    const syncedWrite = runAsync.mock.calls.find(([sql]) =>
      String(sql).includes("status = 'synced'"),
    );
    expect(syncedWrite).toBeDefined();
    const sentWrite = runAsync.mock.calls.find(([sql]) => String(sql).includes('is_sent = 1'));
    expect(sentWrite![1]).toEqual(expect.arrayContaining(['msg-11']));
  });

  test('a 4xx rejection fast-fails instead of entering the backoff ladder', async () => {
    jest.mocked(getDatabase).mockResolvedValue({
      runAsync,
      getFirstAsync: jest.fn().mockResolvedValue({ other_user_id: 'peer-1' }),
      execAsync: jest.fn().mockResolvedValue(undefined),
      getAllAsync: jest.fn().mockResolvedValue([
        {
          id: 12,
          operation: 'CREATE',
          entity_type: 'message',
          entity_id: 'msg-12',
          payload: JSON.stringify({
            id: 'msg-12',
            conversationId: 'conv-1',
            content: 'blocked',
          }),
          retry_count: 0,
          last_retry_at: Date.now() - 60000,
          created_at: Date.now() - 120000,
          status: 'pending',
        },
      ]),
    } as any);
    jest
      .mocked(apiClient.post)
      .mockRejectedValue(Object.assign(new Error('forbidden'), { response: { status: 403 } }));

    await (engine as any).processOutbox();

    // Marked failed with maxRetries so the UI sees "Not sent" now, not after
    // minutes of backoff (audit C3/H6).
    const failedWrite = runAsync.mock.calls.find(([sql]) =>
      String(sql).includes("status = 'failed'"),
    );
    expect(failedWrite![1]).toEqual(expect.arrayContaining([5, 12]));
    // No further retry scheduling: not left pending.
    const pendingWrite = runAsync.mock.calls.find(([sql]) =>
      String(sql).includes("status = 'pending'"),
    );
    expect(pendingWrite).toBeUndefined();
  });

  test('a 408/429 stays pending for retry (not fast-failed)', async () => {
    jest.mocked(getDatabase).mockResolvedValue({
      runAsync,
      getFirstAsync: jest.fn().mockResolvedValue({ other_user_id: 'peer-1' }),
      execAsync: jest.fn().mockResolvedValue(undefined),
      getAllAsync: jest.fn().mockResolvedValue([
        {
          id: 13,
          operation: 'CREATE',
          entity_type: 'message',
          entity_id: 'msg-13',
          payload: JSON.stringify({
            id: 'msg-13',
            conversationId: 'conv-1',
            content: 'timeout',
          }),
          retry_count: 0,
          last_retry_at: Date.now() - 60000,
          created_at: Date.now() - 120000,
          status: 'pending',
        },
      ]),
    } as any);
    jest
      .mocked(apiClient.post)
      .mockRejectedValue(Object.assign(new Error('timeout'), { response: { status: 408 } }));

    await (engine as any).processOutbox();

    const failedWrite = runAsync.mock.calls.find(([sql]) =>
      String(sql).includes("status = 'failed'"),
    );
    expect(failedWrite).toBeUndefined();
    const pendingWrite = runAsync.mock.calls.find(([sql]) =>
      String(sql).includes("status = 'pending'"),
    );
    expect(pendingWrite).toBeDefined();
  });
});

describe('H6: outbox failures are surfaced instead of swallowed', () => {
  let errorSpy: jest.SpyInstance;

  const outboxRow = (overrides: Record<string, any> = {}) => ({
    id: 42,
    operation: 'CREATE',
    entity_type: 'message',
    entity_id: 'msg-h6',
    payload: JSON.stringify({ conversationId: 'conv-1', content: 'hi' }),
    retry_count: 4,
    // Far enough in the past that the exponential backoff has elapsed.
    last_retry_at: Date.now() - 60000,
    created_at: Date.now() - 120000,
    status: 'pending',
    ...overrides,
  });

  const setOutboxRows = (rows: any[]) => {
    const getAllAsync = jest.fn().mockResolvedValue(rows);
    jest.mocked(getDatabase).mockResolvedValue({
      runAsync,
      getFirstAsync,
      execAsync: jest.fn().mockResolvedValue(undefined),
      getAllAsync,
    } as any);
    return getAllAsync;
  };

  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.mocked(apiClient.post).mockReset();
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  test('a message that exhausts its retries is flagged is_sent = -1', async () => {
    setOutboxRows([outboxRow()]);
    jest.mocked(apiClient.post).mockRejectedValue(new Error('500'));

    await (engine as any).processOutbox();

    // The row is no longer retryable...
    const outboxWrite = runAsync.mock.calls.find(([sql]) =>
      String(sql).includes('local_sync_outbox'),
    );
    expect(outboxWrite![0]).toContain("status = 'failed'");

    // ...and the local message stops pretending it is still on its way.
    const messageWrite = runAsync.mock.calls.find(([sql]) =>
      String(sql).includes('UPDATE local_messages'),
    );
    expect(messageWrite).toBeDefined();
    expect(messageWrite![0]).toContain('is_sent = -1');
    expect(messageWrite![1]).toEqual(expect.arrayContaining(['msg-h6']));

    // It must never be marked synced, or the row would be swept away.
    expect(runAsync.mock.calls.some(([sql]) => String(sql).includes("status = 'synced'"))).toBe(
      false,
    );
    expect(errorSpy).toHaveBeenCalled();
  });

  test('a retryable failure leaves the message pending and does not flag it', async () => {
    setOutboxRows([outboxRow({ retry_count: 0 })]);
    jest.mocked(apiClient.post).mockRejectedValue(new Error('network'));

    await (engine as any).processOutbox();

    expect(runAsync.mock.calls.some(([sql]) => String(sql).includes('UPDATE local_messages'))).toBe(
      false,
    );
    const outboxWrite = runAsync.mock.calls.find(([sql]) =>
      String(sql).includes('local_sync_outbox'),
    );
    expect(outboxWrite![0]).toContain("status = 'pending'");
    expect(outboxWrite![1]).toEqual(expect.arrayContaining([1]));
  });

  test('an unknown operation throws instead of being marked synced', async () => {
    await expect(
      (engine as any).syncItem({
        id: 1,
        operation: 'CREATE',
        entity_type: 'profile_view',
        entity_id: 'x',
        payload: '{}',
      }),
    ).rejects.toThrow('Unknown sync operation CREATE:profile_view');
  });

  test('a message payload without conversationId fails instead of syncing', async () => {
    await expect(
      (engine as any).syncItem({
        id: 2,
        operation: 'CREATE',
        entity_type: 'message',
        entity_id: 'm1',
        payload: JSON.stringify({ content: 'hi' }),
      }),
    ).rejects.toThrow('conversationId');
    expect(apiClient.post).not.toHaveBeenCalled();
  });

  test('an item with no payload fails instead of being marked synced', async () => {
    await expect(
      (engine as any).syncItem({
        id: 3,
        operation: 'UPDATE',
        entity_type: 'profile',
        entity_id: 'u1',
        payload: null,
      }),
    ).rejects.toThrow('no payload');
  });

  test('a 2xx send whose body omits the id still clears the pending flag', async () => {
    jest.mocked(apiClient.post).mockResolvedValue({ data: {} } as any);

    await (engine as any).syncItem({
      id: 4,
      operation: 'CREATE',
      entity_type: 'message',
      entity_id: 'msg-99',
      payload: JSON.stringify({ conversationId: 'conv-1', content: 'hi' }),
    });

    const sentWrite = runAsync.mock.calls.find(([sql]) => String(sql).includes('is_sent = 1'));
    expect(sentWrite).toBeDefined();
    expect(sentWrite![1]).toEqual(expect.arrayContaining(['msg-99']));
    // No server id, so nothing may be written into id_mappings.
    expect(runAsync.mock.calls.some(([sql]) => String(sql).includes('id_mappings'))).toBe(false);
  });

  test('cleanupFailed keeps a failed row whose message is still is_sent = -1', async () => {
    await Outbox.cleanupFailed();

    const [sql] = runAsync.mock.calls[0];
    expect(sql).toContain("status = 'failed'");
    expect(sql).toContain('is_sent = -1');
    expect(sql).toContain('local_messages');
  });

  test('retryFailed requeues the row and returns its message to pending', async () => {
    const getAllAsync = setOutboxRows([{ id: 9, entity_type: 'message', entity_id: 'msg-h6' }]);

    const reset = await Outbox.retryFailed('msg-h6');

    expect(reset).toBe(1);
    expect(getAllAsync).toHaveBeenCalledWith(expect.stringContaining("status = 'failed'"), [
      'msg-h6',
    ]);

    const outboxReset = runAsync.mock.calls.find(([sql]) =>
      String(sql).includes('retry_count = 0'),
    );
    expect(outboxReset![0]).toContain("status = 'pending'");
    expect(outboxReset![1]).toEqual(['msg-h6']);

    const messageReset = runAsync.mock.calls.find(([sql]) =>
      String(sql).includes('UPDATE local_messages'),
    );
    expect(messageReset![0]).toContain('is_sent = 0');
    expect(messageReset![0]).toContain('is_sent = -1');
    expect(messageReset![1]).toEqual(expect.arrayContaining(['msg-h6']));
  });

  test('retryFailed returns 0 when nothing has failed', async () => {
    setOutboxRows([]);

    await expect(Outbox.retryFailed('msg-none')).resolves.toBe(0);
    expect(runAsync).not.toHaveBeenCalled();
  });
});
