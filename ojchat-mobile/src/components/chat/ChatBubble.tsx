import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Alert } from 'react-native';
import { MediaImage } from '../common/MediaImage';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing } from '../../theme/spacing';
import { borderRadius } from '../../theme/borderRadius';
import { Message } from '../../types/chat';
import { VoiceMessage } from './VoiceMessage';
import { formatMessageDateTime, formatMessageTime } from '../../utils/dateUtils';
import { isSupportedMediaUri } from '../../utils/mediaSource';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { logger } from '../../utils/logger';

interface ChatBubbleProps {
  message: Message;
  isOwn: boolean;
  onReply?: (message: Message) => void;
  onDelete?: (messageId: string) => void;
  onReact?: (messageId: string, emoji: string) => void;
  /** Present for own messages that permanently failed to send (audit H6). */
  onRetry?: (messageId: string) => void;
}

const getStatusIcon = (status: string) => {
  if (status === 'read') return 'checkmark-done';
  if (status === 'delivered') return 'checkmark';
  if (status === 'sent') return 'checkmark';
  if (status === 'pending') return 'time-outline';
  if (status === 'failed') return 'alert-circle';
  return 'checkmark';
};

const ChatBubbleComponent: React.FC<ChatBubbleProps> = ({
  message,
  isOwn,
  onReply,
  onDelete,
  onReact,
  onRetry,
}) => {
  const [showActions, setShowActions] = useState(false);

  const handleLongPress = () => {
    setShowActions(true);
    const actions: any[] = [
      { text: 'Reply', onPress: () => onReply?.(message) },
      { text: 'React 😊', onPress: () => onReact?.(message.id, '😊') },
      { text: 'Cancel', style: 'cancel' },
    ];
    if (isOwn) {
      actions.splice(2, 0, {
        text: 'Delete',
        style: 'destructive',
        onPress: () => onDelete?.(message.id),
      });
    }
    Alert.alert('Message', '', actions);
  };

  const renderContent = () => {
    const mediaUrl = message.mediaUrl || message.content;
    const mediaFallback = (
      <View style={styles.mediaPlaceholder}>
        <Ionicons
          name={message.type === 'video' ? 'videocam-outline' : 'image-outline'}
          size={32}
          color={colors.gray400}
        />
      </View>
    );
    if (message.type === 'image' && isSupportedMediaUri(mediaUrl)) {
      return (
        <MediaImage
          uri={mediaUrl}
          style={styles.image}
          resizeMode="cover"
          placeholder={mediaFallback}
          onError={() =>
            logger.debug('Image failed to load', {
              messageId: message.id,
              mediaUrl,
            })
          }
        />
      );
    }
    if (message.type === 'gif' && isSupportedMediaUri(mediaUrl)) {
      return (
        <MediaImage
          uri={mediaUrl}
          style={styles.image}
          resizeMode="cover"
          placeholder={mediaFallback}
          onError={() =>
            logger.debug('GIF failed to load', {
              messageId: message.id,
              mediaUrl,
            })
          }
        />
      );
    }
    if (message.type === 'voice' || message.type === 'audio') {
      return <VoiceMessage url={mediaUrl} duration={message.duration} isOwn={isOwn} />;
    }
    if (message.type === 'video' && isSupportedMediaUri(mediaUrl)) {
      return (
        <View style={styles.videoContainer}>
          <MediaImage
            uri={mediaUrl}
            style={styles.image}
            resizeMode="cover"
            placeholder={mediaFallback}
            onError={() => logger.debug('Video thumbnail failed to load', { messageId: message.id })}
          />
          <Ionicons name="play" size={32} color={colors.white} />
        </View>
      );
    }
    return (
      <Text style={[styles.text, isOwn ? styles.ownText : styles.otherText]}>
        {message.content}
      </Text>
    );
  };

  const replyContent = typeof message.replyTo === 'object' ? message.replyTo?.content : undefined;
  const messageTime =
    message.type === 'call'
      ? formatMessageDateTime(message.createdAt) || formatMessageDateTime(message.updatedAt)
      : formatMessageTime(message.createdAt) || formatMessageTime(message.updatedAt);

  return (
    <TouchableOpacity onLongPress={handleLongPress} activeOpacity={0.7}>
      <View style={[styles.container, isOwn ? styles.own : styles.other]}>
        {replyContent && (
          <View style={styles.replyContainer}>
            <Text style={styles.replyText} numberOfLines={2}>
              {replyContent}
            </Text>
          </View>
        )}
        {renderContent()}
        {message.reactions && message.reactions.length > 0 && (
          <View style={styles.reactions}>
            {message.reactions.map((r) => (
                <Text key={`${r.userId}-${r.emoji}-${r.createdAt}`} style={styles.reaction}>
                {r.emoji}
              </Text>
            ))}
          </View>
        )}
        <View style={styles.footer}>
          {messageTime ? <Text style={styles.time}>{messageTime}</Text> : null}
          {isOwn && message.status === 'failed' ? (
            <TouchableOpacity
              onPress={() => onRetry?.(message.id)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel="Message not sent. Tap to retry."
            >
              <Text style={styles.statusFailed}>Not sent · Tap to retry</Text>
            </TouchableOpacity>
          ) : (
            isOwn && (
              <Text
                style={[
                  styles.status,
                  message.status === 'delivered' && styles.statusDelivered,
                  message.status === 'read' && styles.statusRead,
                ]}
                accessibilityLabel={
                  message.status === 'read'
                    ? 'Read'
                    : message.status === 'delivered'
                      ? 'Delivered'
                      : message.status === 'sent'
                        ? 'Sent'
                        : undefined
                }
              >
                <Ionicons
                  name={getStatusIcon(message.status)}
                  size={14}
                  color={message.status === 'read' ? colors.white : colors.gray400}
                />
              </Text>
            )
          )}
        </View>
      </View>
    </TouchableOpacity>
  );
};

const chatBubbleComparator = (prev: ChatBubbleProps, next: ChatBubbleProps): boolean => {
  if (prev.message.id !== next.message.id) return false;
  if (prev.message.status !== next.message.status) return false;
  if (prev.message.createdAt !== next.message.createdAt) return false;
  if (prev.message.content !== next.message.content) return false;
  if (prev.message.mediaUrl !== next.message.mediaUrl) return false;
  if (prev.message.duration !== next.message.duration) return false;
  if (prev.message.updatedAt !== next.message.updatedAt) return false;
  if (prev.message.type !== next.message.type) return false;
  if (JSON.stringify(prev.message.reactions) !== JSON.stringify(next.message.reactions)) return false;
  if (JSON.stringify(prev.message.replyTo) !== JSON.stringify(next.message.replyTo)) return false;
  if (prev.isOwn !== next.isOwn) return false;
  return true;
};

export const ChatBubble = React.memo(ChatBubbleComponent, chatBubbleComparator);

const styles = StyleSheet.create({
  container: {
    maxWidth: '80%',
    marginVertical: 4,
    padding: spacing.sm,
    borderRadius: borderRadius.card,
  },
  own: { alignSelf: 'flex-end', backgroundColor: colors.primary, borderBottomRightRadius: 4 },
  other: { alignSelf: 'flex-start', backgroundColor: colors.gray100, borderBottomLeftRadius: 4 },
  text: { ...typography.body },
  ownText: { color: colors.white },
  otherText: { color: colors.textPrimary },
  image: { width: '100%', height: undefined, aspectRatio: 4 / 3, borderRadius: borderRadius.sm },
  mediaPlaceholder: {
    width: '100%',
    height: undefined,
    aspectRatio: 4 / 3,
    borderRadius: borderRadius.sm,
    backgroundColor: colors.gray100,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceContainer: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  voiceIcon: typography.h3,
  videoContainer: { position: 'relative' },
  playIcon: { position: 'absolute', alignSelf: 'center', top: '40%', ...typography.icon },
  reactions: { flexDirection: 'row', gap: 2, marginTop: spacing.xs },
  reaction: typography.body,
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: spacing.xs,
    marginTop: 4,
  },
  time: { ...typography.small, color: colors.white },
  replyContainer: {
    backgroundColor: colors.overlaySoft,
    borderLeftWidth: 3,
    borderLeftColor: colors.primary,
    padding: spacing.xs,
    marginBottom: spacing.xs,
    borderRadius: borderRadius.sm,
  },
  replyText: {
    ...typography.caption,
    color: colors.textSecondary,
    fontStyle: 'italic',
  },
  status: { ...typography.small, color: colors.white },
  statusDelivered: { color: colors.white, opacity: 0.85 },
  statusRead: { color: colors.white, fontWeight: '700', opacity: 1 },
  statusFailed: { ...typography.small, color: colors.error, fontWeight: '600' },
});
