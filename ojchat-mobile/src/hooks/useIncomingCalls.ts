import { useEffect, useRef } from 'react';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import SocketManager from '../socket/SocketManager';
import { CallData } from '../types/webrtc';
import { useAppStore } from '../store';
import { logger } from '../utils/logger';

export function useIncomingCalls() {
  const navigation = useNavigation<NativeStackNavigationProp<any>>();
  const processingRef = useRef(new Set<string>());

  useEffect(() => {
    const socketManager = SocketManager.getInstance();

    socketManager.getCallHandler().setOnIncomingCall((data: CallData) => {
      if (processingRef.current.has(data.callId)) return;
      processingRef.current.add(data.callId);

      try {
        const user = useAppStore.getState().user;
        if (user?.id === data.callerId) {
          socketManager.getCallHandler().clearPendingCall(data.callId, 'ignored');
          return;
        }

        navigation.navigate('IncomingCall', {
          callId: data.callId,
          callerId: data.callerId,
          conversationId: data.conversationId,
          callerName: 'Unknown',
          callType: data.callType,
        });
      } catch (err) {
        processingRef.current.delete(data.callId);
        socketManager.getCallHandler().clearPendingCall(data.callId, 'failed');
        socketManager.rejectCall(data.callId, 'navigation_failed');
        logger.warn('Incoming call handler failed', {
          callId: data.callId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    });

    socketManager.getCallHandler().setOnCallStateChange((callId, status) => {
      processingRef.current.delete(callId);
    });

    return () => {
      socketManager.getCallHandler().setOnIncomingCall(() => {});
      socketManager.getCallHandler().setOnCallStateChange(() => {});
    };
  }, [navigation]);
}
