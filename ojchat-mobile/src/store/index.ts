import { QueryClient } from '@tanstack/react-query';
import { create } from 'zustand';
import { devtools, persist } from 'zustand/middleware';

import { mmkvStorage } from '../services/storage/mmkvStorage';
import { secureStorage } from '../services/storage/secureStorage';
import { logger } from '../utils/logger';
import { STORAGE_KEYS } from '../constants/storageKeys';
import { User } from '../types/auth';
import { Message } from '../types/chat';
import { Match } from '../types/match';
import { wipeLocalDatabase } from '../database/connection';
import SocketManager from '../socket/SocketManager';
import { KeyManager } from '../services/crypto/KeyManager';

const TOKEN_KEY = 'com.ojchat.tokens';

interface TokenData {
  token: string | null;
  refreshToken: string | null;
  sessionId: string | null;
}

async function loadTokens(): Promise<TokenData> {
  try {
    const data = await secureStorage.get(TOKEN_KEY);
    if (data) return JSON.parse(data);
  } catch {}
  return { token: null, refreshToken: null, sessionId: null };
}

async function saveTokens(
  token: string | null,
  refreshToken: string | null,
  sessionId: string | null,
): Promise<void> {
  if (token || refreshToken || sessionId) {
    await secureStorage.set(TOKEN_KEY, JSON.stringify({ token, refreshToken, sessionId }));
  } else {
    await secureStorage.remove(TOKEN_KEY);
  }
}

let tokenWriteQueue: Promise<void> = Promise.resolve();

function queueTokenSave(
  token: string | null,
  refreshToken: string | null,
  sessionId: string | null,
) {
  const write = tokenWriteQueue.then(() => saveTokens(token, refreshToken, sessionId));
  tokenWriteQueue = write.catch((error) => {
    logger.warn('Failed to persist authentication tokens', {
      message: error instanceof Error ? error.message : String(error),
    });
  });
  return tokenWriteQueue;
}

interface AppState {
  user: User | null;
  token: string | null;
  refreshToken: string | null;
  sessionId: string | null;
  isAuthenticated: boolean;
  isLoggingOut: boolean;
  isBiometricEnabled: boolean;
  isOnline: boolean;
  activeChatId: string | null;
  unreadCounts: Record<string, number>;
  totalUnread: number;
  matches: Match[];
  pendingNewMatch: Match | null;
  setUser: (user: User) => void;
  setTokens: (token: string, refreshToken: string, sessionId?: string | null) => void;
  setAuthenticated: (auth: boolean) => void;
  setBiometricEnabled: (enabled: boolean) => void;
  setOnline: (online: boolean) => void;
  setActiveChatId: (id: string | null) => void;
  updateUnreadCount: (conversationId: string, count: number) => void;
  incrementUnread: (conversationId: string) => void;
  syncUnreadCounts: (counts: Record<string, number>) => void;
  addMessage: (message: Message) => void;
  updateMessage: (id: string, data: Partial<Message>) => void;
  removeMessage: (id: string) => void;
  markMessagesRead: (conversationId: string) => void;
  addNewMatch: (match: Match) => void;
  removeMatch: (matchId: string | null, otherUserId: string | null) => void;
  clearPendingMatch: () => void;
  logout: () => Promise<void>;
}

let queryClientRef: QueryClient | null = null;
let logoutPromise: Promise<void> | null = null;
export function bindQueryClient(client: QueryClient) {
  queryClientRef = client;
}

/**
 * Read access to the bound query client for code that runs outside React
 * (socket handlers, unmatch/block flows). Returns null before the app binds
 * its client, e.g. during tests that do not exercise queries.
 */
export function getQueryClient(): QueryClient | null {
  return queryClientRef;
}

const appPersistStorage = {
  getItem: async (name: string) => {
    await mmkvStorage.waitForInit();
    const value = mmkvStorage.getString(name);
    if (!value) return null;

    try {
      const parsed = JSON.parse(value);
      const tokens = await loadTokens();
      return {
        ...parsed,
        state: {
          ...parsed.state,
          token: tokens.token,
          refreshToken: tokens.refreshToken,
          sessionId: tokens.sessionId ?? null,
        },
      };
    } catch {
      mmkvStorage.remove(name);
      return null;
    }
  },
  setItem: async (name: string, value: unknown) => {
    await mmkvStorage.waitForInit();
    const data = value as { state?: TokenData & Record<string, unknown> };
    const tokens: TokenData = {
      token: data.state?.token || null,
      refreshToken: data.state?.refreshToken || null,
      sessionId: data.state?.sessionId || null,
    };
    const storedUser = data.state?.user as User | null | undefined;
    const matchesCurrentAuth = () => {
      const current = useAppStore.getState();
      return (
        tokens.token === current.token &&
        tokens.refreshToken === current.refreshToken &&
        tokens.sessionId === current.sessionId &&
        (storedUser?.id ?? null) === (current.user?.id ?? null) &&
        data.state?.isAuthenticated === current.isAuthenticated &&
        data.state?.isBiometricEnabled === current.isBiometricEnabled
      );
    };
    if (!matchesCurrentAuth()) return;
    await queueTokenSave(tokens.token, tokens.refreshToken, tokens.sessionId);
    if (!matchesCurrentAuth()) return;
    const sanitized = {
      ...data,
      state: {
        ...data.state,
        token: null,
        refreshToken: null,
        sessionId: null,
      },
    };
    mmkvStorage.set(name, JSON.stringify(sanitized));
  },
  removeItem: async (name: string) => {
    await mmkvStorage.waitForInit();
    mmkvStorage.remove(name);
  },
};

interface MessagesCacheData {
  messages?: Message[];
  [key: string]: unknown;
}

function patchMessagesCache(id: string, patch: Partial<Message> | null) {
  if (!queryClientRef) return;
  const queries = queryClientRef.getQueryCache().findAll({ queryKey: ['messages'] });
  for (const q of queries) {
    const data = q.state.data as MessagesCacheData | undefined;
    if (!data?.messages) continue;
    const messages = data.messages;
    if (patch === null) {
      const next = messages.filter((m) => m.id !== id);
      if (next.length !== messages.length) {
        queryClientRef.setQueryData(q.queryKey, { ...data, messages: next });
      }
    } else {
      let changed = false;
      const next = messages.map((m) => {
        if (m.id === id) {
          changed = true;
          return { ...m, ...patch };
        }
        return m;
      });
      if (changed) {
        queryClientRef.setQueryData(q.queryKey, { ...data, messages: next });
      }
    }
  }
}

/**
 * Applies a socket-delivered message to every cached page for its conversation.
 * Any in-flight REST request is cancelled first so a stale response cannot
 * overwrite the realtime message. Conversation unread counts are reconciled
 * from the server by the conversations query.
 */
export async function applyIncomingMessage(message: Message): Promise<void> {
  const client = queryClientRef;
  if (!client) return;

  try {
    await client.cancelQueries({ queryKey: ['messages', message.conversationId] });
  } catch {
    // A failed cancellation must not prevent the socket message from rendering.
  }

  const queries = client
    .getQueryCache()
    .findAll({ queryKey: ['messages', message.conversationId] });

  for (const query of queries) {
    client.setQueryData<MessagesCacheData>(query.queryKey, (current) => {
      if (!current) return { messages: [message] };
      if (!current.messages) return { ...current, messages: [message] };
      if (current.messages.some((m) => m.id === message.id)) return current;
      return { ...current, messages: [message, ...current.messages] };
    });
  }

  client.invalidateQueries({ queryKey: ['conversations'] });
}

export const useAppStore = create<AppState>()(
  devtools(
    persist(
      (set, get) => ({
        user: null,
        token: null,
        refreshToken: null,
        sessionId: null,
        isAuthenticated: false,
        isLoggingOut: false,
        isBiometricEnabled: false,
        isOnline: true,
        activeChatId: null,
        unreadCounts: {},
        totalUnread: 0,
        matches: [],
        pendingNewMatch: null,

        setUser: (user) => {
          if (get().isLoggingOut) {
            logger.warn('Ignoring user update while logout cleanup is running');
            return;
          }
          set({ user });
        },
        setTokens: (token, refreshToken, sessionId) => {
          if (get().isLoggingOut) {
            logger.warn('Ignoring token update while logout cleanup is running');
            return;
          }
          const nextSessionId = sessionId === undefined ? get().sessionId : sessionId;
          queueTokenSave(token, refreshToken, nextSessionId);
          set({ token, refreshToken, sessionId: nextSessionId });
        },
        setAuthenticated: (isAuthenticated) => {
          if (isAuthenticated && get().isLoggingOut) {
            logger.warn('Ignoring authentication update while logout cleanup is running');
            return;
          }
          set({ isAuthenticated });
        },
        setBiometricEnabled: (isBiometricEnabled) => set({ isBiometricEnabled }),
        setOnline: (isOnline) => set({ isOnline }),
        setActiveChatId: (activeChatId) => set({ activeChatId }),
        updateUnreadCount: (conversationId, count) =>
          set((state) => {
            const unreadCounts = { ...state.unreadCounts, [conversationId]: count };
            return {
              unreadCounts,
              totalUnread: Object.values(unreadCounts).reduce((a, b) => a + b, 0),
            };
          }),
        incrementUnread: (conversationId) =>
          set((state) => {
            const current = state.unreadCounts[conversationId] || 0;
            const unreadCounts = { ...state.unreadCounts, [conversationId]: current + 1 };
            return {
              unreadCounts,
              totalUnread: Object.values(unreadCounts).reduce((a, b) => a + b, 0),
            };
          }),
        syncUnreadCounts: (counts) =>
          set((state) => {
            const unreadCounts = { ...state.unreadCounts };
            for (const [conversationId, count] of Object.entries(counts)) {
              if (count > 0) {
                unreadCounts[conversationId] = count;
              } else {
                delete unreadCounts[conversationId];
              }
            }
            return {
              unreadCounts,
              totalUnread: Object.values(unreadCounts).reduce((a, b) => a + b, 0),
            };
          }),
        addMessage: (message) =>
          set((state) => {
            if (
              message.senderId !== state.user?.id &&
              message.conversationId !== state.activeChatId
            ) {
              const current = state.unreadCounts[message.conversationId] || 0;
              const unreadCounts = { ...state.unreadCounts, [message.conversationId]: current + 1 };
              return {
                unreadCounts,
                totalUnread: Object.values(unreadCounts).reduce((a, b) => a + b, 0),
              };
            }
            return {};
          }),
        updateMessage: (id, data) => {
          patchMessagesCache(id, data);
        },
        removeMessage: (id) => {
          patchMessagesCache(id, null);
        },
        markMessagesRead: (conversationId) =>
          set((state) => {
            const unreadCounts = { ...state.unreadCounts, [conversationId]: 0 };
            return {
              unreadCounts,
              totalUnread: Object.values(unreadCounts).reduce((a, b) => a + b, 0),
            };
          }),
        addNewMatch: (match) =>
          set((state) => {
            if (state.matches.some((m) => m.id === match.id)) {
              return { pendingNewMatch: match };
            }
            return { matches: [match, ...state.matches], pendingNewMatch: match };
          }),
        removeMatch: (matchId, otherUserId) =>
          set((state) => {
            if (!matchId && !otherUserId) return {};
            const isSame = (match: Match) =>
              (!!matchId && match.id === matchId) ||
              (!!otherUserId && match.otherUser?.id === otherUserId);
            const pendingNewMatch = state.pendingNewMatch;
            return {
              matches: state.matches.filter((match) => !isSame(match)),
              pendingNewMatch: pendingNewMatch && isSame(pendingNewMatch) ? null : pendingNewMatch,
            };
          }),
        clearPendingMatch: () => set({ pendingNewMatch: null }),
        logout: () => {
          if (logoutPromise) return logoutPromise;

          const accessToken = get().token;
          set({
            user: null,
            token: null,
            refreshToken: null,
            sessionId: null,
            isAuthenticated: false,
            isLoggingOut: true,
            isBiometricEnabled: false,
            activeChatId: null,
            unreadCounts: {},
            totalUnread: 0,
            matches: [],
            pendingNewMatch: null,
          });

          logoutPromise = (async () => {
            const reportCleanupFailure = (operation: string, error: unknown) =>
              logger.warn(`Failed to ${operation} on logout`, {
                message: error instanceof Error ? error.message : String(error),
              });

            const notificationCleanup = import('../notifications/NotificationManager')
              .then(({ NotificationManager }) =>
                NotificationManager.getInstance().logout(accessToken),
              )
              .catch((error) => reportCleanupFailure('stop notifications', error));
            const callCleanup = import('../webrtc/WebRTCManager')
              .then(({ default: WebRTCManager }) => WebRTCManager.getInstance().endCall())
              .catch((error) => reportCleanupFailure('end active call', error));
            const syncCleanup = import('../sync/SyncEngine')
              .then(({ SyncEngine }) => SyncEngine.getInstance().destroy())
              .catch((error) => reportCleanupFailure('stop sync engine', error));
            const networkCleanup = import('../sync/NetworkManager')
              .then(({ NetworkManager }) => NetworkManager.teardown())
              .catch((error) => reportCleanupFailure('stop network monitoring', error));

            await Promise.all([notificationCleanup, callCleanup, syncCleanup, networkCleanup]);
            try {
              SocketManager.getInstance().disconnect();
            } catch (error) {
              reportCleanupFailure('disconnect socket', error);
            }

            const queryClient = getQueryClient();
            if (queryClient) {
              try {
                await queryClient.cancelQueries();
              } catch (error) {
                reportCleanupFailure('cancel pending queries', error);
              }
              queryClient.clear();
            }
            try {
              await wipeLocalDatabase();
            } catch (error) {
              reportCleanupFailure('wipe local database', error);
            }

            try {
              await KeyManager.deleteAllKeys();
            } catch (error) {
              reportCleanupFailure('wipe crypto keys', error);
            }

            try {
              await tokenWriteQueue;
              await secureStorage.clear();
            } catch (error) {
              reportCleanupFailure('clear secure storage', error);
            }

            try {
              const { BiometricAuthService } = await import('../services/storage/biometricAuth');
              await BiometricAuthService.deleteCredentials();
            } catch (error) {
              reportCleanupFailure('clear biometric credentials', error);
            }

            try {
              mmkvStorage.clearAll();
            } catch (error) {
              reportCleanupFailure('clear persisted app state', error);
            }

            try {
              await queueTokenSave(null, null, null);
            } catch (error) {
              reportCleanupFailure('clear authentication tokens', error);
            }
          })().finally(() => {
            set({ isLoggingOut: false });
            logoutPromise = null;
          });
          return logoutPromise;
        },
      }),
      {
        name: STORAGE_KEYS.AUTH_PERSIST,
        storage: appPersistStorage,
        partialize: (state) => ({
          token: state.token,
          refreshToken: state.refreshToken,
          sessionId: state.sessionId,
          user: state.user,
          isAuthenticated: state.isAuthenticated,
          isBiometricEnabled: state.isBiometricEnabled,
        }),
      },
    ),
    { name: STORAGE_KEYS.DEVTOOLS_NAME },
  ),
);

// Test helper: read current state without subscribing (used by tests).
export function getAppState() {
  return useAppStore.getState();
}
