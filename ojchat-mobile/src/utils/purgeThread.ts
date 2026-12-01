import { QueryClient } from '@tanstack/react-query';

import { logger } from './logger';
import { LocalMessageRepository } from '../database/repositories/localMessageRepository';
import { ConversationsResponse } from '../services/api/chatApi';
import { getQueryClient, useAppStore } from '../store';
import { Match } from '../types/match';

export interface PurgeThreadOptions {
  /** Match that was removed, when known. */
  matchId?: string | null;
  /** Conversation whose thread should disappear, when known. */
  conversationId?: string | null;
  /** The other participant, used to derive the conversation when unknown. */
  otherUserId?: string | null;
}

interface MatchesResponse {
  matches?: Match[];
}

/**
 * Match caches are dropped whole (rather than patched) so the next visit
 * refetches from the server, which no longer returns a removed match.
 */
const MATCH_LIST_KEYS = [['matches'], ['likedYou'], ['myLikes']];

function findConversationIdFromCache(client: QueryClient, otherUserId: string): string | null {
  const conversationPages = client
    .getQueryCache()
    .findAll({ queryKey: ['conversations'] })
    .map((query) => (query.state.data as ConversationsResponse | undefined)?.conversations ?? []);

  for (const page of conversationPages) {
    const hit = page.find(
      (conversation) =>
        conversation.participantIds.length === 2 &&
        conversation.participantIds.includes(otherUserId),
    );
    if (hit) return hit.id;
  }

  const matchPages = client
    .getQueryCache()
    .findAll({ queryKey: ['matches'] })
    .map((query) => (query.state.data as MatchesResponse | undefined)?.matches ?? []);

  for (const page of matchPages) {
    const hit = page.find((match) => match.otherUser?.id === otherUserId);
    if (hit?.conversationId) return hit.conversationId;
  }

  for (const match of useAppStore.getState().matches) {
    if (match.otherUser?.id === otherUserId && match.conversationId) return match.conversationId;
  }

  return null;
}

/**
 * Removes a thread from every place it is cached so an unmatch or block does
 * not leave a dead conversation behind (audit H4):
 *
 * - react-query message pages for the conversation
 * - the conversations list entry
 * - match/like lists and the in-memory store matches
 * - the local-first `local_messages` / `local_conversations` rows
 *
 * Accepts the conversation id directly, or derives it from the other user id
 * via the conversations cache, the matches cache, the store, and finally the
 * local database.
 */
export async function purgeThread(options: PurgeThreadOptions = {}): Promise<void> {
  const { matchId = null, conversationId = null, otherUserId = null } = options;
  const client = getQueryClient();

  let resolvedConversationId = conversationId;
  if (!resolvedConversationId && otherUserId && client) {
    resolvedConversationId = findConversationIdFromCache(client, otherUserId);
  }
  if (!resolvedConversationId && otherUserId) {
    try {
      resolvedConversationId =
        await LocalMessageRepository.findConversationIdByOtherUser(otherUserId);
    } catch (error) {
      logger.warn('Failed to resolve local conversation for purge', {
        otherUserId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (client) {
    if (resolvedConversationId) {
      // Matches every cached page: ['messages', conversationId, page].
      client.removeQueries({ queryKey: ['messages', resolvedConversationId] });
    }

    client.setQueriesData<ConversationsResponse>({ queryKey: ['conversations'] }, (current) => {
      if (!current) return current;
      const next = current.conversations.filter((conversation) => {
        if (resolvedConversationId) return conversation.id !== resolvedConversationId;
        if (otherUserId) return !conversation.participantIds.includes(otherUserId);
        return true;
      });
      if (next.length === current.conversations.length) return current;
      return { ...current, conversations: next };
    });

    if (matchId || otherUserId) {
      for (const queryKey of MATCH_LIST_KEYS) {
        client.removeQueries({ queryKey });
      }
    }
  }

  if (matchId || otherUserId) {
    useAppStore.getState().removeMatch(matchId, otherUserId);
  }

  if (resolvedConversationId) {
    useAppStore.getState().updateUnreadCount(resolvedConversationId, 0);
    try {
      await LocalMessageRepository.removeConversation(resolvedConversationId);
    } catch (error) {
      logger.warn('Failed to delete local conversation', {
        conversationId: resolvedConversationId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
