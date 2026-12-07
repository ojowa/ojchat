import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';
import { useAppStore } from '../../store';
import { API_CONFIG } from '../../constants/api';
import { resolveApiUrl } from '../../lib/network';
import { ENDPOINTS } from '../../constants/endpoints';
import { logger } from '../../utils/logger';
import { parseAuthTokenResponse } from './authTokenResponse';

let resolvedBaseURL: string | null = null;

async function getBaseURL(): Promise<string> {
  if (!resolvedBaseURL) {
    resolvedBaseURL = await resolveApiUrl();
  }
  return resolvedBaseURL;
}

export const apiClient = axios.create({
  timeout: API_CONFIG.timeout,
  headers: { 'Content-Type': 'application/json' },
  // SSL pinning readiness (audit M16): axios uses the platform default TLS
  // trust store. To add pinning, integrate @gkaimakas/react-native-ssl-pinning
  // or a native trust kit with cert rotation here before the first request.
  // Axios does not support custom TLS out of the box; a native module or
  // https proxy is required. Until then, all traffic is over HTTPS (wss://
  // for sockets) which prevents passive interception.
});

apiClient.interceptors.request.use(
  async (config: InternalAxiosRequestConfig) => {
    if (!config.baseURL) {
      config.baseURL = await getBaseURL();
    }
    if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
      config.headers.setContentType(false);
    }
    const { token } = useAppStore.getState();
    if (token && !config.headers.Authorization) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error),
);

let inflightRefresh: Promise<string> | null = null;

async function performRefresh(): Promise<string> {
  if (inflightRefresh) return inflightRefresh;

  inflightRefresh = (async () => {
    try {
      const { refreshToken } = useAppStore.getState();
      if (!refreshToken) throw new Error('No refresh token');

      const baseURL = await getBaseURL();
      const response = await axios.post(`${baseURL}${ENDPOINTS.AUTH.REFRESH}`, {
        refreshToken,
      });
      const tokens = parseAuthTokenResponse(response.data);
      if (!tokens) throw new Error('Refresh response missing accessToken');

      useAppStore.getState().setTokens(tokens.accessToken, tokens.refreshToken ?? refreshToken);
      return tokens.accessToken;
    } catch (refreshError) {
      logger.warn('Token refresh failed, logging out', {
        message: refreshError instanceof Error ? refreshError.message : String(refreshError),
      });
      try {
        await useAppStore.getState().logout();
      } catch (logoutError) {
        logger.warn('Logout cleanup failed after token refresh', {
          message: logoutError instanceof Error ? logoutError.message : String(logoutError),
        });
      }
      throw refreshError;
    } finally {
      inflightRefresh = null;
    }
  })();

  return inflightRefresh;
}

apiClient.interceptors.response.use(
  (response) => {
    const body = response.data;
    if (body && typeof body === 'object' && 'success' in body && 'data' in body) {
      response.data = body.data;
    }
    return response;
  },
  async (error: AxiosError) => {
    const originalRequest = error.config as
      (InternalAxiosRequestConfig & { _retry?: boolean }) | undefined;
    const status = error.response?.status;

    if (status === 401 && originalRequest && !originalRequest._retry) {
      originalRequest._retry = true;
      const { token, refreshToken } = useAppStore.getState();
      if (!token && !refreshToken) return Promise.reject(error);

      try {
        const accessToken = await performRefresh();
        originalRequest.headers = originalRequest.headers ?? ({} as any);
        (originalRequest.headers as any).Authorization = `Bearer ${accessToken}`;
        return apiClient.request(originalRequest);
      } catch (refreshError) {
        return Promise.reject(refreshError);
      }
    }
    return Promise.reject(error);
  },
);

/**
 * True when the request never produced an HTTP response: the device is
 * offline, the connection dropped mid-flight, or the call timed out. Callers
 * may queue such work into the outbox for replay (audit C3) — an HTTP error
 * (4xx/5xx) is an *answer* from the server and must not be queued.
 */
export function isNetworkError(error: unknown): boolean {
  const axiosError = error as AxiosError | undefined;
  return Boolean(axiosError?.isAxiosError) && !axiosError?.response;
}
