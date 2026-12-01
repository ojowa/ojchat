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

export interface NotificationPreferences {
  userId: string;
  messageNotifications: boolean;
  matchNotifications: boolean;
  callNotifications: boolean;
  likeNotifications: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart?: string;
  quietHoursEnd?: string;
}
