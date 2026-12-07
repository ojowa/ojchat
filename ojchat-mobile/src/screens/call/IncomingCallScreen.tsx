import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import {
  Alert,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import FastImage, { FastImageBackground } from 'react-native-fast-image';
import { CALL_TIMEOUT_MS } from '../../constants/webrtc';
import SocketManager from '../../socket/SocketManager';
import { useIncomingCallRingtone } from '../../hooks/useIncomingCallRingtone';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing } from '../../theme/spacing';
import { useAppStore } from '../../store';
import { apiClient } from '../../services/api/apiClient';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { ENDPOINTS } from '../../constants/endpoints';
import { logger } from '../../utils/logger';
import { Avatar } from '../../components/common/Avatar';
import { MediaImage } from '../../components/common/MediaImage';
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
    callerName: initialCallerName = 'Unknown',
    callerAvatar: initialCallerAvatar,
    callType = 'audio',
    conversationId,
  } = route?.params || {};
  const [callerName, setCallerName] = useState(initialCallerName || 'Unknown');
  const [callerAvatar, setCallerAvatar] = useState(initialCallerAvatar);
  const [isRinging, setIsRinging] = useState(true);
  const token = useAppStore((state) => state.token);
  const { width: screenWidth } = useWindowDimensions();
  const avatarSize = Math.min(120, screenWidth * 0.3);
  const buttonSize = Math.max(44, Math.min(70, screenWidth * 0.18));
  const callHandler = SocketManager.getInstance().getCallHandler();
  const terminalRef = useRef(false);
  const acceptingRef = useRef(false);
  const [isAccepting, setIsAccepting] = useState(false);

  useIncomingCallRingtone(Boolean(callId) && isRinging);

  useEffect(() => {
    if (!callerId) return undefined;
    let active = true;
    setCallerName(initialCallerName || 'Unknown');
    setCallerAvatar(initialCallerAvatar);

    apiClient
      .get(ENDPOINTS.USERS.PUBLIC(callerId))
      .then((res) => {
        if (!active) return;
        const caller = res.data as any;
        setCallerName(caller?.fullName || 'Unknown');
        setCallerAvatar(caller?.photos?.[0]?.url);
      })
      .catch((err) => {
        logger.warn('Failed to fetch caller profile', {
          callerId,
          message: err instanceof Error ? err.message : String(err),
        });
      });

    return () => {
      active = false;
    };
  }, [callerId, initialCallerAvatar, initialCallerName]);

  useEffect(() => {
    terminalRef.current = false;
    const timeout = setTimeout(() => {
      if (acceptingRef.current || !callId) return;
      terminalRef.current = true;
      setIsRinging(false);
      callHandler.clearPendingCall(callId, 'timeout');
      SocketManager.getInstance().rejectCall(callId, 'timeout');
      navigation.goBack();
    }, CALL_TIMEOUT_MS);

    return () => clearTimeout(timeout);
  }, [callId, callHandler, navigation]);

  useEffect(() => {
    const unsubscribe = navigation.addListener('beforeRemove', () => {
      if (callId && !terminalRef.current) {
        terminalRef.current = true;
        setIsRinging(false);
        callHandler.clearPendingCall(callId, 'ended');
      }
    });

    return unsubscribe;
  }, [callHandler, callId, navigation]);

  useEffect(
    () => () => {
      if (callId && !terminalRef.current) {
        terminalRef.current = true;
        callHandler.clearPendingCall(callId, 'ended');
      }
    },
    [callHandler, callId],
  );

  useEffect(
    () =>
      callHandler.subscribeCallStateChange((changedCallId, status) => {
        if (changedCallId !== callId) return;
        setIsRinging(false);
        if (
          !terminalRef.current &&
          (status === 'ended' || status === 'rejected' || status === 'timeout')
        ) {
          terminalRef.current = true;
          navigation.goBack();
        }
      }),
    [callHandler, callId, navigation],
  );

  const handleDecline = () => {
    if (terminalRef.current || !callId) return;
    terminalRef.current = true;
    setIsRinging(false);
    callHandler.clearPendingCall(callId, 'rejected');
    if (callId) {
      SocketManager.getInstance().rejectCall(callId, 'declined');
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

  const handleAccept = async () => {
    if (!callId || terminalRef.current || acceptingRef.current) return;
    acceptingRef.current = true;
    setIsRinging(false);
    setIsAccepting(true);

    try {
      await callHandler.acceptIncomingCall(callId);
      terminalRef.current = true;
      const params: any = { ...route?.params, isInitiator: false };
      if (callType === 'video') {
        navigation.replace('ActiveVideoCall', params);
      } else {
        navigation.replace('ActiveVoiceCall', params);
      }
    } catch (error) {
      const shouldShowError = !terminalRef.current;
      terminalRef.current = true;
      logger.warn('Failed to accept incoming call', {
        callId,
        message: error instanceof Error ? error.message : String(error),
      });
      if (shouldShowError) {
        Alert.alert(
          'Unable to accept call',
          error instanceof Error ? error.message : 'Please try again later.',
          [{ text: 'OK', onPress: () => navigation.goBack() }],
        );
      }
    } finally {
      acceptingRef.current = false;
      setIsAccepting(false);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      {callerAvatar ? (
        <FastImageBackground
          source={{
            ...getMediaSource(callerAvatar, token),
            priority: FastImage.priority.normal,
            cache: FastImage.cacheControl.web,
          }}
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
                <MediaImage
                  uri={callerAvatar}
                  style={[
                    styles.avatarImage,
                    { width: avatarSize, height: avatarSize },
                  ]}
                  placeholder={
                    <View
                      style={[
                        { width: avatarSize, height: avatarSize, backgroundColor: colors.gray600 },
                      ]}
                    >
                      <Ionicons name="person" size={Math.round(avatarSize * 0.4)} color={colors.gray400} />
                    </View>
                  }
                />
              </View>
            </View>

            <Text style={styles.callerName}>{callerName}</Text>
            <Text style={styles.callType}>{callType === 'video' ? 'Video Call' : 'Voice Call'}</Text>

            <View style={styles.actions}>
              <TouchableOpacity
                style={styles.declineButton}
                onPress={handleDecline}
                disabled={isAccepting}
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
                disabled={isAccepting}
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
        </FastImageBackground>
      ) : (
        <SafeAreaView style={styles.container}>
          <View style={styles.content}>
            <Avatar uri={callerAvatar} size={avatarSize} name={callerName} />
            <Text style={styles.callerName}>{callerName}</Text>
            <Text style={styles.callType}>{callType === 'video' ? 'Video Call' : 'Voice Call'}</Text>

            <View style={styles.actions}>
              <TouchableOpacity
                style={styles.declineButton}
                onPress={handleDecline}
                disabled={isAccepting}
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
                disabled={isAccepting}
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
        </SafeAreaView>
      )}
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
