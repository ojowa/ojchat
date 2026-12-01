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
    // Handled by UI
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
