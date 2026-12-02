jest.mock('../../store', () => ({
  useAppStore: {
    getState: () => ({
      token: null,
      refreshToken: null,
      setTokens: jest.fn(),
      logout: jest.fn(),
    }),
  },
}));
jest.mock('../../lib/network', () => ({ resolveApiUrl: jest.fn() }));

import { AxiosAdapter } from 'axios';
import { apiClient } from './apiClient';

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
});
