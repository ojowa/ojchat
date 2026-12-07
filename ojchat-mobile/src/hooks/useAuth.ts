import { useState } from 'react';

import { NotificationManager } from '../notifications/NotificationManager';
import { authApi } from '../services/api/authApi';
import { useAppStore } from '../store';
import { logger } from '../utils/logger';

export function useAuth() {
  const user = useAppStore((s) => s.user);
  const token = useAppStore((s) => s.token);
  const refreshToken = useAppStore((s) => s.refreshToken);
  const sessionId = useAppStore((s) => s.sessionId);
  const isAuthenticated = useAppStore((s) => s.isAuthenticated);
  const setUser = useAppStore((s) => s.setUser);
  const setTokens = useAppStore((s) => s.setTokens);
  const setAuthenticated = useAppStore((s) => s.setAuthenticated);
  const storeLogout = useAppStore((s) => s.logout);
  const logoutLoading = useAppStore((s) => s.isLoggingOut);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending2FA, setPending2FA] = useState<{ tempToken: string; method: string } | null>(null);

  const login = async (identifier: string, password: string) => {
    setLoading(true);
    setError(null);
    setPending2FA(null);
    try {
      if (useAppStore.getState().isLoggingOut) {
        throw new Error('Sign-out cleanup is still running. Please try again shortly.');
      }
      const response = await authApi.login(identifier, password);
      const data = response as any;
      const result = data?.success && data?.data ? data.data : data;

      if (result?.requires2fa) {
        setPending2FA({ tempToken: result.tempToken, method: result.method || 'authenticator' });
        return { requires2fa: true, method: result.method };
      }

      if (result?.user && result?.tokens) {
        setUser(result.user);
        setTokens(result.tokens.accessToken, result.tokens.refreshToken, result.sessionId ?? null);
        setAuthenticated(true);
        NotificationManager.getInstance().registerForAuthenticatedSession();
        return result;
      }
    } catch (err: any) {
      setError(
        err.response?.data?.error?.message ||
          err.response?.data?.message ||
          err.message ||
          'Login failed',
      );
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const verify2faLogin = async (code: string) => {
    if (!pending2FA) throw new Error('No pending 2FA verification');
    setLoading(true);
    setError(null);
    try {
      if (useAppStore.getState().isLoggingOut) {
        throw new Error('Sign-out cleanup is still running. Please try again shortly.');
      }
      const response = await authApi.verify2faLogin(pending2FA.tempToken, code);
      const data = response as any;
      const result = data?.success && data?.data ? data.data : data;
      if (result?.user && result?.tokens) {
        setPending2FA(null);
        setUser(result.user);
        setTokens(result.tokens.accessToken, result.tokens.refreshToken, result.sessionId ?? null);
        setAuthenticated(true);
        NotificationManager.getInstance().registerForAuthenticatedSession();
        return result;
      }
    } catch (err: any) {
      setError(
        err.response?.data?.error?.message ||
          err.response?.data?.message ||
          err.message ||
          'Verification failed',
      );
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const register = async (data: {
    email: string;
    password: string;
    fullName: string;
    dateOfBirth: string;
    gender: string;
  }) => {
    setLoading(true);
    setError(null);
    try {
      if (useAppStore.getState().isLoggingOut) {
        throw new Error('Sign-out cleanup is still running. Please try again shortly.');
      }
      const response = await authApi.register(data);
      const d = response as any;
      const result = d?.success && d?.data ? d.data : d;

      // Email verification required — do NOT authenticate yet. The user must
      // enter the OTP first; tokens are issued after verifyOtp() succeeds.
      if (result?.requiresEmailVerification) {
        return {
          requiresEmailVerification: true as const,
          email: result.user?.email ?? data.email,
        };
      }

      if (result?.user && result?.tokens) {
        setUser(result.user);
        setTokens(result.tokens.accessToken, result.tokens.refreshToken, result.sessionId ?? null);
        setAuthenticated(true);
        NotificationManager.getInstance().registerForAuthenticatedSession();
        return result;
      }
      return result;
    } catch (err: any) {
      setError(
        err.response?.data?.error?.message ||
          err.response?.data?.message ||
          err.message ||
          'Registration failed',
      );
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const logout = async () => {
    if (logoutLoading) return;
    setPending2FA(null);

    if (user && token) {
      authApi.logout(sessionId, refreshToken, token).catch((err) => {
        logger.warn('Server logout failed; local logout completed', {
          message: err instanceof Error ? err.message : String(err),
        });
      });
    }

    try {
      await storeLogout();
    } catch (err) {
      logger.error('Local logout cleanup failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return {
    user,
    token,
    isAuthenticated,
    loading,
    logoutLoading,
    error,
    login,
    verify2faLogin,
    pending2FA,
    register,
    logout,
  };
}
