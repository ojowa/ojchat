import { PlayBackType } from 'react-native-audio-recorder-player';
import { IncomingCallRingtone } from './IncomingCallRingtone';

describe('IncomingCallRingtone', () => {
  it('plays at a controlled volume, loops, and stops without restarting', async () => {
    const listenerRef: { current: ((event: PlayBackType) => void) | null } = { current: null };
    const player = {
      addPlayBackListener: jest.fn((listener: (event: PlayBackType) => void) => {
        listenerRef.current = listener;
      }),
      removePlayBackListener: jest.fn(() => {
        listenerRef.current = null;
      }),
      startPlayer: jest.fn().mockResolvedValue('ringtone'),
      stopPlayer: jest.fn().mockResolvedValue('stopped'),
      setVolume: jest.fn().mockResolvedValue('volume'),
    };
    const ringtone = new IncomingCallRingtone(player, 'file:///ringtone.wav');

    await ringtone.start();

    expect(player.startPlayer).toHaveBeenCalledWith('file:///ringtone.wav', {});
    expect(player.setVolume).toHaveBeenCalledWith(0.65);

    const finishedListener = listenerRef.current;
    if (finishedListener) {
      finishedListener({ currentPosition: 2000, duration: 2000, isFinished: true });
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(player.startPlayer).toHaveBeenCalledTimes(2);

    await ringtone.stop();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (finishedListener) {
      finishedListener({ currentPosition: 2000, duration: 2000, isFinished: true });
    }

    expect(player.stopPlayer).toHaveBeenCalledTimes(1);
    expect(player.startPlayer).toHaveBeenCalledTimes(2);

    await ringtone.start();
    expect(player.startPlayer).toHaveBeenCalledTimes(3);
    await ringtone.stop();
  });
});
