import { User } from './user.entity';
import { Session } from './session.entity';
import { OtpCode } from './otp-code.entity';
import { Profile } from './profile.entity';
import { Photo } from './photo.entity';
import { Interest } from './interest.entity';
import { ProfileInterest } from './profile-interest.entity';
import { UserPreference } from './user-preference.entity';
import { Like } from './like.entity';
import { Pass } from './pass.entity';
import { Match } from './match.entity';
import { DailyLike } from './daily-like.entity';
import { Conversation } from './conversation.entity';
import { ConversationParticipant } from './conversation-participant.entity';
import { Message } from './message.entity';
import { MessageReaction } from './message-reaction.entity';
import { ReadReceipt } from './read-receipt.entity';
import { Block } from './block.entity';
import { Report } from './report.entity';
import { Plan } from './plan.entity';
import { Subscription } from './subscription.entity';
import { Transaction } from './transaction.entity';
import { Notification } from './notification.entity';
import { NotificationPreference } from './notification-preference.entity';
import { CallSession } from './call-session.entity';
import { AdminUser } from './admin-user.entity';
import { AdminSession } from './admin-session.entity';
import { AuditLog } from './audit-log.entity';
import { SystemSetting } from './system-setting.entity';
import { Media } from './media.entity';
import { PreKeyBundle } from './pre-key-bundle.entity';
import { BiometricCredential } from './biometric-credential.entity';
import { DeviceToken } from './device-token.entity';
import { Boost } from './boost.entity';
import { Moment } from './moment.entity';
import { MomentView } from './moment-view.entity';
import { ProfilePrompt } from './profile-prompt.entity';
import { UserPrompt } from './user-prompt.entity';
import { NotificationDelivery } from './notification-delivery.entity';
import { PhotoLike } from './photo-like.entity';
import { Appeal } from './appeal.entity';
import { ProfileView } from './profile-view.entity';
import { VerificationRequest } from './verification-request.entity';
import { UserBehavior } from './user-behavior.entity';
import { EloScore } from './elo-score.entity';
import { PhotoAnalytic } from './photo-analytic.entity';
import { ConversationSignal } from './conversation-signal.entity';
import { DailyStreak } from './daily-streak.entity';
import { Outbox } from './outbox.entity';

export { User, UserRole, UserStatus } from './user.entity';
export { Session } from './session.entity';
export { OtpCode } from './otp-code.entity';
export { Profile } from './profile.entity';
export { Photo } from './photo.entity';
export { Interest } from './interest.entity';
export { ProfileInterest } from './profile-interest.entity';
export { UserPreference } from './user-preference.entity';
export { Like } from './like.entity';
export { Pass } from './pass.entity';
export { Match } from './match.entity';
export { DailyLike } from './daily-like.entity';
export { Conversation } from './conversation.entity';
export { ConversationParticipant } from './conversation-participant.entity';
export { Message } from './message.entity';
export { MessageReaction } from './message-reaction.entity';
export { ReadReceipt } from './read-receipt.entity';
export { Block } from './block.entity';
export { Report } from './report.entity';
export { Plan } from './plan.entity';
export { Subscription } from './subscription.entity';
export { Transaction } from './transaction.entity';
export { Notification } from './notification.entity';
export { NotificationPreference } from './notification-preference.entity';
export { NotificationDelivery } from './notification-delivery.entity';
export { CallSession } from './call-session.entity';
export { AdminUser } from './admin-user.entity';
export { AdminSession } from './admin-session.entity';
export { AuditLog } from './audit-log.entity';
export { SystemSetting } from './system-setting.entity';
export { Media } from './media.entity';
export { PreKeyBundle } from './pre-key-bundle.entity';
export { BiometricCredential } from './biometric-credential.entity';
export { DeviceToken } from './device-token.entity';
export { Boost } from './boost.entity';
export { Moment } from './moment.entity';
export { MomentView } from './moment-view.entity';
export { ProfilePrompt } from './profile-prompt.entity';
export { UserPrompt } from './user-prompt.entity';
export { PhotoLike } from './photo-like.entity';
export { Appeal } from './appeal.entity';
export { ProfileView } from './profile-view.entity';
export { VerificationRequest } from './verification-request.entity';
export { UserBehavior } from './user-behavior.entity';
export { EloScore } from './elo-score.entity';
export { PhotoAnalytic } from './photo-analytic.entity';
export { ConversationSignal } from './conversation-signal.entity';
export { DailyStreak } from './daily-streak.entity';
export { Outbox } from './outbox.entity';

export const allEntities = [
  User,
  Session,
  OtpCode,
  Profile,
  Photo,
  Interest,
  ProfileInterest,
  UserPreference,
  Like,
  Pass,
  Match,
  DailyLike,
  Conversation,
  ConversationParticipant,
  Message,
  MessageReaction,
  ReadReceipt,
  Block,
  Report,
  Plan,
  Subscription,
  Transaction,
  Notification,
  NotificationPreference,
  NotificationDelivery,
  CallSession,
  AdminUser,
  AdminSession,
  AuditLog,
  SystemSetting,
  Media,
  PreKeyBundle,
  BiometricCredential,
  DeviceToken,
  Boost,
  Moment,
  MomentView,
  ProfilePrompt,
  UserPrompt,
  PhotoLike,
  Appeal,
  ProfileView,
  VerificationRequest,
  UserBehavior,
  EloScore,
  PhotoAnalytic,
  ConversationSignal,
  DailyStreak,
  Outbox,
];
