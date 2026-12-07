import { PlayBackType } from 'react-native-audio-recorder-player';
import { logger } from '../../utils/logger';

interface AudioPlayer {
  addPlayBackListener(callback: (event: PlayBackType) => void): void;
  removePlayBackListener(): void;
  startPlayer(path?: string, httpHeaders?: Record<string, string>): Promise<string>;
  stopPlayer(): Promise<string>;
  setVolume(volume: number): Promise<string>;
}

export class IncomingCallRingtone {
  private requested = false;
  private playing = false;
  private generation = 0;
  private startTask: Promise<void> | null = null;
  private stopTask: Promise<void> | null = null;

  constructor(
    private readonly player: AudioPlayer,
    private readonly sourceUri: string,
  ) {}

  start(): Promise<void> {
    this.requested = true;
    return this.play(this.generation);
  }

  async stop(): Promise<void> {
    this.requested = false;
    this.generation += 1;
    this.player.removePlayBackListener();

    if (this.startTask) await this.startTask;
    if (!this.playing) {
      if (this.stopTask) await this.stopTask;
      return;
    }

    this.playing = false;
    const task = this.stopPlayer();
    this.stopTask = task;
    try {
      await task;
    } finally {
      if (this.stopTask === task) this.stopTask = null;
    }
  }

  private async play(generation: number): Promise<void> {
    if (this.stopTask) await this.stopTask;
    if (!this.requested || this.playing) return;
    if (this.startTask) {
      await this.startTask;
      if (this.requested && !this.playing) {
        await this.play(this.generation);
      }
      return;
    }

    const task = this.startPlayback(generation);
    this.startTask = task;
    try {
      await task;
    } finally {
      if (this.startTask === task) this.startTask = null;
      if (this.requested && !this.playing) {
        void this.play(this.generation);
      }
    }
  }

  private async startPlayback(generation: number): Promise<void> {
    this.player.removePlayBackListener();
    this.player.addPlayBackListener((event) => {
      if (!event.isFinished || !this.requested || generation !== this.generation) return;
      this.playing = false;
      this.player.removePlayBackListener();
      void this.play(this.generation);
    });

    try {
      await this.player.startPlayer(this.sourceUri, {});
      this.playing = true;
      if (!this.requested || generation !== this.generation) {
        this.playing = false;
        await this.stopPlayer();
        return;
      }
      await this.player.setVolume(0.65);
    } catch (error) {
      if (generation === this.generation) this.requested = false;
      this.playing = false;
      this.player.removePlayBackListener();
      logger.warn('Failed to play incoming call ringtone', {
        message: error instanceof Error ? error.message : String(error),
      });
      await this.stopPlayer();
    }
  }

  private async stopPlayer(): Promise<void> {
    try {
      await this.player.stopPlayer();
    } catch (error) {
      logger.warn('Failed to stop incoming call ringtone', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
