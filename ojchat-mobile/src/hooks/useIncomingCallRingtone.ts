import { useCallback, useRef } from 'react';
import { AppState, AppStateStatus, Platform } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import AudioRecorderPlayer from 'react-native-audio-recorder-player';
import RNFS from 'react-native-fs';
import { IncomingCallRingtone } from '../services/audio/IncomingCallRingtone';

function getRingtoneUri(): string {
  if (Platform.OS === 'ios') {
    return `file://${RNFS.MainBundlePath}/ojchat_ringtone.wav`;
  }
  return 'android.resource://com.ojchat.app/raw/ojchat_ringtone';
}

export function useIncomingCallRingtone(enabled: boolean): void {
  const ringtoneRef = useRef<IncomingCallRingtone | null>(null);
  if (ringtoneRef.current === null) {
    ringtoneRef.current = new IncomingCallRingtone(
      new AudioRecorderPlayer(),
      getRingtoneUri(),
    );
  }
  const ringtone = ringtoneRef.current;

  useFocusEffect(
    useCallback(() => {
      const updatePlayback = (state: AppStateStatus) => {
        if (enabled && state === 'active') {
          void ringtone.start();
        } else {
          void ringtone.stop();
        }
      };

      updatePlayback(AppState.currentState);
      const subscription = AppState.addEventListener('change', updatePlayback);

      return () => {
        subscription.remove();
        void ringtone.stop();
      };
    }, [enabled, ringtone]),
  );
}
