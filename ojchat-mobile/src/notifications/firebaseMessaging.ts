type FirebaseMessaging = typeof import('@react-native-firebase/messaging').default;

export function getFirebaseMessaging(): FirebaseMessaging {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const messagingModule: unknown = require('@react-native-firebase/messaging');
  const messaging =
    typeof messagingModule === 'function'
      ? messagingModule
      : typeof messagingModule === 'object' && messagingModule !== null
        ? Reflect.get(messagingModule, 'default')
        : undefined;

  if (typeof messaging !== 'function') {
    throw new TypeError('Firebase Messaging does not expose a callable default export');
  }

  return messaging as FirebaseMessaging;
}
