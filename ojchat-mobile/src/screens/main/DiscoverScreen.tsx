import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  View,
  Text,
  Image,
  StyleSheet,
  ScrollView,
  RefreshControl,
  TouchableOpacity,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from 'react-native-vector-icons/Ionicons';

import { ErrorState } from '../../components/common/ErrorState';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { SwipeableCard } from '../../components/dating/SwipeableCard';
import { ENDPOINTS } from '../../constants/endpoints';
import {
  useMatchFeed,
  useLike,
  usePass,
  useSuperLike,
  useUndo,
  usePlanInfo,
} from '../../hooks/useMatch';
import type { MainTabScreenProps } from '../../navigation/types';
import { apiClient } from '../../services/api/apiClient';
import { useAppStore } from '../../store';
import { borderRadius } from '../../theme/borderRadius';
import { colors } from '../../theme/colors';
import { spacing } from '../../theme/spacing';
import { typography } from '../../theme/typography';
import type { MatchFeedItem, Profile } from '../../types/match';
import { logger } from '../../utils/logger';
import { getMediaSource } from '../../utils/mediaSource';

export const DiscoverScreen: React.FC<MainTabScreenProps<'Discover'>> = ({ navigation }) => {
  const { data, isLoading, isError, refetch } = useMatchFeed();
  const { data: planInfo } = usePlanInfo();
  const likeMutation = useLike();
  const passMutation = usePass();
  const superLikeMutation = useSuperLike();
  const undoMutation = useUndo();
  const [refreshing, setRefreshing] = useState(false);
  const [resetToken, setResetToken] = useState(0);
  const viewedIds = useRef(new Set<string>());
  const pendingNewMatch = useAppStore((s) => s.pendingNewMatch);
  const clearPendingMatch = useAppStore((s) => s.clearPendingMatch);
  const token = useAppStore((s) => s.token);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
  }, [refetch]);

  /**
   * A swipe can be rejected by the server (daily limit reached, the target
   * blocked you, the profile is no longer available). The card has already
   * animated away at that point, so restore it and tell the user why —
   * otherwise they are left staring at an empty screen.
   */
  const onSwipeError = useCallback((error: any) => {
    const message = error?.response?.data?.message || 'Something went wrong. Please try again.';
    setResetToken((token) => token + 1);
    Alert.alert('Unable to swipe', Array.isArray(message) ? message.join('\n') : message);
  }, []);

  // Swipes queued while offline (audit C3): the server list cannot change
  // without a network, so the deck has to advance locally or the swiped card
  // would sit on screen until the next successful refetch.
  const [dismissed, setDismissed] = useState<string[]>([]);

  // Backend can return candidates with profile: null (user has no profile row).
  // Memoized so the prefetch effect below only re-runs when the feed changes,
  // not on every render.
  const profiles = useMemo(
    () =>
      (data?.candidates || []).filter(
        (c): c is MatchFeedItem & { profile: Profile } =>
          c.profile != null && !dismissed.includes(c.user.id),
      ),
    [data?.candidates, dismissed],
  );

  // Fresh server data is authoritative: by the time it arrives the queued
  // swipes have been drained (their profiles are gone from the list) or
  // failed (they return, and the local dismissal is lifted so the user can
  // swipe them again).
  useEffect(() => {
    setDismissed([]);
  }, [data]);

  // One decision at a time. The feed refetch kicked off by a swipe is async
  // (staleTime 60000, invalidation resolves later), so for a few hundred ms
  // the same profile is still on top — without this guard a fast double-tap
  // fires two likes for the same user (audit H8).
  const targetId = profiles[0]?.user.id ?? '';
  const isSwiping = likeMutation.isPending || passMutation.isPending || superLikeMutation.isPending;

  const dismissCurrent = useCallback(() => {
    setDismissed((prev) => (targetId && !prev.includes(targetId) ? [...prev, targetId] : prev));
  }, [targetId]);

  const onPass = useCallback(() => {
    if (isSwiping || !targetId) return;
    passMutation.mutate(targetId, {
      onError: onSwipeError,
      // Queued offline: advance the deck locally instead of waiting for a
      // refetch that cannot happen without a network (audit C3).
      onSuccess: (result) => {
        if (result?.queued) dismissCurrent();
      },
    });
  }, [isSwiping, passMutation, targetId, onSwipeError, dismissCurrent]);

  const onLike = useCallback(() => {
    if (isSwiping || !targetId) return;
    likeMutation.mutate(targetId, {
      onError: onSwipeError,
      onSuccess: (result) => {
        if (result?.queued) dismissCurrent();
      },
    });
  }, [isSwiping, likeMutation, targetId, onSwipeError, dismissCurrent]);

  const onSuperLike = useCallback(() => {
    if (isSwiping || !targetId) return;
    superLikeMutation.mutate(targetId, {
      onError: onSwipeError,
      onSuccess: (result) => {
        if (result?.queued) dismissCurrent();
      },
    });
  }, [isSwiping, superLikeMutation, targetId, onSwipeError, dismissCurrent]);

  // Warm the next two cards' primary photos so the first swipe after a feed
  // load doesn't stall on network + decode (audit H8).
  useEffect(() => {
    profiles.slice(1, 3).forEach((candidate) => {
      const photo =
        candidate.profile.photos.find((p) => p.isPrimary) || candidate.profile.photos[0];
      if (photo?.url) {
        const resolved = getMediaSource(photo.url, token);
        Image.prefetch(resolved.uri).catch(() => undefined);
      }
    });
  }, [profiles, token]);

  useEffect(() => {
    if (pendingNewMatch && navigation) {
      navigation.navigate('Match', {
        matchedUser: {
          userId: pendingNewMatch.otherUser?.id || '',
          fullName: pendingNewMatch.otherUser?.fullName || 'Someone',
          avatar: pendingNewMatch.otherUser?.avatarUrl,
        },
        conversationId: pendingNewMatch.conversationId,
      });
      clearPendingMatch();
    }
  }, [pendingNewMatch, navigation, clearPendingMatch]);

  useEffect(() => {
    if (profiles.length > 0) {
      const uid = profiles[0].user.id;
      if (!viewedIds.current.has(uid)) {
        viewedIds.current.add(uid);
        apiClient.post(ENDPOINTS.MATCHING.PROFILE_VIEW(uid)).catch((err) => {
          logger.debug('Profile view tracking failed', {
            message: err instanceof Error ? err.message : String(err),
          });
        });
      }
    }
  }, [profiles]);

  if (isLoading) return <LoadingSpinner />;

  if (isError) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <ErrorState message="Couldn't load profiles." onRetry={onRefresh} />
      </SafeAreaView>
    );
  }

  if (profiles.length === 0) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <ScrollView
          contentContainerStyle={styles.empty}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={colors.primary}
            />
          }
        >
          <Text style={styles.emptyText}>No more profiles to show</Text>
          <Text style={styles.emptySubtext}>Pull to refresh or check back later</Text>
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.container}>
        {planInfo && (
          <View style={styles.planBanner}>
            <View style={styles.limitRow}>
              <View style={styles.limitItem}>
                <Ionicons name="heart" size={14} color={colors.primary} />
                <Text style={styles.limitText}>
                  {planInfo.dailyLikes}/{planInfo.dailyLikesLimit} likes
                </Text>
              </View>
              <View style={styles.limitItem}>
                <Ionicons name="star" size={14} color={colors.warning} />
                <Text style={styles.limitText}>
                  {planInfo.dailySuperLikes}/{planInfo.dailySuperLikesLimit} super likes
                </Text>
              </View>
              {!planInfo.isPremium && (
                <TouchableOpacity
                  style={styles.upgradeBadge}
                  onPress={() => navigation?.navigate('Subscription')}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel="Upgrade subscription"
                >
                  <Text style={styles.upgradeBadgeText}>Upgrade</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        )}

        <View style={styles.cardArea}>
          <SwipeableCard
            profile={profiles[0].profile}
            compatibilityScore={profiles[0].overallScore || profiles[0].compatibility?.overallScore}
            disabled={isSwiping}
            resetToken={resetToken}
            onSwipeLeft={onPass}
            onSwipeRight={onLike}
            onSuperLike={onSuperLike}
            onUndo={() => undoMutation.mutate()}
            style={styles.frontCard}
          />
          {profiles[1] && (
            <SwipeableCard
              profile={profiles[1].profile}
              compatibilityScore={
                profiles[1].overallScore || profiles[1].compatibility?.overallScore
              }
              disabled
              onSwipeLeft={() => undefined}
              onSwipeRight={() => undefined}
              style={styles.backCard}
            />
          )}
        </View>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  container: { flex: 1, backgroundColor: colors.background, padding: spacing.md },
  cardArea: { flex: 1, position: 'relative' },
  frontCard: { flex: 1 },
  backCard: {
    position: 'absolute',
    top: spacing.xs,
    left: spacing.xs,
    right: spacing.xs,
    bottom: spacing.xs,
    transform: [{ scale: 0.95 }],
  },
  planBanner: {
    backgroundColor: colors.white,
    borderRadius: borderRadius.card,
    padding: spacing.sm,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: colors.gray100,
  },
  limitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
  },
  limitItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  limitText: {
    ...typography.caption,
    color: colors.textSecondary,
    ...typography.small,
  },
  upgradeBadge: {
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: borderRadius.full,
  },
  upgradeBadgeText: {
    color: colors.white,
    ...typography.overline,
  },
  empty: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: spacing.xl },
  emptyText: { ...typography.h3, marginBottom: spacing.xs },
  emptySubtext: { ...typography.body, color: colors.textSecondary },
});
