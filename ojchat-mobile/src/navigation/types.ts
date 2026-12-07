import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps, NavigatorScreenParams } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';

export type RootStackParamList = {
  Auth: NavigatorScreenParams<AuthStackParamList> | undefined;
  Main: NavigatorScreenParams<MainTabParamList> | undefined;
  Conversation: {
    conversationId?: string;
    /** Absent for deep links that only know the conversation id. */
    otherUserId?: string;
    otherName?: string;
    otherAvatar?: string;
    initialMessage?: string;
  };
  EditProfile: undefined;
  InterestSelector: undefined;
  PhotoManager: undefined;
  ProfilePrompts: undefined;
  UserProfile: { userId: string; isMatched?: boolean };
  Verification: undefined;
  Settings: undefined;
  Preferences: undefined;
  Passport: undefined;
  EditPhone: undefined;
  EditEmail: undefined;
  ChangePassword: undefined;
  BiometricSetup: undefined;
  TwoFactorAuth: undefined;
  Devices: undefined;
  QuietHours: undefined;
  BlockList: undefined;
  Incognito: undefined;
  ReportProblem: undefined;
  Notifications: undefined;
  Subscription: undefined;
  Wallet: undefined;
  Boost: undefined;
  LikesYou: undefined;
  MyLikes: undefined;
  WhoViewed: undefined;
  Moments: undefined;
  DailyStreak: undefined;
  Report: { userId: string };
  BlockConfirmation: { userId: string; fullName?: string };
  SafetyTips: undefined;
  Appeal: undefined;
  IncomingCall: {
    callId: string;
    callerId: string;
    callerName?: string;
    callerAvatar?: string;
    callType: 'voice' | 'video';
    conversationId?: string;
  };
  ActiveVoiceCall: {
    callerId: string;
    callerName?: string;
    callerAvatar?: string;
    conversationId?: string;
    callType: 'voice' | 'video';
  };
  ActiveVideoCall: {
    callerId: string;
    callerName?: string;
    callerAvatar?: string;
    conversationId?: string;
    callType: 'voice' | 'video';
  };
  Match: {
    matchedUser: { userId: string; fullName: string; avatar?: string };
    conversationId?: string;
  };
};

export type AuthStackParamList = {
  Splash: undefined;
  Welcome: undefined;
  Onboarding: undefined;
  Login: undefined;
  Register: undefined;
  OTPVerification: undefined;
  TwoFactorVerify: undefined;
  ForgotPassword: undefined;
  /** Step 1 of password reset: enter the 6-digit code from the email. */
  ResetPasswordOtp: { email: string };
  /** Step 2 of password reset: choose the new password (token from step 1). */
  NewPassword: { resetToken: string };
};

export type MainTabParamList = {
  Discover: undefined;
  Matches: undefined;
  Chats: undefined;
  Profile: undefined;
  Moments: undefined;
};

export type RootStackScreenProps<T extends keyof RootStackParamList> = NativeStackScreenProps<
  RootStackParamList,
  T
>;
export type MainTabScreenProps<T extends keyof MainTabParamList> = CompositeScreenProps<
  BottomTabScreenProps<MainTabParamList, T>,
  RootStackScreenProps<keyof RootStackParamList>
>;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace ReactNavigation {
    interface RootParamList extends RootStackParamList {}
  }
}
