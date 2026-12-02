import notifee, {
  AndroidImportance,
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
import { getPushToken } from './pushTokenProvider';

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

      this.pushToken = await this.registerForPushNotificationsAsync();
      if (this.pushToken) await this.registerTokenWithBackend(this.pushToken);
    } catch (error: any) {
      // Silent failure — push notifications are non-critical
    }
  }

  private registerForegroundListener(): void {
    this.unsubscribeForeground?.();
    this.unsubscribeForeground = notifee.onForegroundEvent((event: Event) => {
      const data = event.detail.notification?.data;
      if (!data) return;
      if (event.type === EventType.PRESS || event.type === EventType.ACTION_PRESS) {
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
    } catch {
      // Token registration failure is non-critical
    }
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
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#FF6B6B',
      },
      {
        id: 'calls',
        name: 'Calls',
        importance: AndroidImportance.HIGH,
        vibrationPattern: [0, 1000],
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
        callback('IncomingCall', {
          callId: data.callId,
          callerId: data.callerId,
          callerName: data.callerName,
          callType: data.callType === 'video' ? 'video' : 'voice',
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

  destroy(): void {
    this.unsubscribeForeground?.();
    this.unsubscribeForeground = null;
  }
}
