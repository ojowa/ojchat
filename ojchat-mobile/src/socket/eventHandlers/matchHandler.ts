import { useAppStore } from '../../store';
import { Match } from '../../types/match';
import { logger } from '../../utils/logger';
import { purgeThread } from '../../utils/purgeThread';

export interface MatchRemovedPayload {
  matchId?: string;
  conversationId?: string | null;
  removedBy?: string;
}

export class MatchHandler {
  onNewMatch = (match: Match): void => {
    useAppStore.getState().addNewMatch(match);
  };

  onLikeReceived = (data: { fromUserId: string }): void => {
    // A like received from another user: surface it as a pending match so the
    // UI can show the match celebration from any screen (audit M8).
    useAppStore.getState().addNewMatch({
      id: `like-${data.fromUserId}-${Date.now()}`,
      user1Id: data.fromUserId,
      user2Id: useAppStore.getState().user?.id ?? '',
      conversationId: undefined,
      otherUser: {
        id: data.fromUserId,
        fullName: 'Someone',
        avatarUrl: undefined,
      },
      matchedAt: new Date().toISOString(),
    } as Match);
  };

  /** The other participant unmatched or blocked us — drop the thread. */
  onMatchRemoved = (data: MatchRemovedPayload): void => {
    purgeThread({
      matchId: data?.matchId ?? null,
      conversationId: data?.conversationId ?? null,
    }).catch((error) => {
      logger.warn('Failed to purge thread after match.removed', {
        matchId: data?.matchId,
        message: error instanceof Error ? error.message : String(error),
      });
    });
  };
}
