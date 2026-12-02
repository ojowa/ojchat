import { getQueryClient } from '../../store';
import { showToast } from '../../components/common/Toast';
import { logger } from '../../utils/logger';

export interface MomentCreatedPayload {
  momentId?: string;
  userId?: string;
}

export class MomentHandler {
  onMomentCreated = (payload: MomentCreatedPayload): void => {
    if (!payload?.momentId || !payload.userId) {
      logger.warn('Ignoring invalid moment.created socket event');
      return;
    }

    showToast('A match shared a new moment', 'info');

    const queryClient = getQueryClient();
    if (!queryClient) return;

    void queryClient.invalidateQueries({ queryKey: ['moments'] }).catch((error) => {
      logger.warn('Failed to refresh moments after socket event', {
        momentId: payload.momentId,
        message: error instanceof Error ? error.message : String(error),
      });
    });
  };
}
