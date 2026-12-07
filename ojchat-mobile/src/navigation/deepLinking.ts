import type { LinkingOptions } from '@react-navigation/native';

import type { RootStackParamList } from './types';

/**
 * URL surface for the app (audit C5):
 *
 *   ojchat://chat/:conversationId   open a thread
 *   ojchat://user/:userId           open a profile
 *   ojchat://likes                  the Likes You list
 *   ojchat://matches | chats | discover   the main tabs
 *
 * The same paths work under https://ojchat.app/. Android delivers them via
 * the intent-filters in AndroidManifest.xml, iOS via the CFBundleURLTypes
 * custom scheme in Info.plist; React Navigation turns the URL into
 * navigation state. Universal links (associated domains / assetlinks.json /
 * AASA) are deliberately not claimed — they need hosting we don't control
 * yet, and the prefixes above activate the moment it exists.
 */
export const linking: LinkingOptions<RootStackParamList> = {
  prefixes: ['ojchat://', 'https://ojchat.app'],
  config: {
    screens: {
      ResetPassword: 'reset-password/:userId/:token',
      Conversation: 'chat/:conversationId',
      UserProfile: 'user/:userId',
      LikesYou: 'likes',
      Main: {
        screens: {
          Discover: 'discover',
          Matches: 'matches',
          Chats: 'chats',
        },
      },
    },
  },
};

export interface ResolvedRoute {
  name: keyof RootStackParamList;
  params?: Record<string, any>;
}

/** Every route name that exists on the root stack (see types.ts). Used to
 * tell a real screen apart from a name nobody ever registered. */
const ROOT_SCREENS = new Set<string>([
  'Auth',
  'Main',
  'ResetPassword',
  'Conversation',
  'EditProfile',
  'InterestSelector',
  'PhotoManager',
  'ProfilePrompts',
  'UserProfile',
  'Verification',
  'Settings',
  'Preferences',
  'Passport',
  'EditPhone',
  'EditEmail',
  'ChangePassword',
  'BiometricSetup',
  'TwoFactorAuth',
  'Devices',
  'QuietHours',
  'BlockList',
  'Incognito',
  'ReportProblem',
  'Notifications',
  'Subscription',
  'Wallet',
  'Boost',
  'LikesYou',
  'MyLikes',
  'WhoViewed',
  'Moments',
  'DailyStreak',
  'Report',
  'BlockConfirmation',
  'SafetyTips',
  'Appeal',
  'IncomingCall',
  'ActiveVoiceCall',
  'ActiveVideoCall',
  'Match',
]);

/**
 * Maps a requested screen name onto a real route.
 *
 * Two callers feed this:
 *  - NotificationManager's tap handler, which historically used names that
 *    never existed ('Chat', 'Likes');
 *  - the startup capture of a deep link that resolved while the user was
 *    still logged out (any root or tab route name).
 *
 * Anything unrecognised still lands on Main instead of throwing, matching
 * the pre-audit fallback behaviour.
 */
export function resolveRoute(screen: string, params?: Record<string, any>): ResolvedRoute {
  switch (screen) {
    // Legacy notification name + the real root route.
    case 'Chat':
    case 'Conversation':
      return { name: 'Conversation', params };
    case 'Likes':
    case 'LikesYou':
      return { name: 'LikesYou' };
    // The Match screen needs the whole match object in its params, so both
    // the legacy 'Match'/'Matches' names land on the matches list instead.
    case 'Match':
    case 'Matches':
      return { name: 'Main', params: { screen: 'Matches' } };
    case 'IncomingCall':
      return { name: 'IncomingCall', params };
    // Tab routes captured from a deep link that resolved pre-hydration.
    case 'Discover':
    case 'Chats':
    case 'Profile':
    case 'Moments':
      return { name: 'Main', params: { screen } };
    case 'Main':
      return { name: 'Main', params };
    default:
      // Real root screens (Settings, UserProfile, ...) pass through;
      // anything else falls back to Main instead of navigating to a route
      // that does not exist.
      return ROOT_SCREENS.has(screen)
        ? { name: screen as keyof RootStackParamList, params }
        : { name: 'Main' };
  }
}
