import { getQueryClient } from '../../store';
import { showToast } from '../../components/common/Toast';
import { logger } from '../../utils/logger';
import { MomentHandler } from './momentHandler';

jest.mock('../../store', () => ({
  getQueryClient: jest.fn(),
}));
jest.mock('../../components/common/Toast', () => ({
  showToast: jest.fn(),
}));

describe('MomentHandler', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('invalidates the moments feed when a match posts a moment', () => {
    const invalidateQueries = jest.fn().mockResolvedValue(undefined);
    (getQueryClient as jest.Mock).mockReturnValue({ invalidateQueries });

    new MomentHandler().onMomentCreated({ momentId: 'moment-1', userId: 'user-1' });

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['moments'] });
    expect(showToast).toHaveBeenCalledWith('A match shared a new moment', 'info');
  });

  it('ignores malformed events', () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const invalidateQueries = jest.fn().mockResolvedValue(undefined);
    (getQueryClient as jest.Mock).mockReturnValue({ invalidateQueries });

    new MomentHandler().onMomentCreated({ momentId: 'moment-1' });

    expect(invalidateQueries).not.toHaveBeenCalled();
  });
});
