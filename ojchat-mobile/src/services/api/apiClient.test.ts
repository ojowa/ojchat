jest.mock('../../store', () => {
  const state = {
    token: null,
    refreshToken: null,
    setTokens: jest.fn(),
    logout: jest.fn().mockResolvedValue(undefined),
  };
  return { useAppStore: { getState: () => state } };
});
jest.mock('../../lib/network', () => ({ resolveApiUrl: jest.fn() }));
jest.mock('../../utils/logger', () => ({ logger: { warn: jest.fn() } }));

import { AxiosAdapter, AxiosError } from 'axios';
import { useAppStore } from '../../store';
import { logger } from '../../utils/logger';
import { apiClient } from './apiClient';

beforeEach(() => {
  jest.clearAllMocks();
  useAppStore.getState().token = null;
  useAppStore.getState().refreshToken = null;
});

describe('apiClient multipart requests', () => {
  it('does not JSON-encode FormData using the default content type', async () => {
    const formData = new FormData();
    formData.append('photo', 'image-bytes');
    let requestData: unknown;
    let contentType: unknown;
    const adapter: AxiosAdapter = async (config) => {
      requestData = config.data;
      contentType = config.headers.get('Content-Type');
      return {
        data: {},
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    };

    await apiClient.post('/media/upload', formData, {
      baseURL: 'https://api.example.test/v1',
      adapter,
    });

    expect(requestData).toBe(formData);
    expect(contentType).toBe(false);
  });

  it('preserves an explicitly captured authorization token', async () => {
    useAppStore.getState().token = 'current-account-token';
    let authorization: unknown;
    const adapter: AxiosAdapter = async (config) => {
      authorization = config.headers.Authorization;
      return {
        data: {},
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    };

    await apiClient.post('/auth/logout', {}, {
      baseURL: 'https://api.example.test/v1',
      headers: { Authorization: 'Bearer captured-account-token' },
      adapter,
    });

    expect(authorization).toBe('Bearer captured-account-token');
  });
});

describe('apiClient token refresh', () => {
  it('logs out once when concurrent requests fail to refresh without a refresh token', async () => {
    useAppStore.getState().token = 'access-token';
    const adapter: AxiosAdapter = async (config) => {
      throw new AxiosError('Unauthorized', 'ERR_BAD_REQUEST', config, undefined, {
        data: {},
        status: 401,
        statusText: 'Unauthorized',
        headers: {},
        config,
      });
    };

    await Promise.all([
      apiClient
        .get('/private/one', { baseURL: 'https://api.example.test', adapter })
        .catch(() => null),
      apiClient
        .get('/private/two', { baseURL: 'https://api.example.test', adapter })
        .catch(() => null),
    ]);

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().logout).toHaveBeenCalledTimes(1);
  });
});
