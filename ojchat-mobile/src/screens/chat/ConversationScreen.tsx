import React, { useRef, useCallback, useState, useLayoutEffect, useEffect, useMemo } from 'react';
import {
  View,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Text,
  TouchableOpacity,
  Alert,
} from 'react-native';
import axios from 'axios';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { FlashList } from '@shopify/flash-list';
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import type { RootStackScreenProps } from '../../navigation/types';
import {
  useMessages,
  useSendMessage,
  useDeleteMessage,
  useReactToMessage,
  useTypingIndicator,
  useMarkAsRead,
} from '../../hooks/useChat';
import { useEnsureConversation } from '../../hooks/useEnsureConversation';
import { LocalMessageRepository } from '../../database/repositories/localMessageRepository';
import { Outbox } from '../../sync/Outbox';
import { chatApi } from '../../services/api/chatApi';
import { ChatBubble } from '../../components/chat/ChatBubble';
import { ChatInput } from '../../components/chat/ChatInput';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { ErrorState } from '../../components/common/ErrorState';
import { ENDPOINTS } from '../../constants/endpoints';
import { useAppStore } from '../../store';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing } from '../../theme/spacing';
import { borderRadius } from '../../theme/borderRadius';
import { Message, CallEvent } from '../../types/chat';
import { apiClient } from '../../services/api/apiClient';
import { randomUUID } from '../../services/crypto/aesCrypto';
import { throttle } from '../../utils/throttle';
import { matchApi } from '../../services/api/matchApi';
import SocketManager from '../../socket/SocketManager';
import { logger } from '../../utils/logger';
import { formatMessageDateTime } from '../../utils/dateUtils';
import { MediaImage } from '../../components/common/MediaImage';

type FeedItem =
  | Message
  | (CallEvent & { type: 'call'; senderId: string; conversationId: string; content: string });

const CALL_STATUS_TEXT: Record<string, { icon: string; label: string }> = {
  ringing: { icon: '', label: 'Call' },
  ended: { icon: '', label: 'Call ended' },
  rejected: { icon: '', label: 'Call declined' },
  active: { icon: '', label: 'Call ended' },
};

function formatDuration(seconds: number | null): string {
  if (!seconds || seconds <= 0) return '';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function callsToMessages(calls: CallEvent[], userId: string): FeedItem[] {
  return calls.map((call) => {
    const isOutgoing = call.callerId === userId;
    const meta = CALL_STATUS_TEXT[call.status] || CALL_STATUS_TEXT.ended;
    const dur = formatDuration(call.duration);
    const typeLabel = call.callType === 'video' ? 'Video' : 'Voice';
    const content = `${meta.icon} ${typeLabel} ${isOutgoing ? 'to them' : 'from them'}${call.status === 'ended' ? ' · ' + dur : ''}`;
    return {
      ...call,
      type: 'call' as const,
      senderId: isOutgoing ? call.callerId : call.calleeId,
      conversationId: '',
      content,
    };
  });
}

function getCallTimestamp(call: CallEvent): string {
  return [call.startedAt, call.createdAt, call.connectedAt, call.endedAt].find(
    (timestamp) => !!timestamp && Number.isFinite(Date.parse(timestamp)),
  ) || '';
}

function getFeedItemTimestamp(item: FeedItem): number {
  if ('startedAt' in item) {
    const timestamp = getCallTimestamp(item);
    return timestamp ? Date.parse(timestamp) : 0;
  }

  const timestamp = [item.createdAt, item.updatedAt].find(
    (value) => !!value && Number.isFinite(Date.parse(value)),
  );
  return timestamp ? Date.parse(timestamp) : 0;
}

export const ConversationScreen: React.FC<RootStackScreenProps<'Conversation'>> = ({
  route,
  navigation,
}) => {
  const {
    conversationId: routeConversationId,
    otherUserId = '',
    otherName = 'Chat',
    otherAvatar,
  } = route.params || {};
  const [conversationId, setConversationId] = useState<string | undefined>(routeConversationId);
  const setActiveChatId = useAppStore((s) => s.setActiveChatId);
  const socketManager = SocketManager.getInstance();

  useFocusEffect(
    useCallback(() => {
      if (!conversationId) return;

      setActiveChatId(conversationId);
      socketManager.joinConversation(conversationId);
      return () => {
        socketManager.leaveConversation(conversationId);
        // Do not clear a newer conversation that has already claimed focus.
        if (useAppStore.getState().activeChatId === conversationId) {
          setActiveChatId(null);
        }
      };
    }, [conversationId, setActiveChatId, socketManager]),
  );

  const { top: topInset } = useSafeAreaInsets();
  const keyboardOffset = topInset;
  const { data, isLoading, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useMessages(conversationId);
  const sendMessage = useSendMessage();
  const deleteMessage = useDeleteMessage(conversationId);
  const reactToMessage = useReactToMessage(conversationId);
  const userId = useAppStore((s) => s.user?.id);
  const flatListRef = useRef<FlashList<FeedItem>>(null);
  const typingUsers = useTypingIndicator(conversationId);

  // Socket-based typing with 3s throttling: one `typing.start` per burst of
  // keystrokes, then `typing.stop` 3s after the last keystroke (audit H3).
  // Throttled so the socket is not flooded on every keystroke.
  const socketManagerRef = useRef(SocketManager.getInstance());
  const typingStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const throttledTypingStart = useRef(
    throttle((cid: string) => socketManagerRef.current.sendTypingStart(cid), 3000),
  ).current;

  const scheduleTypingStop = useCallback((cid: string) => {
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    typingStopTimer.current = setTimeout(() => {
      socketManagerRef.current.sendTypingStop(cid);
    }, 3000);
  }, []);
  const [replyTo, setReplyTo] = useState<{ id: string; content: string } | null>(null);
  const [callEvents, setCallEvents] = useState<FeedItem[]>([]);
  const {
    ensureConversation,
    isEnsuring: isCreatingConversation,
    error: conversationError,
  } = useEnsureConversation();
  const isFocused = useIsFocused();
  const { mutate: markAsReadMutate } = useMarkAsRead(conversationId ?? '');
  const lastMessageId = data?.pages[0]?.messages?.[0]?.id;
  const queryClient = useQueryClient();

  // Local rows that never reached the server (audit H6). The server list can
  // never contain them, so they are merged into the feed below.
  const [localUnsent, setLocalUnsent] = useState<Message[]>([]);

  const refreshLocalUnsent = useCallback(async () => {
    if (!conversationId) {
      setLocalUnsent([]);
      return;
    }
    try {
      setLocalUnsent(await LocalMessageRepository.getUnsent(conversationId));
    } catch (error) {
      logger.warn('Failed to load unsent local messages', {
        conversationId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, [conversationId]);

  // Keep localUnsent in sync with the server list: when fresh messages data
  // arrives, rows the server now owns stop rendering as local (audit C3).
  useEffect(() => {
    refreshLocalUnsent();
  }, [refreshLocalUnsent, data]);

  // react-query runs the mutation's onError (which persists the failed row)
  // before flipping `isError`, so this fires once the row exists (audit H6).
  useEffect(() => {
    if (!sendMessage.isError) return;
    refreshLocalUnsent();
  }, [sendMessage.isError, refreshLocalUnsent]);

  useEffect(() => {
    if (!isFocused || !conversationId) return;

    markAsReadMutate();
    if (lastMessageId) {
      socketManager.markRead(conversationId, lastMessageId);
    }
    // Persist a per-message read receipt so the server records that this
    // user read each unread message they received (audit H1). Only messages
    // sent by the other participant need an acknowledgment.
    (async () => {
      const currentUserId = useAppStore.getState().user?.id;
      if (!currentUserId) return;
      for (const message of data?.pages.flatMap((page) => page.messages) || []) {
        if (message.senderId === currentUserId) continue;
        if (message.status === 'read') continue;
        try {
          await chatApi.markMessageAsRead(conversationId, message.id);
          useAppStore.getState().updateMessage(message.id, { status: 'read' });
        } catch {
          // Best-effort: a failed read receipt must not block focus.
        }
      }
    })();
  }, [isFocused, conversationId, lastMessageId, markAsReadMutate, socketManager, data]);

  useEffect(() => {
    if (conversationId || !otherUserId) return;
    let cancelled = false;
    ensureConversation(otherUserId)
      .then((newId) => {
        if (!cancelled) setConversationId(newId);
      })
      .catch((err) => {
        if (!cancelled) {
          logger.warn('Failed to ensure conversation', { otherUserId, message: err?.message });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [otherUserId, conversationId, ensureConversation]);

  useEffect(() => {
    if (!otherUserId) return;
    apiClient
      .get(ENDPOINTS.CALLS.PAIR_HISTORY(otherUserId))
      .then((res) => {
        const calls: CallEvent[] = res.data?.data || res.data || [];
        if (Array.isArray(calls) && calls.length > 0) {
          setCallEvents(callsToMessages(calls, userId || ''));
        }
      })
      .catch((err) => {
        logger.warn('Failed to load call history', { otherUserId, message: err?.message });
      });
  }, [otherUserId, userId]);

  const showHeaderMenu = useCallback(() => {
    Alert.alert('Options', '', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'View Profile',
        onPress: () => navigation.navigate('UserProfile', { userId: otherUserId, isMatched: true }),
      },
      {
        text: 'Unmatch',
        style: 'destructive',
        onPress: () => {
          Alert.alert('Unmatch', `Please use the Matches tab to unmatch ${otherName}.`, [
            { text: 'OK' },
          ]);
        },
      },
    ]);
  }, [navigation, otherName, otherUserId]);

  const handleVoiceCall = useCallback(() => {
    if (!conversationId) {
      Alert.alert('Connecting…', 'Waiting for the conversation to open. Try again in a moment.');
      return;
    }
    navigation.navigate('ActiveVoiceCall', {
      callerId: otherUserId,
      callerName: otherName,
      callerAvatar: otherAvatar,
      conversationId,
      callType: 'voice',
    });
  }, [navigation, otherUserId, otherName, otherAvatar, conversationId]);

  const handleVideoCall = useCallback(() => {
    if (!conversationId) {
      Alert.alert('Connecting…', 'Waiting for the conversation to open. Try again in a moment.');
      return;
    }
    navigation.navigate('ActiveVideoCall', {
      callerId: otherUserId,
      callerName: otherName,
      callerAvatar: otherAvatar,
      conversationId,
      callType: 'video',
    });
  }, [navigation, otherUserId, otherName, otherAvatar, conversationId]);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <View style={styles.headerActions}>
          <TouchableOpacity
            style={[styles.headerButton, !conversationId && styles.headerButtonDisabled]}
            onPress={handleVoiceCall}
            disabled={!conversationId}
            accessibilityRole="button"
            accessibilityLabel="Start voice call"
            accessibilityState={{ disabled: !conversationId }}
          >
            <Ionicons name="call" size={20} color={colors.primary} />
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.headerButton, !conversationId && styles.headerButtonDisabled]}
            onPress={handleVideoCall}
            disabled={!conversationId}
            accessibilityRole="button"
            accessibilityLabel="Start video call"
            accessibilityState={{ disabled: !conversationId }}
          >
            <Ionicons name="videocam" size={20} color={colors.primary} />
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.headerButton}
            onPress={showHeaderMenu}
            accessibilityRole="button"
            accessibilityLabel="More options"
          >
            <Ionicons name="ellipsis-vertical" size={20} color={colors.textPrimary} />
          </TouchableOpacity>
        </View>
      ),
      headerTitle: () => (
        <TouchableOpacity
          onPress={() =>
            navigation.navigate('UserProfile', { userId: otherUserId, isMatched: true })
          }
          style={styles.headerTitleContainer}
          accessibilityRole="button"
          accessibilityLabel={`Open ${otherName}'s profile`}
        >
          {otherAvatar ? (
            <MediaImage
              uri={otherAvatar}
              style={styles.headerAvatar}
              placeholder={
                <View style={[styles.headerAvatar, { backgroundColor: colors.gray100 }]}>
                  <Ionicons name="person" size={20} color={colors.gray400} />
                </View>
              }
            />
          ) : null}
          <Text style={styles.headerTitleText} numberOfLines={1}>
            {otherName}
          </Text>
        </TouchableOpacity>
      ),
    });
  }, [
    navigation,
    otherName,
    otherUserId,
    otherAvatar,
    showHeaderMenu,
    handleVoiceCall,
    handleVideoCall,
    conversationId,
  ]);

  // Flatten all fetched pages into a single message list (audit M9).
  const messages = data?.pages.flatMap((page) => page.messages) || [];

  const feed = useMemo<FeedItem[]>(() => {
    // Merge local-only rows into the server list. A local row is dropped once
    // the server reports that id, so the same message never renders twice
    // (audit H6).
    const serverIds = new Set(messages.map((m) => m.id));
    const localOnly = localUnsent.filter((m) => !serverIds.has(m.id));

    const result = [...messages, ...localOnly, ...callEvents].sort(
      (a, b) => getFeedItemTimestamp(b) - getFeedItemTimestamp(a),
    );
    logger.debug('[ConversationScreen] feed:', result.length, 'items');
    return result;
  }, [messages, callEvents, localUnsent]);

  const handleSend = useCallback(
    (content: string) => {
      if (!conversationId) return;
      sendMessage.mutate({
        conversationId,
        content,
        localId: randomUUID(),
        otherUserId,
      });
    },
    [conversationId, sendMessage, otherUserId],
  );

  const handleSendVoice = useCallback(
    async (uri: string, duration?: number) => {
      if (!conversationId) return;
      let stage: 'upload' | 'send' = 'upload';
      try {
        const formData = new FormData();
        formData.append('photo', { uri, type: 'audio/mp4', name: 'voice.m4a' } as any);
        const uploadRes = await apiClient.post(ENDPOINTS.MEDIA.UPLOAD, formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });
        const audioUrl = uploadRes?.data?.url || uploadRes?.data?.data?.url;
        if (!audioUrl) throw new Error('Voice upload response did not include a public URL');
        stage = 'send';
        await sendMessage.mutateAsync({
          conversationId,
          content: audioUrl,
          type: 'voice',
          duration,
          localId: randomUUID(),
          otherUserId,
        });
      } catch (err) {
        // The mutation's onError already persisted the failed row; the extra
        // refresh covers the case where mutateAsync rejected before it ran.
        refreshLocalUnsent();
        const response = axios.isAxiosError<{
          message?: string | string[];
          error?: { message?: string | string[]; requestId?: string };
        }>(err)
          ? err.response
          : undefined;
        const serverMessage = response?.data?.error?.message ?? response?.data?.message;
        logger.error('Failed to send voice message', {
          stage,
          status: response?.status,
          requestId: response?.data?.error?.requestId,
          serverMessage: Array.isArray(serverMessage) ? serverMessage.join('; ') : serverMessage,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [conversationId, sendMessage, otherUserId, refreshLocalUnsent],
  );

  const handleSendImage = useCallback(
    async (uri: string) => {
      if (!conversationId) return;
      try {
        const formData = new FormData();
        formData.append('photo', { uri, type: 'image/jpeg', name: 'photo.jpg' } as any);
        const uploadRes = await apiClient.post(ENDPOINTS.MEDIA.UPLOAD, formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });
        const uploaded = uploadRes.data?.data || uploadRes.data;
        const imageUrl = uploaded?.url;
        if (imageUrl)
          sendMessage.mutate({
            conversationId,
            content: imageUrl,
            type: 'image',
            localId: randomUUID(),
            otherUserId,
          });
      } catch (err) {
        logger.error('Failed to send image', {
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [conversationId, sendMessage, otherUserId],
  );

  /**
   * Replays a message that never reached the server (audit H6). Preferred path
   * is the outbox row (it keeps backoff/ordering); a live REST failure has no
   * outbox row, so that one is replayed directly.
   */
  const handleRetry = useCallback(
    (messageId: string) => {
      if (!conversationId) return;
      (async () => {
        try {
          const requeued = await Outbox.retryFailed(messageId);
          if (requeued === 0) {
            // A live REST failure has no outbox row, so replay it directly.
            const local = localUnsent.find((m) => m.id === messageId);
            if (!local) return;
            await LocalMessageRepository.markSendPending(messageId);
            // Reuse the client id so the server dedupes if a previous replay
            // actually landed but the response was lost (audit C3).
            await chatApi.sendMessage(
              conversationId,
              local.content,
              local.type,
              local.duration,
              local.id,
            );
            await LocalMessageRepository.removeLocal(messageId);
          }
        } catch (error) {
          logger.error('Message retry failed', {
            messageId,
            message: error instanceof Error ? error.message : String(error),
          });
          await LocalMessageRepository.markSendFailed(messageId).catch(() => undefined);
        } finally {
          await refreshLocalUnsent();
          queryClient.invalidateQueries({ queryKey: ['messages', conversationId] });
        }
      })();
    },
    [conversationId, localUnsent, refreshLocalUnsent, queryClient],
  );

  const handleDelete = useCallback(
    (messageId: string) => {
      deleteMessage.mutate(messageId);
    },
    [deleteMessage],
  );

  const handleReact = useCallback(
    (messageId: string, emoji: string) => {
      reactToMessage.mutate({ messageId, emoji });
    },
    [reactToMessage],
  );

  const handleReply = useCallback((message: Message) => {
    setReplyTo({ id: message.id, content: message.content });
  }, []);

  const handleCancelReply = useCallback(() => {
    setReplyTo(null);
  }, []);

  const renderMessage = useCallback(
    ({ item }: { item: FeedItem }) => {
      if (item.type === 'call') {
        const callItem = item as CallEvent & { content: string };
        const callTime = formatMessageDateTime(getCallTimestamp(callItem));
        return (
          <View style={styles.callEvent}>
            <Text style={styles.callEventText}>{callItem.content}</Text>
            {callTime ? <Text style={styles.callEventTime}>{callTime}</Text> : null}
          </View>
        );
      }
      const msg = item as Message;
      return (
        <ChatBubble
          message={msg}
          isOwn={msg.senderId === userId}
          onDelete={handleDelete}
          onReact={handleReact}
          onReply={handleReply}
          onRetry={handleRetry}
        />
      );
    },
    [userId, handleDelete, handleReact, handleReply, handleRetry],
  );

  const renderBody = () => {
    if (isLoading || isCreatingConversation) return <LoadingSpinner />;
    if (isError) {
      return <ErrorState message="Couldn't load messages." onRetry={() => refetch()} />;
    }
    if (!conversationId) {
      return (
        <ErrorState
          message={conversationError || 'Opening conversation…'}
          onRetry={otherUserId ? () => ensureConversation(otherUserId) : undefined}
        />
      );
    }
    return (
      <FlashList
        ref={flatListRef}
        data={feed}
        keyExtractor={keyExtractor}
        estimatedItemSize={80}
        renderItem={renderMessage}
        contentContainerStyle={styles.list}

        inverted
        onEndReached={hasNextPage ? () => void fetchNextPage() : undefined}
        ListHeaderComponent={
          <>
            {typingUsers.length > 0 ? (
              <View style={styles.typingContainer}>
                <Text style={styles.typingText}>
                  {typingUsers.join(', ')} {typingUsers.length === 1 ? 'is' : 'are'} typing...
                </Text>
              </View>
            ) : null}
            {isFetchingNextPage && hasNextPage ? (
              <View style={styles.typingContainer}>
                <Text style={styles.typingText}>Loading older messages…</Text>
              </View>
            ) : null}
          </>
        }
      />
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={keyboardOffset}
      >
        {renderBody()}
        <ChatInput
          onSend={handleSend}
          onSendImage={handleSendImage}
          onSendVoice={handleSendVoice}
          onTyping={() => {
            if (!conversationId) return;
            throttledTypingStart(conversationId);
            scheduleTypingStop(conversationId);
          }}
          replyTo={replyTo}
          onCancelReply={handleCancelReply}
        />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const keyExtractor = (item: FeedItem, index: number) => item?.id || String(index);

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.white },
  list: { padding: spacing.md },
  typingContainer: { paddingVertical: spacing.xs, paddingHorizontal: spacing.md },
  typingText: { ...typography.caption, color: colors.textSecondary, fontStyle: 'italic' },
  headerActions: { flexDirection: 'row', gap: spacing.sm },
  headerButton: {
    width: 44,
    height: 44,
    borderRadius: borderRadius.full,
    backgroundColor: colors.gray100,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerButtonDisabled: { opacity: 0.4 },
  headerButtonIcon: typography.h4,
  headerTitleContainer: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  headerAvatar: { width: 28, height: 28, borderRadius: borderRadius.avatarSm },
  headerTitleText: { ...typography.body, fontWeight: '600', maxWidth: 180 },
  callEvent: { alignSelf: 'center', marginVertical: spacing.sm, alignItems: 'center' },
  callEventText: { ...typography.caption, color: colors.textSecondary, textAlign: 'center' },
  callEventTime: { ...typography.small, color: colors.gray400, marginTop: 2 },
});
