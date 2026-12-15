import notifee, {
  AndroidImportance,
  AndroidCategory,
  AndroidVisibility,
  AuthorizationStatus,
  EventType,
  type Event,
} from '@notifee/react-native';
import { Platform } from 'react-native';
import { apiClient } from '../services/api/apiClient';
import { ENDPOINTS } from '../constants/endpoints';
import { useAppStore } from '../store';
import { secureStorage } from '../services/storage/secureStorage';
import { randomUUID } from '../services/crypto/aesCrypto';
import { getPushToken, getInitialPushMessage } from './pushTokenProvider';
import { getFirebaseMessaging } from './firebaseMessaging';
import SocketManager from '../socket/SocketManager';
import { logger } from '../utils/logger';

type NotificationData = Record<string, string | object | number>;
type NotificationNavigationCallback = (screen: string, params?: Record<string, any>) => void;

const DEVICE_ID_KEY = 'notifications.deviceId';

let backgroundListenerRegistered = false;

/**
 * Local + remote notifications for the bare React Native app.
 *
 * Replaces expo-notifications / expo-device / expo-constants with
 * @notifee/react-native.
 *
 * NOTE: remote push needs native FCM/APNs credentials plus a server-side
 * sender — see pushTokenProvider.ts for the activation checklist. Until
 * then `registerForPushNotificationsAsync` returns null and only local
 * notifications are delivered.
 */
export class NotificationManager {
  private static instance: NotificationManager;
  private pushToken: string | null = null;
  private unsubscribeForeground: (() => void) | null = null;
  private unsubscribeTokenRefresh: (() => void) | null = null;
  private unsubscribeMessage: (() => void) | null = null;
  private unsubscribeOpenedApp: (() => void) | null = null;
  private navigationCallback: NotificationNavigationCallback | null = null;
  private pendingNavigationData: NotificationData | null = null;
  private deviceId: string | null = null;

  static getInstance(): NotificationManager {
    if (!NotificationManager.instance) NotificationManager.instance = new NotificationManager();
    return NotificationManager.instance;
  }

  /**
   * Registered by the RootNavigator once navigation exists. A tap that
   * arrives before registration — notably the cold-start
   * getInitialNotification() consumed inside initialize() — is buffered and
   * replayed here instead of being dropped (audit C5 #4).
   */
  setNavigationCallback(callback: NotificationNavigationCallback | null): void {
    this.navigationCallback = callback;
    if (!callback || !this.pendingNavigationData) return;
    const data = this.pendingNavigationData;
    this.pendingNavigationData = null;
    this.dispatchNavigation(data);
  }

  async initialize(): Promise<void> {
    try {
      if (Platform.OS === 'android') await this.setupAndroidChannels();

      this.registerBackgroundListener();
      this.registerForegroundListener();

      // Cold start: the app was launched by tapping a notification. The
      // navigation callback may not exist yet, so this tap is buffered
      // until the RootNavigator registers one.
      const initial = await notifee.getInitialNotification();
      if (initial?.notification?.data) {
        this.handleNotificationResponse(initial.notification.data);
      }

      const initialPush = await getInitialPushMessage();
      if (initialPush) this.handleNotificationResponse(initialPush);

      if (useAppStore.getState().isAuthenticated) {
        await this.registerForAuthenticatedSession();
      }
    } catch (error) {
      logger.warn('Notification initialization failed', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async registerForAuthenticatedSession(): Promise<void> {
    try {
      if (!this.pushToken) {
        this.pushToken = await this.registerForPushNotificationsAsync();
      }
      if (this.pushToken) await this.registerTokenWithBackend(this.pushToken);
      this.registerPushTokenListener();
    } catch (error) {
      logger.warn('Push registration after sign-in failed', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private registerForegroundListener(): void {
    this.unsubscribeForeground?.();
    this.unsubscribeForeground = notifee.onForegroundEvent((event: Event) => {
      const data = event.detail.notification?.data;
      if (!data) return;
      if (event.type === EventType.PRESS || event.type === EventType.ACTION_PRESS) {
        if (event.detail.pressAction?.id === 'accept_call') {
          this.handleIncomingCallAction(data, 'accept');
          return;
        }
        if (event.detail.pressAction?.id === 'decline_call') {
          this.handleIncomingCallAction(data, 'decline');
          return;
        }
        this.handleNotificationResponse(data);
      } else if (event.type === EventType.DELIVERED) {
        this.handleNotificationReceived(data);
      }
    });
  }

  private registerBackgroundListener(): void {
    if (backgroundListenerRegistered) return;
    backgroundListenerRegistered = true;
    notifee.onBackgroundEvent(async (event: Event) => {
      const data = event.detail.notification?.data;
      if (!data) return;
      if (event.type === EventType.PRESS || event.type === EventType.ACTION_PRESS) {
        if (event.detail.pressAction?.id === 'accept_call') {
          this.handleIncomingCallAction(data, 'accept');
          return;
        }
        if (event.detail.pressAction?.id === 'decline_call') {
          this.handleIncomingCallAction(data, 'decline');
          return;
        }
        this.handleNotificationResponse(data);
      } else if (event.type === EventType.DELIVERED) {
        this.handleNotificationReceived(data);
      }
    });
  }

  /**
   * Requests notification permission and returns the device push token.
   *
   * The token itself comes from pushTokenProvider.getPushToken(), the one
   * place that needs native FCM/APNs credentials (audit C5). It returns
   * null until those exist; a real token is registered with the backend by
   * the caller.
   */
  private async registerForPushNotificationsAsync(): Promise<string | null> {
    const settings = await notifee.requestPermission();
    const authorized =
      settings.authorizationStatus === AuthorizationStatus.AUTHORIZED ||
      settings.authorizationStatus === AuthorizationStatus.PROVISIONAL;
    if (!authorized) return null;

    return getPushToken();
  }

  private async registerTokenWithBackend(token: string): Promise<void> {
    try {
      await apiClient.post(ENDPOINTS.NOTIFICATIONS.REGISTER, {
        token,
        platform: Platform.OS,
        deviceId: await this.getDeviceId(),
      });
    } catch (error) {
      logger.warn('Push token registration failed', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private registerPushTokenListener(): void {
    if (
      this.unsubscribeTokenRefresh ||
      this.unsubscribeMessage ||
      this.unsubscribeOpenedApp
    )
      return;
    try {
      const messaging = getFirebaseMessaging();
      this.unsubscribeTokenRefresh = messaging().onTokenRefresh(async (token: string) => {
        this.pushToken = token;
        await this.registerTokenWithBackend(token);
      });
      this.unsubscribeMessage = messaging().onMessage(async (remoteMessage: any) => {
        const data = remoteMessage?.data;
        const type = String(data?.type ?? '');
        if (type === 'incoming_call' || type === 'call') {
          await this.displayIncomingCallNotification(data);
          return;
        }
        await this.displayForegroundNotification(remoteMessage);
      });
      // Taps on notifications the *system* rendered while the app was in
      // the background never reach notifee — route them here instead.
      this.unsubscribeOpenedApp = messaging().onNotificationOpenedApp(
        (remoteMessage: any) => {
          const data = remoteMessage?.data;
          if (!data) return;
          this.handleNotificationResponse(data);
        },
      );
    } catch (error) {
      logger.warn('Push message listeners could not be registered', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * FCM does not surface the notification payload while the app is in the
   * foreground (only the data payload arrives), so messages/matches/likes
   * would be dropped — render them client-side through notifee instead.
   * The incoming-call path is handled separately above.
   */
  private async displayForegroundNotification(remoteMessage: any): Promise<void> {
    const data: NotificationData = remoteMessage?.data ?? {};
    const type = String(data.type ?? '');
    const config = this.getForegroundDisplayConfig(type, data);
    // Unknown/missing types are ignored silently.
    if (!config) return;

    // Collapse repeated pushes per conversation so a burst of messages in
    // the same thread updates one notification instead of stacking.
    const conversationId = data.conversationId ? String(data.conversationId) : '';
    const stableId = String(remoteMessage?.messageId ?? data.notificationId ?? '');
    const id = conversationId ? `${type}:${conversationId}` : stableId || randomUUID();

    await notifee.displayNotification({
      id,
      title: String(remoteMessage?.notification?.title ?? '') || config.title,
      body: String(remoteMessage?.notification?.body ?? '') || config.body,
      data,
      android: {
        channelId: config.channelId,
        smallIcon: 'ic_notification',
        sound: 'default',
        // No `visibility: 'public'` — keep content private on the lock screen.
        pressAction: { id: 'default' },
      },
    });
  }

  /**
   * Maps a push `type` to its Android channel (created in
   * setupAndroidChannels()) plus a fallback title/body for when the FCM
   * notification payload is missing. Returns null for unknown types.
   */
  private getForegroundDisplayConfig(
    type: string,
    data: NotificationData,
  ): { channelId: string; title: string; body: string } | null {
    switch (type) {
      case 'message':
      case 'new_message':
        return {
          channelId: 'messages',
          title: String(data.senderName ?? '') || 'New message',
          body: String(data.body ?? data.preview ?? '') || 'You have a new message',
        };
      case 'match':
      case 'new_match':
        return { channelId: 'matches', title: 'New match', body: 'You have a new match' };
      case 'like':
      case 'new_like':
        return { channelId: 'matches', title: 'New like', body: 'Someone liked you' };
      case 'super_like':
        return {
          channelId: 'matches',
          title: 'Super like',
          body: 'Someone super liked you',
        };
      default:
        return null;
    }
  }

  private async displayIncomingCallNotification(data: NotificationData): Promise<void> {
    await notifee.displayNotification({
      id: String(data.callId ?? ''),
      title: 'Incoming Call',
      body: data.callType === 'video' ? 'Incoming video call' : 'Incoming voice call',
      data,
      android: {
        channelId: 'calls',
        smallIcon: 'ic_notification',
        importance: AndroidImportance.HIGH,
        category: AndroidCategory.CALL,
        visibility: AndroidVisibility.PUBLIC,
        ongoing: true,
        autoCancel: false,
        pressAction: { id: 'default' },
        actions: [
          { title: 'Accept', pressAction: { id: 'accept_call' } },
          { title: 'Decline', pressAction: { id: 'decline_call' } },
        ],
      },
    });
  }

  private async getDeviceId(): Promise<string> {
    if (this.deviceId) return this.deviceId;
    try {
      const existing = await secureStorage.get(DEVICE_ID_KEY);
      if (existing) {
        this.deviceId = existing;
        return existing;
      }
      const created = randomUUID();
      await secureStorage.set(DEVICE_ID_KEY, created);
      this.deviceId = created;
      return created;
    } catch {
      this.deviceId = randomUUID();
      return this.deviceId;
    }
  }

  private async setupAndroidChannels(): Promise<void> {
    await notifee.createChannels([
      {
        id: 'messages',
        name: 'Messages',
        importance: AndroidImportance.HIGH,
        vibrationPattern: [1, 250, 250, 250],
        lightColor: '#FF6B6B',
      },
      {
        id: 'calls',
        name: 'Calls',
        importance: AndroidImportance.HIGH,
        vibrationPattern: [1, 1000],
      },
      {
        id: 'matches',
        name: 'Matches',
        importance: AndroidImportance.DEFAULT,
      },
    ]);
  }

  private handleNotificationReceived = (data: NotificationData): void => {
    // The backend's type is 'new_message'; 'message' is the local union's
    // spelling. Accept both (audit C5 #3).
    const type = String(data.type ?? '');
    if ((type === 'message' || type === 'new_message') && data.conversationId) {
      useAppStore.getState().incrementUnread(String(data.conversationId));
    }
  };

  private handleNotificationResponse = (data: NotificationData): void => {
    if (!data) return;
    if (!this.navigationCallback) {
      // Navigation is not up yet (cold start) — remember the tap.
      this.pendingNavigationData = data;
      return;
    }
    this.dispatchNavigation(data);
  };

  private handleIncomingCallAction(
    data: NotificationData,
    action: 'accept' | 'decline',
  ): void {
    const callId = String(data.callId ?? '');
    if (!callId) return;
    const socketManager = SocketManager.getInstance();
    if (action === 'decline') {
      socketManager.rejectCall(callId, 'declined');
      socketManager.getCallHandler().clearPendingCall(callId, 'rejected');
      void notifee.cancelNotification(callId);
      return;
    }

    socketManager.getCallHandler().prepareIncomingCall({
      callId,
      callerId: String(data.callerId ?? ''),
      conversationId: data.conversationId ? String(data.conversationId) : undefined,
      callType: data.callType === 'video' ? 'video' : 'audio',
    });
  }

  /**
   * Routes a tapped notification to a real screen name (the historical
   * 'Chat'/'Likes' names do not exist — audit C5 #3). The backend pushes
   * the long type names ('new_message', 'new_match', 'new_like',
   * 'incoming_call'); the short ones are the local union's spellings, so
   * both are accepted.
   */
  private dispatchNavigation = (data: NotificationData): void => {
    const callback = this.navigationCallback;
    if (!callback) return;

    switch (String(data.type ?? '')) {
      case 'message':
      case 'new_message':
        callback('Conversation', {
          conversationId: data.conversationId,
          // The sender is the other participant of the thread.
          otherUserId: data.senderId,
        });
        break;
      case 'match':
      case 'new_match':
        callback('Matches');
        break;
      case 'call':
      case 'incoming_call':
        SocketManager.getInstance().getCallHandler().prepareIncomingCall({
          callId: String(data.callId ?? ''),
          callerId: String(data.callerId ?? ''),
          conversationId: data.conversationId ? String(data.conversationId) : undefined,
          callType: data.callType === 'video' ? 'video' : 'audio',
        });
        callback('IncomingCall', {
          callId: data.callId,
          callerId: data.callerId,
          callerName: data.callerName,
          callType: data.callType === 'video' ? 'video' : 'audio',
          conversationId: data.conversationId,
        });
        break;
      case 'like':
      case 'new_like':
      case 'super_like':
        callback('LikesYou');
        break;
      default:
        callback('Main');
    }
  };

  async setBadgeCount(count: number): Promise<void> {
    await notifee.setBadgeCount(count);
  }

  async unregisterPushToken(accessToken?: string | null): Promise<void> {
    const token = this.pushToken;
    if (!token) return;
    try {
      await apiClient.delete(ENDPOINTS.NOTIFICATIONS.UNREGISTER(token), {
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
      });
    } catch (error) {
      logger.warn('Push token revocation failed during logout', {
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.pushToken = null;
    }
  }

  async logout(accessToken?: string | null): Promise<void> {
    this.unsubscribeForeground?.();
    this.unsubscribeForeground = null;
    this.unsubscribeTokenRefresh?.();
    this.unsubscribeTokenRefresh = null;
    this.unsubscribeMessage?.();
    this.unsubscribeMessage = null;
    this.unsubscribeOpenedApp?.();
    this.unsubscribeOpenedApp = null;
    this.pendingNavigationData = null;
    await Promise.all([
      this.unregisterPushToken(accessToken),
      notifee.cancelAllNotifications(),
    ]);
  }

  destroy(): void {
    this.unsubscribeForeground?.();
    this.unsubscribeForeground = null;
    this.unsubscribeTokenRefresh?.();
    this.unsubscribeTokenRefresh = null;
    this.unsubscribeMessage?.();
    this.unsubscribeMessage = null;
    this.unsubscribeOpenedApp?.();
    this.unsubscribeOpenedApp = null;
  }
}
