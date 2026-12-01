import { useEffect, useCallback, useRef } from 'react';
import SocketManager from '../socket/SocketManager';
import { useAppStore } from '../store';

export function useSocket() {
  const socketManager = useRef(SocketManager.getInstance());
  const isAuthenticated = useAppStore((s) => s.isAuthenticated);
  const token = useAppStore((s) => s.token);

  useEffect(() => {
    if (!isAuthenticated) {
      socketManager.current.disconnect();
      return;
    }
    if (!token) return;
    // Connect if there is no live socket; if one is already connected with a
    // stale token (e.g. after a refresh), re-authenticate it in place instead
    // of tearing it down and recreating (audit H2).
    if (!socketManager.current.isConnected) {
      socketManager.current.connect();
    } else {
      void socketManager.current.updateAuthToken(token);
    }
    return () => socketManager.current.disconnect();
  }, [isAuthenticated, token]);

  const emit = useCallback((event: string, data?: unknown) => {
    socketManager.current.emit(event, data);
  }, []);

  return {
    socket: socketManager.current,
    emit,
    isConnected: socketManager.current.isConnected,
    isCallsConnected: socketManager.current.isCallsConnected,
    getChatSocket: socketManager.current.getChatSocket,
  };
}
