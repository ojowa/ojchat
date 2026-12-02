import React, { useState, useEffect, useRef } from 'react';
import { View, Text, StyleSheet, Image, TouchableOpacity, AppState } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../../services/api/apiClient';
import { ENDPOINTS } from '../../constants/endpoints';
import { usePlanInfo } from '../../hooks/useMatch';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing } from '../../theme/spacing';
import { borderRadius } from '../../theme/borderRadius';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { ErrorState } from '../../components/common/ErrorState';
import type { RootStackScreenProps } from '../../navigation/types';
import SocketManager from '../../socket/SocketManager';

import { logger } from '../../utils/logger';
interface ProfileViewer {
  id: string;
  userId: string;
  fullName: string;
  avatar?: string;
  viewedAt: string;
  isRead: boolean;
}

interface ProfileViewersResponse {
  viewers?: ProfileViewer[];
}

export const WhoViewedScreen: React.FC<RootStackScreenProps<'WhoViewed'>> = ({ navigation }) => {
  const appState = useRef(AppState.currentState);
  const { data: planInfo, refetch: refetchPlan } = usePlanInfo();
  const isPremium = planInfo?.isPremium;

  const [filter, setFilter] = useState<'all' | 'discovery' | 'matched'>('discovery');

  const {
    data: viewersData,
    isLoading,
    isError,
    refetch,
  } = useQuery<ProfileViewersResponse>({
    queryKey: ['profile-viewers', filter],
    queryFn: () =>
      apiClient
        .get(ENDPOINTS.MATCHING.PROFILE_VIEWERS, { params: { filter } })
        .then((r) => r.data),
    enabled: true,
  });

  const viewers: ProfileViewer[] = (viewersData?.viewers || []).map((v: any) => ({
    id: v.id,
    userId: v.userId,
    fullName: v.user?.fullName || 'Anonymous',
    avatar: v.user?.photos?.[0]?.url,
    viewedAt: v.viewedAt,
    isRead: v.isRead ?? true,
  }));
  logger.debug('[WhoViewedScreen] viewers:', viewers.length, 'items');

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (appState.current.match(/inactive|background/) && next === 'active') {
        refetchPlan();
        refetch();
      }
      appState.current = next;
    });
    return () => sub.remove();
  }, [refetchPlan, refetch]);

  useEffect(() => {
    const unsub = navigation?.addListener?.('focus', () => {
      refetchPlan();
      refetch();
    });
    return unsub;
  }, [navigation, refetchPlan, refetch]);

  // Listen for real-time profile-view events so the list updates immediately
  // when someone views the profile, without needing a manual refresh.
  useEffect(() => {
    const socketManager = SocketManager.getInstance();
    socketManager.onProfileViewed((data) => {
      refetch();
    });
    return () => socketManager.offProfileViewed();
  }, [refetch]);

  if (isLoading) return <LoadingSpinner />;

  if (isError) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => navigation.goBack()}>
            <Ionicons name="arrow-back" size={24} color={colors.textPrimary} />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Who Viewed You</Text>
          <View style={{ width: 24 }} />
        </View>
        <ErrorState message="Couldn't load profile viewers." onRetry={() => refetch()} />
      </SafeAreaView>
    );
  }

  if (!isPremium) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => navigation.goBack()}>
            <Ionicons name="arrow-back" size={24} color={colors.textPrimary} />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Who Viewed You</Text>
          <View style={{ width: 24 }} />
        </View>

        <View style={styles.premiumContainer}>
          <View style={styles.lockedOverlay}>
            {viewers.slice(0, 3).map((v, i) => (
              <View key={v.id} style={[styles.blurredCard, { marginTop: i * 12 }]}>
                {v.avatar ? (
                  <Image source={{ uri: v.avatar }} style={styles.blurredAvatar} blurRadius={15} />
                ) : (
                  <View style={[styles.blurredAvatar, styles.avatarPlaceholder]}>
                    <Text style={styles.avatarText}>?</Text>
                  </View>
                )}
                <View style={styles.viewerInfo}>
                  <View style={styles.blurredLine} />
                  <View style={[styles.blurredLine, { width: '60%' }]} />
                </View>
              </View>
            ))}
            <View style={styles.lockIconContainer}>
              <Ionicons name="lock-closed" size={40} color={colors.primary} />
            </View>
          </View>

          <Text style={styles.premiumTitle}>See Who Viewed You</Text>
          <Text style={styles.premiumSubtitle}>
            {viewers.length > 0
              ? `${viewers.length} ${viewers.length === 1 ? 'person' : 'people'} viewed your profile`
              : "When someone views your profile, they'll appear here"}
          </Text>
          <Text style={styles.premiumHint}>
            Upgrade to premium to see who viewed your profile and view their full profiles.
          </Text>

          <TouchableOpacity
            style={styles.upgradeButton}
            onPress={() => navigation.navigate('Subscription')}
            activeOpacity={0.7}
          >
            <Ionicons name="diamond" size={20} color={colors.white} />
            <Text style={styles.upgradeButtonText}>Upgrade to Premium</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={24} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Who Viewed You</Text>
        <View style={{ width: 24 }} />
      </View>

      {/* Filter toggle */}
      <View style={styles.filterContainer}>
        <Text style={styles.filterLabel}>Show:</Text>
        <View style={styles.filterSegment}>
          <TouchableOpacity
            style={[styles.filterButton, filter === 'all' && styles.filterButtonActive]}
            onPress={() => setFilter('all')}
          >
            <Text style={[styles.filterText, filter === 'all' && styles.filterTextActive]}>
              All
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.filterButton, filter === 'discovery' && styles.filterButtonActive]}
            onPress={() => setFilter('discovery')}
          >
            <Text style={[styles.filterText, filter === 'discovery' && styles.filterTextActive]}>
              Discovery
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.filterButton, filter === 'matched' && styles.filterButtonActive]}
            onPress={() => setFilter('matched')}
          >
            <Text style={[styles.filterText, filter === 'matched' && styles.filterTextActive]}>
              Matched
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      <FlashList
        data={viewers}
        keyExtractor={(item) => {
          if (!item.id) throw new Error('Viewer missing id — keyExtractor requires a stable id');
          return item.id;
        }}
        estimatedItemSize={88}
        contentContainerStyle={styles.list}

        ListEmptyComponent={
          <View style={styles.empty}>
            <Ionicons name="eye-off-outline" size={64} color={colors.gray300} />
            <Text style={styles.emptyText}>No profile views yet</Text>
            <Text style={styles.emptySubtext}>
              When someone views your profile, they'll appear here
            </Text>
          </View>
        }
        renderItem={({ item }) => (
          <TouchableOpacity
            style={styles.viewerCard}
            onPress={() => navigation.navigate('UserProfile', { userId: item.userId })}
          >
            {item.avatar ? (
              <Image source={{ uri: item.avatar }} style={styles.avatar} />
            ) : (
              <View style={[styles.avatar, styles.avatarPlaceholder]}>
                <Text style={styles.avatarText}>{item.fullName?.charAt(0) || '?'}</Text>
              </View>
            )}
            <View style={styles.viewerInfo}>
              <Text style={styles.viewerName}>{item.fullName || 'Unknown'}</Text>
              <Text style={styles.viewerTime}>Viewed your profile</Text>
              {!item.isRead && <View style={styles.unreadDot} />}
            </View>
            <Ionicons name="chevron-forward" size={20} color={colors.gray400} />
          </TouchableOpacity>
        )}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: spacing.md,
  },
  headerTitle: { ...typography.h3 },
  list: { padding: spacing.md },
  empty: { alignItems: 'center', paddingTop: 100 },
  emptyText: { ...typography.h3, marginTop: spacing.md },
  emptySubtext: {
    ...typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: spacing.xs,
  },
  viewerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    backgroundColor: colors.white,
    borderRadius: borderRadius.md,
    marginBottom: spacing.sm,
  },
  avatar: { width: 50, height: 50, borderRadius: 25 },
  avatarPlaceholder: {
    backgroundColor: colors.gray200,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { ...typography.h3, color: colors.gray500 },
  viewerInfo: { flex: 1, marginLeft: spacing.md },
  viewerName: { ...typography.body, fontWeight: '600' },
  viewerTime: { ...typography.caption, color: colors.textSecondary },
  unreadDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.primary,
    marginLeft: spacing.xs,
  },
  filterContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
  },
  filterLabel: {
    ...typography.small,
    color: colors.textSecondary,
    marginRight: spacing.sm,
  },
  filterSegment: {
    flexDirection: 'row',
    backgroundColor: colors.gray200,
    borderRadius: borderRadius.md,
    padding: 4,
  },
  filterButton: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  filterButtonActive: {
    backgroundColor: colors.primary,
  },
  filterText: {
    ...typography.small,
    color: colors.textSecondary,
  },
  filterTextActive: {
    color: colors.white,
  },
  premiumContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  lockedOverlay: { width: '100%', marginBottom: spacing.xl },
  blurredCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    backgroundColor: colors.white,
    borderRadius: borderRadius.md,
    opacity: 0.5,
  },
  blurredAvatar: { width: 50, height: 50, borderRadius: 25 },
  blurredLine: {
    height: 14,
    width: '80%',
    backgroundColor: colors.gray200,
    borderRadius: 4,
    marginBottom: spacing.xs,
  },
  lockIconContainer: {
    position: 'absolute',
    alignSelf: 'center',
    top: '50%',
    transform: [{ translateY: -20 }],
    backgroundColor: colors.white,
    borderRadius: 30,
    padding: spacing.sm,
    elevation: 4,
    shadowColor: colors.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
  },
  premiumTitle: { ...typography.h2, marginBottom: spacing.sm },
  premiumSubtitle: {
    ...typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.xs,
  },
  premiumHint: {
    ...typography.caption,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.xl,
    paddingHorizontal: spacing.lg,
  },
  upgradeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderRadius: borderRadius.button,
  },
  upgradeButtonText: { ...typography.button, color: colors.white },
});
