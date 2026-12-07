import React from 'react';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';

export const navigationRef = createNavigationContainerRef();
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { NotificationManager } from '../notifications/NotificationManager';
import { useAppStore } from '../store';
import type { RootStackParamList } from './types';
import { linking, resolveRoute } from './deepLinking';
import { AuthNavigator } from './AuthNavigator';
import { ResetPasswordScreen } from '../screens/auth/ResetPasswordScreen';
import { MainTabNavigator } from './MainTabNavigator';
import { ConversationScreen } from '../screens/chat/ConversationScreen';
import { EditProfileScreen } from '../screens/profile/EditProfileScreen';
import PhotoManagerScreen from '../screens/profile/PhotoManagerScreen';
import ProfilePromptsScreen from '../screens/profile/ProfilePromptsScreen';
import SettingsScreen from '../screens/settings/SettingsScreen';
import NotificationsScreen from '../screens/notifications/NotificationsScreen';
import SubscriptionScreen from '../screens/subscription/SubscriptionScreen';
import WalletScreen from '../screens/subscription/WalletScreen';
import ReportScreen from '../screens/safety/ReportScreen';
import BlockConfirmation from '../screens/safety/BlockConfirmation';
import SafetyTips from '../screens/safety/SafetyTips';
import AppealScreen from '../screens/safety/AppealScreen';
import IncomingCallScreen from '../screens/call/IncomingCallScreen';
import ActiveVoiceCallScreen from '../screens/call/ActiveVoiceCallScreen';
import ActiveVideoCallScreen from '../screens/call/ActiveVideoCallScreen';
import MatchScreen from '../screens/match/MatchScreen';
import LikesYouScreen from '../screens/matches/LikesYouScreen';
import BoostScreen from '../screens/matches/BoostScreen';
import MomentsScreen from '../screens/main/MomentsScreen';
import PreferencesScreen from '../screens/preferences/PreferencesScreen';
import PassportScreen from '../screens/preferences/PassportScreen';
import EditPhoneScreen from '../screens/settings/EditPhoneScreen';
import EditEmailScreen from '../screens/settings/EditEmailScreen';
import ChangePasswordScreen from '../screens/settings/ChangePasswordScreen';
import TwoFactorAuthScreen from '../screens/settings/TwoFactorAuthScreen';
import DevicesScreen from '../screens/settings/DevicesScreen';
import QuietHoursScreen from '../screens/settings/QuietHoursScreen';
import BlockListScreen from '../screens/settings/BlockListScreen';
import ReportProblemScreen from '../screens/settings/ReportProblemScreen';
import IncognitoScreen from '../screens/settings/IncognitoScreen';
import { BiometricSetupScreen } from '../screens/auth/BiometricSetupScreen';
import { InterestSelectorScreen } from '../screens/profile/InterestSelectorScreen';
import { VerificationScreen } from '../screens/profile/VerificationScreen';
import { WhoViewedScreen } from '../screens/matches/WhoViewedScreen';
import { MyLikesScreen } from '../screens/matches/MyLikesScreen';
import { UserProfileScreen } from '../screens/profile/UserProfileScreen';
import { DailyStreakScreen } from '../screens/gamification/DailyStreakScreen';
import { colors } from '../theme/colors';
import { typography } from '../theme/typography';

import { useIncomingCalls } from '../hooks/useIncomingCalls';

const Stack = createNativeStackNavigator<RootStackParamList>();

function IncomingCallsListener() {
  useIncomingCalls();
  return null;
}

type PendingRoute = { screen: string; params?: Record<string, any> } | null;

export const RootNavigator: React.FC = () => {
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => {
    setMounted(true);
  }, []);

  const isAuthenticated = useAppStore((s) => s.isAuthenticated);

  // Notification taps and deep links can arrive before navigation exists,
  // before persistence has hydrated (isAuthenticated is still false for a
  // logged-in user), or while the auth flow still owns the screen. Every
  // entry point funnels through reconcile(), which decides where the app
  // should be and replays the buffered target (audit C5).
  const isAuthenticatedRef = React.useRef(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;
  const pendingRouteRef = React.useRef<PendingRoute>(null);
  const wasAuthenticatedRef = React.useRef(isAuthenticated);

  const navigateTo = React.useCallback((screen: string, params?: Record<string, any>) => {
    const target = resolveRoute(screen, params);
    // Dynamic route name: the ref's navigate() overload only accepts
    // literal keys, and every target comes from resolveRoute().
    const navigate = navigationRef.navigate as unknown as (
      name: string,
      params?: Record<string, any>,
    ) => void;
    if (target.params) navigate(target.name, target.params);
    else navigate(target.name);
  }, []);

  const flushPending = React.useCallback(() => {
    const pending = pendingRouteRef.current;
    if (!pending) return;
    pendingRouteRef.current = null;
    navigateTo(pending.screen, pending.params);
  }, [navigateTo]);

  /**
   * Single decision point for "where should the app be right now?".
   * Runs on auth changes, when persistence finishes hydrating, and when
   * the navigation container becomes ready — whichever fires last wins,
   * and every path is idempotent.
   *
   * @param captureRoute startup only: a deep link may have resolved to a
   * logged-in screen while the store was still unhydrated — remember it
   * so it reopens after login, then hand the screen to the auth flow.
   */
  const reconcile = React.useCallback(
    (captureRoute = false) => {
      if (!navigationRef.isReady()) return; // onReady() calls us again

      if (!isAuthenticatedRef.current) {
        const route = navigationRef.getCurrentRoute();
        if (route?.name === 'ResetPassword') return;
        if (captureRoute && route && route.name !== 'Auth' && !pendingRouteRef.current) {
          pendingRouteRef.current = {
            screen: route.name,
            params: route.params as Record<string, any>,
          };
        }
        if (route?.name !== 'Auth') {
          if (captureRoute) {
            // Discard the pre-auth deep-link state — the target is buffered
            // above and replayed after login.
            navigationRef.resetRoot({ index: 0, routes: [{ name: 'Auth' }] });
          } else {
            // Logout keeps the historical push behaviour, so a later login
            // pops back to the Main route already in the stack.
            navigationRef.navigate('Auth');
          }
        }
        return;
      }

      // Logged in: the auth flow may still own the screen (login just
      // finished, or the container came up on Auth because hydration had
      // not settled yet).
      if (navigationRef.getCurrentRoute()?.name === 'Auth') {
        navigationRef.navigate('Main');
      }
      flushPending();
    },
    [flushPending],
  );

  const go = React.useCallback(
    (screen: string, params?: Record<string, any>) => {
      pendingRouteRef.current = { screen, params };
      reconcile();
    },
    [reconcile],
  );

  React.useEffect(() => {
    const manager = NotificationManager.getInstance();
    manager.setNavigationCallback(go);
    return () => manager.setNavigationCallback(null);
  }, [go]);

  // Surface a match celebration from any tab, not just Discover (audit M7).
  // DiscoverScreen already consumes pendingNewMatch; this effect covers the
  // case where the match arrives while the user is on another tab.
  const pendingNewMatch = useAppStore((s) => s.pendingNewMatch);
  const clearPendingMatch = useAppStore((s) => s.clearPendingMatch);
  React.useEffect(() => {
    if (!pendingNewMatch || !navigationRef.isReady()) return;
    if (!isAuthenticated) return;
    const target = navigationRef.getCurrentRoute()?.name;
    if (target === 'Match') return; // already on the match screen
    navigationRef.navigate('Match', {
      matchedUser: {
        userId: pendingNewMatch.otherUser?.id || '',
        fullName: pendingNewMatch.otherUser?.fullName || 'Someone',
        avatar: pendingNewMatch.otherUser?.avatarUrl,
      },
      conversationId: pendingNewMatch.conversationId,
    });
    clearPendingMatch();
  }, [pendingNewMatch, clearPendingMatch, isAuthenticated]);

  // Auth transitions. Skipped on mount: the initial route comes from
  // initialRouteName/linking, and reconcile() runs once hydration settles.
  React.useEffect(() => {
    if (wasAuthenticatedRef.current === isAuthenticated) return;
    wasAuthenticatedRef.current = isAuthenticated;
    reconcile();
  }, [isAuthenticated, reconcile]);

  // Persistence hydrates asynchronously: until it settles, isAuthenticated
  // is false even for a logged-in user, so the first real Auth-vs-deep-link
  // decision can only be made here (or from onReady, whichever comes last).
  React.useEffect(() => {
    const persist = useAppStore.persist;
    if (persist.hasHydrated()) {
      reconcile(true);
      return;
    }
    const unsubscribe = persist.onFinishHydration(() => reconcile(true));
    return unsubscribe;
  }, [reconcile]);

  if (!mounted) return null;
  return (
    <NavigationContainer ref={navigationRef} linking={linking} onReady={() => reconcile(true)}>
      {isAuthenticated && <IncomingCallsListener />}
      <Stack.Navigator
        screenOptions={{
          headerShown: false,
          headerTintColor: colors.primary,
          headerStyle: { backgroundColor: colors.background },
          headerTitleStyle: { ...typography.h3, color: colors.textPrimary },
        }}
        initialRouteName={isAuthenticated ? 'Main' : 'Auth'}
      >
        <Stack.Screen name="Auth" component={AuthNavigator} />
        <Stack.Screen name="ResetPassword" component={ResetPasswordScreen} />
        <Stack.Screen name="Main" component={MainTabNavigator} />
        {/* Chat */}
        <Stack.Screen
          name="Conversation"
          component={ConversationScreen}
          options={({ route }) => ({
            headerShown: true,
            title: (route.params as any)?.otherName || 'Chat',
          })}
        />
        {/* Profile */}
        <Stack.Screen
          name="EditProfile"
          component={EditProfileScreen}
          options={{ headerShown: true, title: 'Edit Profile' }}
        />
        <Stack.Screen
          name="InterestSelector"
          component={InterestSelectorScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="PhotoManager"
          component={PhotoManagerScreen}
          options={{ headerShown: true, title: 'Manage Photos' }}
        />
        <Stack.Screen
          name="ProfilePrompts"
          component={ProfilePromptsScreen}
          options={{ headerShown: true, title: 'Profile Prompts' }}
        />
        <Stack.Screen
          name="UserProfile"
          component={UserProfileScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="Verification"
          component={VerificationScreen}
          options={{ headerShown: true, title: 'Verify Profile' }}
        />
        {/* Settings & Notifications */}
        <Stack.Screen
          name="Settings"
          component={SettingsScreen}
          options={{ headerShown: true, title: 'Settings' }}
        />
        <Stack.Screen
          name="Preferences"
          component={PreferencesScreen}
          options={{ headerShown: true, title: 'Preferences' }}
        />
        <Stack.Screen
          name="Passport"
          component={PassportScreen}
          options={{ headerShown: true, title: 'Passport' }}
        />
        <Stack.Screen
          name="EditPhone"
          component={EditPhoneScreen}
          options={{ headerShown: true, title: 'Edit Phone' }}
        />
        <Stack.Screen
          name="EditEmail"
          component={EditEmailScreen}
          options={{ headerShown: true, title: 'Edit Email' }}
        />
        <Stack.Screen
          name="ChangePassword"
          component={ChangePasswordScreen}
          options={{ headerShown: true, title: 'Change Password' }}
        />
        <Stack.Screen
          name="BiometricSetup"
          component={BiometricSetupScreen}
          options={{ headerShown: true, title: 'Biometric Login' }}
        />
        <Stack.Screen
          name="TwoFactorAuth"
          component={TwoFactorAuthScreen}
          options={{ headerShown: true, title: 'Two-Factor Auth' }}
        />
        <Stack.Screen
          name="Devices"
          component={DevicesScreen}
          options={{ headerShown: true, title: 'Devices' }}
        />
        <Stack.Screen
          name="QuietHours"
          component={QuietHoursScreen}
          options={{ headerShown: true, title: 'Quiet Hours' }}
        />
        <Stack.Screen
          name="BlockList"
          component={BlockListScreen}
          options={{ headerShown: true, title: 'Block List' }}
        />
        <Stack.Screen
          name="Incognito"
          component={IncognitoScreen}
          options={{ headerShown: true, title: 'Incognito Mode' }}
        />
        <Stack.Screen
          name="ReportProblem"
          component={ReportProblemScreen}
          options={{ headerShown: true, title: 'Report a Problem' }}
        />
        <Stack.Screen
          name="Notifications"
          component={NotificationsScreen}
          options={{ headerShown: true, title: 'Notifications' }}
        />
        {/* Subscription */}
        <Stack.Screen
          name="Subscription"
          component={SubscriptionScreen}
          options={{ headerShown: true, title: 'Subscription' }}
        />
        <Stack.Screen
          name="Wallet"
          component={WalletScreen}
          options={{ headerShown: true, title: 'Wallet' }}
        />
        <Stack.Screen
          name="Boost"
          component={BoostScreen}
          options={{ headerShown: true, title: 'Boost' }}
        />
        {/* Matches & Social */}
        <Stack.Screen name="LikesYou" component={LikesYouScreen} options={{ headerShown: true, title: 'Likes You' }} />
        <Stack.Screen name="MyLikes" component={MyLikesScreen} options={{ headerShown: true, title: 'Your Likes' }} />
        <Stack.Screen
          name="WhoViewed"
          component={WhoViewedScreen}
          options={{ headerShown: true, title: 'Who Viewed You' }}
        />
        <Stack.Screen
          name="Moments"
          component={MomentsScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="DailyStreak"
          component={DailyStreakScreen}
          options={{ headerShown: false }}
        />
        {/* Safety */}
        <Stack.Screen
          name="Report"
          component={ReportScreen}
          options={{ headerShown: true, title: 'Report', presentation: 'modal' }}
        />
        <Stack.Screen
          name="BlockConfirmation"
          component={BlockConfirmation}
          options={{ headerShown: true, title: 'Block User', presentation: 'modal' }}
        />
        <Stack.Screen
          name="SafetyTips"
          component={SafetyTips}
          options={{ headerShown: true, title: 'Safety Tips' }}
        />
        <Stack.Screen
          name="Appeal"
          component={AppealScreen}
          options={{ headerShown: true, title: 'Appeal', presentation: 'modal' }}
        />
        {/* Calls */}
        <Stack.Screen
          name="IncomingCall"
          component={IncomingCallScreen}
          options={{ headerShown: false, presentation: 'fullScreenModal' }}
        />
        <Stack.Screen
          name="ActiveVoiceCall"
          component={ActiveVoiceCallScreen}
          options={{ headerShown: false, presentation: 'fullScreenModal' }}
        />
        <Stack.Screen
          name="ActiveVideoCall"
          component={ActiveVideoCallScreen}
          options={{ headerShown: false, presentation: 'fullScreenModal' }}
        />
        {/* Match */}
        <Stack.Screen
          name="Match"
          component={MatchScreen}
          options={{ headerShown: false, presentation: 'modal' }}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
};
