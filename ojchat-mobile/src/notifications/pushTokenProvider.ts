/**
 * Device push-token provider — the single activation point for remote push
 * (audit C5).
 *
 * Tries `@react-native-firebase/messaging` first. When the native module is
 * installed and FCM/APNs credentials exist, this returns a real device token
 * that NotificationManager.registerTokenWithBackend() sends to the backend.
 * Until then it returns null and only local (notifee) notifications are
 * delivered.
 *
 * To activate remote push end to end:
 *  1. npm i @react-native-firebase/app @react-native-firebase/messaging
 *     (plus `npx pod-install` for iOS).
 *  2. Android: apply the google-services Gradle plugin and drop
 *     google-services.json into android/app/.
 *  3. iOS: enable the Push Notifications capability (aps-environment
 *     entitlement); UIBackgroundModes remote-notification is already set
 *     in Info.plist. Upload the APNs key to the backend.
 *  4. getPushToken() below calls messaging().getToken() — no further code
 *     change is needed once the native module is present.
 *  5. Backend: implement NotificationsService.sendPushToUser (currently a
 *     logging-only stub) with the FCM HTTP v1 API / APNs.
 *
 * Everything else — permission prompt, Android channels, token
 * registration with the backend, tap routing — is already wired and works
 * the moment this function returns a token.
 */
export async function getPushToken(): Promise<string | null> {
  // Lazy import so the app starts even when @react-native-firebase/messaging
  // is not yet installed / linked (credentials pending).
  let messaging: any;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    messaging = require('@react-native-firebase/messaging');
  } catch {
    return null;
  }
  try {
    return await messaging().getToken();
  } catch {
    return null;
  }
}

export async function getInitialPushMessage(): Promise<Record<string, any> | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const messaging = require('@react-native-firebase/messaging');
    const message = await messaging().getInitialNotification();
    return message?.data ? message.data : null;
  } catch {
    return null;
  }
}
