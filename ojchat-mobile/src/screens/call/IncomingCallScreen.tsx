import React from 'react';
import axios from 'axios';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ImageBackground,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SOCKET_EVENTS } from '../../constants/socketEvents';
import SocketManager from '../../socket/SocketManager';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing } from '../../theme/spacing';
import { useAppStore } from '../../store';
import { apiClient } from '../../services/api/apiClient';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { ENDPOINTS } from '../../constants/endpoints';
import { logger } from '../../utils/logger';
import { Avatar } from '../../components/common/Avatar';
import { getMediaSource } from '../../utils/mediaSource';

interface IncomingCallScreenProps {
  navigation?: any;
  route?: {
    params?: {
      callId: string;
      callerId: string;
      callerName: string;
      callerAvatar?: string;
      callType: 'audio' | 'video';
      conversationId?: string;
    };
  };
}

export const IncomingCallScreen: React.FC<IncomingCallScreenProps> = ({ navigation, route }) => {
  const {
    callId,
    callerId,
    callerName = '',
    callerAvatar,
    callType = 'audio',
    conversationId,
  } = route?.params || {};
  const token = useAppStore((state) => state.token);
  const { width: screenWidth } = useWindowDimensions();
  const avatarSize = Math.min(120, screenWidth * 0.3);
  const buttonSize = Math.max(44, Math.min(70, screenWidth * 0.18));

  const handleDecline = () => {
    if (callId) {
      SocketManager.getInstance().emit(SOCKET_EVENTS.CALL_REJECTED, { callId, reason: 'declined' });
    }
    if (conversationId) {
      const label = callType === 'video' ? 'Missed video call' : 'Missed voice call';
      apiClient
        .post(ENDPOINTS.CHAT.SEND(conversationId), { content: label, type: 'call' })
        .catch((err) => {
          const response = axios.isAxiosError<{
            message?: string | string[];
            error?: { message?: string | string[]; requestId?: string };
          }>(err)
            ? err.response
            : undefined;
          const serverMessage = response?.data?.error?.message ?? response?.data?.message;
          logger.warn('Failed to log missed call', {
            status: response?.status,
            requestId: response?.data?.error?.requestId,
            serverMessage: Array.isArray(serverMessage) ? serverMessage.join('; ') : serverMessage,
            message: err instanceof Error ? err.message : String(err),
          });
        });
    }
    navigation.goBack();
  };

  const handleAccept = () => {
    SocketManager.getInstance().emit(SOCKET_EVENTS.CALL_ANSWERED, { callId });
    const params: any = { ...route?.params, isInitiator: false };
    if (callType === 'video') {
      navigation.replace('ActiveVideoCall', params);
    } else {
      navigation.replace('ActiveVoiceCall', params);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <ImageBackground
        source={callerAvatar ? getMediaSource(callerAvatar, token) : undefined}
        style={styles.background}
        blurRadius={30}
      >
        <View style={styles.overlay} />
        <View style={styles.content}>
          <View style={styles.avatarContainer}>
            <View
              style={[
                styles.avatar,
                { width: avatarSize, height: avatarSize, borderRadius: avatarSize / 2 },
              ]}
            >
              {callerAvatar ? (
                <ImageBackground
                  source={getMediaSource(callerAvatar, token)}
                  style={[styles.avatarImage, { width: avatarSize, height: avatarSize }]}
                  imageStyle={[styles.avatarImageInner, { borderRadius: avatarSize / 2 }]}
                />
              ) : (
                <Avatar uri={callerAvatar} size={avatarSize} name={callerName} />
              )}
            </View>
          </View>

          <Text style={styles.callerName}>{callerName}</Text>
          <Text style={styles.callType}>{callType === 'video' ? 'Video Call' : 'Voice Call'}</Text>

          <View style={styles.actions}>
            <TouchableOpacity
              style={styles.declineButton}
              onPress={handleDecline}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="Decline incoming call"
            >
              <View
                style={[
                  styles.actionIcon,
                  {
                    backgroundColor: colors.error,
                    width: buttonSize,
                    height: buttonSize,
                    borderRadius: buttonSize / 2,
                  },
                ]}
              >
                <Ionicons name="close" size={28} color={colors.white} />
              </View>
              <Text style={styles.actionLabel}>Decline</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.acceptButton}
              onPress={handleAccept}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="Accept incoming call"
            >
              <View
                style={[
                  styles.actionIcon,
                  {
                    backgroundColor: colors.success,
                    width: buttonSize,
                    height: buttonSize,
                    borderRadius: buttonSize / 2,
                  },
                ]}
              >
                <Ionicons name="call" size={28} color={colors.white} />
              </View>
              <Text style={styles.actionLabel}>Accept</Text>
            </TouchableOpacity>
          </View>
        </View>
      </ImageBackground>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  background: {
    flex: 1,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.darkSurface,
  },
  content: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
  },
  avatarContainer: {
    marginBottom: spacing.xl,
  },
  avatar: {
    backgroundColor: colors.gray600,
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  avatarImage: {},
  avatarImageInner: {},
  avatarInitial: {
    ...typography.h1,
    color: colors.white,
  },
  callerName: {
    ...typography.h1,
    color: colors.white,
    marginBottom: spacing.sm,
    textAlign: 'center',
  },
  callType: {
    ...typography.caption,
    color: colors.whiteOverlaySoft,
    marginBottom: spacing.xxl,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.xxl,
  },
  declineButton: {
    alignItems: 'center',
  },
  acceptButton: {
    alignItems: 'center',
  },
  actionIcon: {
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  actionIconText: {
    ...typography.h3,
    color: colors.white,
  },
  actionLabel: {
    ...typography.caption,
    color: colors.white,
  },
});

export default IncomingCallScreen;
