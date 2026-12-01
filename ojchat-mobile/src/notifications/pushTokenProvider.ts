/**
 * Device push-token provider — the single activation point for remote push
 * (audit C5).
 *
 * The backend already accepts tokens (POST /notifications/register, called
 * by NotificationManager.registerTokenWithBackend) but cannot deliver a
 * push until this returns a real token. FCM/APNs credentials are
 * deliberately not in the repo, so this returns null and only local
 * (notifee) notifications are delivered.
 *
 * To activate remote push:
 *  1. npm i @react-native-firebase/app @react-native-firebase/messaging
 *     (plus `npx pod-install` for iOS).
 *  2. Android: apply the google-services Gradle plugin and drop
 *     google-services.json into android/app/.
 *  3. iOS: enable the Push Notifications capability (aps-environment
 *     entitlement); UIBackgroundModes remote-notification is already set
 *     in Info.plist. Upload the APNs key to the backend.
 *  4. Replace the body of getPushToken() with:
 *        import messaging from '@react-native-firebase/messaging';
 *        return await messaging().getToken();
 *  5. Backend: implement NotificationsService.sendPushToUser (currently a
 *     logging-only stub) with the FCM HTTP v1 API / APNs.
 *
 * Everything else — permission prompt, Android channels, token
 * registration with the backend, tap routing — is already wired and works
 * the moment this function returns a token.
 */
export async function getPushToken(): Promise<string | null> {
  return null;
}
