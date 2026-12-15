// Must be the very first import: installs global `crypto.getRandomValues` /
// `crypto.randomUUID`, which the crypto layer and @stablelib rely on.
import 'react-native-get-random-values';

import { AppRegistry } from 'react-native';
import notifee, {
  AndroidCategory,
  AndroidImportance,
  AndroidVisibility,
} from '@notifee/react-native';
import { getFirebaseMessaging } from './src/notifications/firebaseMessaging';
import App from './src/app/App';

try {
  const messaging = getFirebaseMessaging();
  messaging().setBackgroundMessageHandler(async (remoteMessage: any) => {
    const data = remoteMessage?.data;
    if (String(data?.type ?? '') !== 'incoming_call') return;

    await notifee.displayNotification({
      id: String(data.callId ?? ''),
      title: 'Incoming Call',
      body: data.callType === 'video' ? 'Incoming video call' : 'Incoming voice call',
      data,
      android: {
        smallIcon: 'ic_notification',
        channelId: 'calls',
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
  });
} catch {
  // Firebase messaging is optional until native credentials are configured.
}

AppRegistry.registerComponent('OjchatApp', () => App);
