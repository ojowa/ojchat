import axios from 'axios';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { matchApi } from '../services/api/matchApi';
import { isNetworkError } from '../services/api/apiClient';
import { Outbox } from '../sync/Outbox';
import { NetworkManager } from '../sync/NetworkManager';
import { useAppStore } from '../store';
import { logger } from '../utils/logger';

/**
 * Sends a swipe directly, or queues it durably when the device is offline or
 * the request never got an HTTP response (audit C3). A queued swipe returns
 * `{ queued: true }` so callers can skip server-state invalidation and let
 * the SyncEngine drain the outbox on reconnect. Replaying is safe: the
 * backend's like/pass inserts are idempotent (existing-row check +
 * `ON CONFLICT DO NOTHING`), so a retry can never burn quota twice.
 */
interface SwipeResponse {
  queued?: boolean;
  matched?: boolean;
  matchId?: string;
  likerId?: string;
  likedId?: string;
  conversationId?: string;
  otherUser?: {
    id: string;
    fullName?: string;
    avatarUrl?: string;
  };
}

function sendOrQueue(
  entityType: 'like' | 'pass' | 'super_like',
  targetUserId: string,
  send: () => Promise<SwipeResponse>,
): Promise<SwipeResponse> {
  const queue = () =>
    Outbox.enqueue({
      operation: 'CREATE',
      entityType,
      entityId: targetUserId,
      payload: { targetUserId, createdAt: new Date().toISOString() },
    });

  if (!NetworkManager.isConnected()) {
    return queue().then(() => ({ queued: true as const }));
  }

  return send().catch(async (error) => {
    if (!isNetworkError(error)) throw error;
    await queue();
    return { queued: true as const };
  });
}

export function useMatchFeed(page = 1) {
  return useQuery({
    queryKey: ['matchFeed', page],
    queryFn: async () => {
      try {
        return await matchApi.getFeed(page);
      } catch (error) {
        const response = axios.isAxiosError<{
          error?: { message?: string; requestId?: string };
        }>(error)
          ? error.response
          : undefined;
        logger.error('Match feed request failed', {
          status: response?.status,
          requestId: response?.data?.error?.requestId,
          serverMessage: __DEV__ ? response?.data?.error?.message : undefined,
          message: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    },
    staleTime: 60000,
  });
}

export function useLike() {
  const queryClient = useQueryClient();
  const addNewMatch = useAppStore((s) => s.addNewMatch);
  return useMutation({
    mutationFn: (targetUserId: string) =>
      sendOrQueue('like', targetUserId, () => matchApi.like(targetUserId)),
    onSuccess: (data: SwipeResponse) => {
      // Queued: no server state changed yet, and invalidating while offline
      // would refetch the feed into an error state (audit C3).
      if (data?.queued) return;
      queryClient.invalidateQueries({ queryKey: ['matchFeed'] });
      if (data?.matched && data?.matchId) {
        addNewMatch({
          id: data.matchId,
          user1Id: data.likerId || '',
          user2Id: data.likedId || '',
          conversationId: data.conversationId,
          otherUser: {
            id: data.likerId || data.likedId || '',
            fullName: data.otherUser?.fullName || 'Someone',
            avatarUrl: data.otherUser?.avatarUrl,
          },
          matchedAt: new Date().toISOString(),
        });
      }
    },
  });
}

export function usePass() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (targetUserId: string) =>
      sendOrQueue('pass', targetUserId, () => matchApi.pass(targetUserId)),
    onSuccess: (data: SwipeResponse) => {
      if (data?.queued) return;
      queryClient.invalidateQueries({ queryKey: ['matchFeed'] });
    },
  });
}

export function useSuperLike() {
  const queryClient = useQueryClient();
  const addNewMatch = useAppStore((s) => s.addNewMatch);
  return useMutation({
    mutationFn: (targetUserId: string) =>
      sendOrQueue('super_like', targetUserId, () => matchApi.superLike(targetUserId)),
    onSuccess: (data: SwipeResponse) => {
      if (data?.queued) return;
      queryClient.invalidateQueries({ queryKey: ['matchFeed'] });
      if (data?.matched && data?.matchId) {
        addNewMatch({
          id: data.matchId,
          user1Id: data.likerId || '',
          user2Id: data.likedId || '',
          conversationId: data.conversationId,
          otherUser: {
            id: data.likerId || data.likedId || '',
            fullName: data.otherUser?.fullName || 'Someone',
            avatarUrl: data.otherUser?.avatarUrl,
          },
          matchedAt: new Date().toISOString(),
        });
      }
    },
  });
}

export function useUndo() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => matchApi.undo(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['matchFeed'] }),
  });
}

export function useMatches(page = 1) {
  return useQuery({
    queryKey: ['matches', page],
    queryFn: () => matchApi.getMatches(page),
    refetchOnMount: true,
  });
}

export function useCompatibility(userId: string) {
  return useQuery({
    queryKey: ['compatibility', userId],
    queryFn: () => matchApi.getCompatibility(userId),
    enabled: !!userId,
  });
}

export function usePreferenceModel() {
  return useQuery({
    queryKey: ['preferenceModel'],
    queryFn: () => matchApi.getPreferenceModel(),
    staleTime: 300000,
  });
}

export function useEloScore() {
  return useQuery({
    queryKey: ['eloScore'],
    queryFn: () => matchApi.getEloScore(),
    staleTime: 60000,
  });
}

export function useMyLikes(page = 1) {
  return useQuery({
    queryKey: ['myLikes', page],
    queryFn: () => matchApi.getMyLikes(page),
    staleTime: 30000,
  });
}

export function usePlanInfo() {
  return useQuery({
    queryKey: ['planInfo'],
    queryFn: () => matchApi.getPlanInfo(),
    staleTime: 0,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
  });
}
