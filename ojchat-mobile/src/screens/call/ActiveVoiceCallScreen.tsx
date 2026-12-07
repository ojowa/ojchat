import React, { useEffect, useCallback, useState } from 'react';
import { View, Text, StyleSheet, Alert, TouchableOpacity } from 'react-native';
import axios from 'axios';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useWebRTC } from '../../hooks/useWebRTC';
import { CallControls } from '../../components/call/CallControls';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing } from '../../theme/spacing';
import { borderRadius } from '../../theme/borderRadius';
import { apiClient } from '../../services/api/apiClient';
import { ENDPOINTS } from '../../constants/endpoints';
import { logger } from '../../utils/logger';
import { Avatar } from '../../components/common/Avatar';

interface ActiveVoiceCallScreenProps {
  navigation?: any;
  route?: {
    params?: {
      callId?: string;
      callerId: string;
      callerName: string;
      callerAvatar?: string;
      callType: 'audio' | 'video';
      conversationId?: string;
      isInitiator?: boolean;
    };
  };
}

export const ActiveVoiceCallScreen: React.FC<ActiveVoiceCallScreenProps> = ({
  navigation,
  route,
}) => {
  const {
    callId,
    callerId = '',
    callerName = '',
    conversationId,
    isInitiator = true,
  } = route?.params || {};
  const [callError, setCallError] = useState<string | null>(null);
  const {
    callState,
    formattedDuration,
    isMuted,
    isSpeakerEnabled,
    connectionState,
    startCall,
    endCall,
    toggleMute,
    toggleSpeaker,
  } = useWebRTC();

  useEffect(() => {
    if (isInitiator && callerId) {
      startCall(callerId, 'audio', conversationId).catch((err: any) => {
        setCallError(err.message || 'Failed to start call');
        Alert.alert(
          'Call Failed',
          err.message || 'Could not initialize call. Please check your connection.',
          [{ text: 'OK', onPress: () => navigation.goBack() }],
        );
      });
    }
  }, [callerId, conversationId, isInitiator, startCall]);

  useEffect(() => {
    if (callState?.state === 'ended') {
      navigation.goBack();
    }
  }, [callState?.state, navigation]);

  const handleEndCall = useCallback(() => {
    endCall();
    if (conversationId) {
      const duration = formattedDuration || '0:00';
      const content = `Voice call - ${duration}`;
      apiClient
        .post(ENDPOINTS.CHAT.SEND(conversationId), { content, type: 'call' })
        .catch((err) => {
          const response = axios.isAxiosError<{
            message?: string | string[];
            error?: { message?: string | string[]; requestId?: string };
          }>(err)
            ? err.response
            : undefined;
          const serverMessage = response?.data?.error?.message ?? response?.data?.message;
          logger.warn('Failed to log voice call', {
            status: response?.status,
            requestId: response?.data?.error?.requestId,
            serverMessage: Array.isArray(serverMessage) ? serverMessage.join('; ') : serverMessage,
            message: err instanceof Error ? err.message : String(err),
          });
        });
    }
    navigation.goBack();
  }, [endCall, navigation, conversationId, formattedDuration]);

  const handleSwitchToVideo = useCallback(() => {
    navigation.replace('ActiveVideoCall', {
      ...route?.params,
      callerId,
      callerName,
      conversationId,
    });
  }, [navigation, route?.params, callerId, callerName, conversationId]);

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.content}>
        <View style={styles.timerContainer}>
          <Text style={styles.timer}>{formattedDuration}</Text>
        </View>

        <View style={styles.avatarSection}>
          <Avatar uri={route?.params?.callerAvatar} size={120} name={callerName} />
          <Text style={styles.callerName}>{callerName}</Text>
          <Text style={styles.callStatus}>
            {connectionState === 'connected' ? 'On Call' : 'Connecting...'}
          </Text>
        </View>

        <CallControls
          variant="voice"
          buttons={[
            {
              icon: isMuted ? 'muted' : 'active',
              label: isMuted ? 'Unmute' : 'Mute',
              isActive: isMuted,
              onPress: toggleMute,
            },
            {
              icon: isSpeakerEnabled ? 'enabled' : 'disabled',
              label: 'Speaker',
              isActive: isSpeakerEnabled,
              onPress: toggleSpeaker,
            },
          ]}
          endCallButton={{ onPress: handleEndCall }}
        />

        <View style={styles.switchContainer}>
          <TouchableOpacity
            onPress={handleSwitchToVideo}
            style={styles.switchButton}
            accessibilityRole="button"
            accessibilityLabel="Switch to video call"
          >
            <Text style={styles.switchText}>
            Switch to Video
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.darkSurface },
  content: {
    flex: 1,
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.xl,
  },
  timerContainer: { alignItems: 'center', paddingTop: spacing.lg },
  timer: { ...typography.body, color: colors.whiteOverlaySoft, fontVariant: ['tabular-nums'] },
  avatarSection: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  avatar: {
    width: 120,
    height: 120,
    borderRadius: borderRadius.full,
    backgroundColor: colors.gray600,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  avatarInitial: { ...typography.h1, color: colors.white },
  callerName: {
    ...typography.h2,
    color: colors.white,
    marginBottom: spacing.xs,
    textAlign: 'center',
  },
  callStatus: { ...typography.caption, color: colors.success },
  switchContainer: { alignItems: 'center', paddingBottom: spacing.xxl },
  switchButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md },
  switchText: { ...typography.small, color: colors.secondary },
});

export default ActiveVoiceCallScreen;
