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
}

async function loadTokens(): Promise<TokenData> {
  try {
    const data = await secureStorage.get(TOKEN_KEY);
    if (data) return JSON.parse(data);
  } catch {}
  return { token: null, refreshToken: null };
}

async function saveTokens(token: string | null, refreshToken: string | null): Promise<void> {
  if (token || refreshToken) {
    await secureStorage.set(TOKEN_KEY, JSON.stringify({ token, refreshToken }));
  } else {
    await secureStorage.remove(TOKEN_KEY);
  }
}

interface AppState {
  user: User | null;
  token: string | null;
  refreshToken: string | null;
  isAuthenticated: boolean;
  isBiometricEnabled: boolean;
  isOnline: boolean;
  activeChatId: string | null;
  unreadCounts: Record<string, number>;
  totalUnread: number;
  matches: Match[];
  pendingNewMatch: Match | null;
  setUser: (user: User) => void;
  setTokens: (token: string, refreshToken: string) => void;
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
    };
    await saveTokens(tokens.token, tokens.refreshToken);
    const sanitized = {
      ...data,
      state: {
        ...data.state,
        token: null,
        refreshToken: null,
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
        isAuthenticated: false,
        isBiometricEnabled: false,
        isOnline: true,
        activeChatId: null,
        unreadCounts: {},
        totalUnread: 0,
        matches: [],
        pendingNewMatch: null,

        setUser: (user) => set({ user }),
        setTokens: (token, refreshToken) => {
          saveTokens(token, refreshToken);
          set({ token, refreshToken });
        },
        setAuthenticated: (isAuthenticated) => set({ isAuthenticated }),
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

          logoutPromise = (async () => {
            // Socket teardown so the old account's connection can't receive
            // events after logout (audit H2/C4).
            SocketManager.getInstance().disconnect();

            // Stop the NetInfo listener so a new login cycle doesn't stack
            // triggerSync calls (audit M2). Lazily imported to avoid pulling
            // @react-native-community/netinfo into the module graph for tests.
            const { NetworkManager } = await import('../sync/NetworkManager');
            NetworkManager.teardown();

            // Clear React Query cache so the next account never sees stale
            // data from this account (audit C4 #2).
            const queryClient = getQueryClient();
            if (queryClient) queryClient.clear();

            // Wipe every app-owned table in the local database (audit C4 #1).
            try {
              await wipeLocalDatabase();
            } catch (error) {
              logger.warn('Failed to wipe local database on logout', {
                message: error instanceof Error ? error.message : String(error),
              });
            }

            // Wipe E2EE keys held in the database (audit C4 #3).
            try {
              await KeyManager.deleteAllKeys();
            } catch (error) {
              logger.warn('Failed to wipe crypto keys on logout', {
                message: error instanceof Error ? error.message : String(error),
              });
            }

            // Clear the Keychain / Keystore (tokens, db key, signing key,
            // ratchet state, mmkv key) (audit C4 #4).
            try {
              await secureStorage.clear();
            } catch (error) {
              logger.warn('Failed to clear secure storage on logout', {
                message: error instanceof Error ? error.message : String(error),
              });
            }

            // Clear MMKV (non-sensitive persisted UI state).
            try {
              mmkvStorage.clearAll();
            } catch (error) {
              logger.warn('Failed to clear MMKV on logout', {
                message: error instanceof Error ? error.message : String(error),
              });
            }

            // Await token cleanup so the app can't be killed mid-wipe (audit M24).
            await saveTokens(null, null);
            set({
              user: null,
              token: null,
              refreshToken: null,
              isAuthenticated: false,
              activeChatId: null,
              unreadCounts: {},
              totalUnread: 0,
              matches: [],
              pendingNewMatch: null,
            });
          })().finally(() => {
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
