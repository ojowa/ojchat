/**
 * The backend stores `type` as a free-form string and sends the long names
 * ('new_message', 'new_match', 'new_like', 'super_like', 'incoming_call');
 * the short names are this app's local spellings. Both are accepted (audit C5).
 */
export type NotificationType =
  | 'message'
  | 'match'
  | 'call'
  | 'like'
  | 'system'
  | 'new_message'
  | 'new_match'
  | 'new_like'
  | 'super_like'
  | 'incoming_call';

export interface Notification {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  data: Record<string, unknown>;
  readAt?: string;
  createdAt: string;
}

/**
 * Wire shape of GET/PUT /notifications/preferences — must match the backend
 * NotificationPreference entity columns (the backend rejects unknown keys).
 * Quiet hours are enabled implicitly when both times are set (null clears).
 */
export interface NotificationPreferences {
  userId: string;
  matchNotify: boolean;
  messageNotify: boolean;
  likeNotify: boolean;
  superLikeNotify: boolean;
  callNotify: boolean;
  subscriptionNotify: boolean;
  marketingNotify: boolean;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
}
