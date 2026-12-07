import React, { useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { FlashList } from '@shopify/flash-list';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../services/api/apiClient';
import { ErrorState } from '../../components/common/ErrorState';
import { ENDPOINTS } from '../../constants/endpoints';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing } from '../../theme/spacing';
import { borderRadius } from '../../theme/borderRadius';

import { logger } from '../../utils/logger';
import Ionicons from 'react-native-vector-icons/Ionicons';
type NotificationType = 'match' | 'message' | 'like' | 'call' | 'system';

/**
 * A row exactly as the backend returns it: `type` uses the long names
 * ('new_message', ...), the payload lives in the jsonb `data` column, and
 * read state / time are `readAt` / `createdAt` — there is no `subtitle`,
 * `timestamp` or `read` field (audit C5).
 */
interface Notification {
  id: string;
  type: string;
  title: string;
  body?: string;
  data?: unknown;
  readAt?: string | null;
  createdAt: string;
}

/** Maps the backend's long type names (and the local short spellings) onto
 * the display categories. Unknown types fall back to 'system' instead of
 * breaking the color/icon lookups. */
const normalizeType = (type: string): NotificationType => {
  switch (type) {
    case 'match':
    case 'new_match':
      return 'match';
    case 'message':
    case 'new_message':
      return 'message';
    case 'like':
    case 'new_like':
    case 'super_like':
      return 'like';
    case 'call':
    case 'incoming_call':
      return 'call';
    default:
      return 'system';
  }
};

const formatTimestamp = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return 'now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  if (diff < 604_800_000) return `${Math.floor(diff / 86_400_000)}d`;
  return date.toLocaleDateString();
};

const TYPE_COLORS: Record<NotificationType, string> = {
  match: colors.primary,
  message: colors.secondary,
  like: colors.primary,
  call: colors.secondary,
  system: colors.gray400,
};

const getIcon = (type: NotificationType): string => {
  switch (type) {
    case 'match':
      return 'heart';
    case 'message':
      return 'chatbubble';
    case 'like':
      return 'thumbs-up';
    case 'call':
      return 'call';
    case 'system':
      return 'settings';
  }
};

const NotificationSeparator = () => <View style={styles.separator} />;

const NotificationsScreen: React.FC = ({ navigation }: any) => {
  const {
    // The backend returns { notifications, unreadCount, meta } — the screen
    // used to treat the payload itself as the array, which crashed in
    // .filter() the moment data arrived (audit C5).
    data: notifications = [],
    isLoading,
    isError,
    refetch,
  } = useQuery<Notification[]>({
    select: (payload: any) => (Array.isArray(payload) ? payload : payload?.notifications) ?? [],
    queryKey: ['notifications'],
    queryFn: () => apiClient.get(ENDPOINTS.NOTIFICATIONS.LIST).then((r) => r.data),
  });
  logger.debug('[NotificationsScreen] notifications:', notifications.length, 'items');

  const queryClient = useQueryClient();
  const markAllMutation = useMutation({
    mutationFn: () => apiClient.put(ENDPOINTS.NOTIFICATIONS.MARK_READ, { markAs: 'all' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });

  const markAllAsRead = useCallback(() => {
    markAllMutation.mutate();
  }, [markAllMutation]);

  const handleNotificationPress = (notification: any) => {
    // Rows come straight from the backend: `type` uses the long names
    // ('new_message', ...) and the payload lives in the jsonb `data` column
    // — neither the short type names nor top-level conversationId ever
    // matched, so presses silently did nothing (audit C5).
    const type = String(notification.type ?? '');
    let data: any = notification.data;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch {
        data = {};
      }
    }
    data = data || {};

    if (type === 'match' || type === 'new_match') {
      navigation.navigate('Main', { screen: 'Matches' });
    } else if (type === 'message' || type === 'new_message') {
      if (data.conversationId) {
        navigation.navigate('Conversation', {
          conversationId: data.conversationId,
          otherUserId: data.senderId || '',
          otherName: notification.title || '',
        });
      }
    } else if (type === 'like' || type === 'new_like' || type === 'super_like') {
      navigation.navigate('LikesYou');
    } else if (type === 'call' || type === 'incoming_call') {
      if (data.callId && data.callerId) {
        navigation.navigate('IncomingCall', {
          callId: data.callId,
          callerId: data.callerId,
          callType: data.callType === 'video' ? 'video' : 'voice',
          conversationId: data.conversationId,
        });
      }
    }
  };

  const renderNotification = ({ item }: { item: Notification }) => {
    const type = normalizeType(item.type);
    const read = item.readAt != null;
    return (
      <TouchableOpacity
        style={[styles.notificationItem, !read && styles.unreadItem]}
        activeOpacity={0.7}
        onPress={() => handleNotificationPress(item)}
        accessibilityRole="button"
        accessibilityLabel={`${read ? 'Read' : 'Unread'} notification: ${item.title}`}
        accessibilityState={{ selected: !read }}
      >
        <View style={[styles.iconCircle, { backgroundColor: TYPE_COLORS[type] + '20' }]}>
          <Ionicons name={getIcon(type) as any} size={20} color={TYPE_COLORS[type]} />
        </View>
        <View style={styles.content}>
          <Text style={[styles.title, !read && styles.unreadTitle]} numberOfLines={1}>
            {item.title}
          </Text>
          {!!item.body && (
            <Text style={styles.subtitle} numberOfLines={2}>
              {item.body}
            </Text>
          )}
        </View>
        <Text style={styles.timestamp}>{formatTimestamp(item.createdAt)}</Text>
      </TouchableOpacity>
    );
  };

  const renderEmpty = () => (
    <View style={styles.emptyContainer}>
      <Ionicons name="notifications-outline" size={48} color={colors.primary} />
      <Text style={styles.emptyTitle}>No notifications yet</Text>
      <Text style={styles.emptySubtitle}>When you get notifications, they'll show up here</Text>
    </View>
  );

  const renderHeader = () => (
    <TouchableOpacity
      style={styles.markAllButton}
      onPress={markAllAsRead}
      accessibilityRole="button"
      accessibilityLabel="Mark all notifications as read"
    >
      <Text style={styles.markAllText}>Mark all as read</Text>
    </TouchableOpacity>
  );

  const unreadCount = notifications.filter((n) => n && n.readAt == null).length;

  return (
    <SafeAreaView style={styles.safeArea}>
      {isError ? (
        <ErrorState message="Couldn't load notifications." onRetry={() => refetch()} />
      ) : (
        <FlashList
          data={notifications}
          keyExtractor={(item, index) => item?.id || String(index)}
          estimatedItemSize={80}
          extraData={[notifications]}
          renderItem={renderNotification}
          ListHeaderComponent={renderHeader}
          ListEmptyComponent={renderEmpty}
          contentContainerStyle={styles.listContent}

          ItemSeparatorComponent={NotificationSeparator}
          refreshControl={
            <RefreshControl
              refreshing={isLoading}
              onRefresh={refetch}
              tintColor={colors.primary}
              colors={[colors.primary]}
            />
          }
          showsVerticalScrollIndicator={false}
        />
      )}
    </SafeAreaView>
  );
};

export default NotificationsScreen;

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  headerTitle: {
    ...typography.h1,
    color: colors.textPrimary,
  },
  badge: {
    backgroundColor: colors.primary,
    borderRadius: borderRadius.full,
    minWidth: 24,
    height: 24,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.sm,
    marginLeft: spacing.sm,
  },
  badgeText: {
    ...typography.small,
    color: colors.white,
    fontWeight: '700',
  },
  markAllButton: {
    alignSelf: 'flex-end',
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  markAllText: {
    ...typography.caption,
    color: colors.primary,
    fontWeight: '600',
  },
  listContent: {
    paddingBottom: spacing.xxl,
  },
  notificationItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  unreadItem: {
    backgroundColor: colors.primary + '08',
  },
  iconCircle: {
    width: 44,
    height: 44,
    borderRadius: borderRadius.full,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: spacing.md,
  },
  iconText: {
    ...typography.h3,
  },
  content: {
    flex: 1,
    marginRight: spacing.sm,
  },
  title: {
    ...typography.body,
    fontWeight: '600',
    color: colors.textPrimary,
    marginBottom: 2,
  },
  unreadTitle: {
    fontWeight: '700',
  },
  subtitle: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  timestamp: {
    ...typography.small,
    color: colors.gray400,
    marginLeft: spacing.sm,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.border,
    marginLeft: 44 + spacing.md + spacing.lg,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.xxl,
  },
  emptyEmoji: {
    ...typography.displayLarge,
    marginBottom: spacing.md,
  },
  emptyTitle: {
    ...typography.h3,
    color: colors.textPrimary,
    marginBottom: spacing.sm,
  },
  emptySubtitle: {
    ...typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
  },
});
