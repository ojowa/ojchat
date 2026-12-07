import React, { useState, useRef, useEffect } from 'react';
import {
  Alert,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Animated,
  Easing,
  Platform,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import AudioRecorderPlayer, { PlayBackType } from 'react-native-audio-recorder-player';
import RNFS from 'react-native-fs';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing } from '../../theme/spacing';
import { borderRadius } from '../../theme/borderRadius';
import { useAppStore } from '../../store';
import { getMediaSource } from '../../utils/mediaSource';
import { logger } from '../../utils/logger';
import { randomUUID } from '../../services/crypto/aesCrypto';

interface VoiceMessageProps {
  url: string;
  duration?: number;
  isOwn: boolean;
}

const WAVEFORM_BARS = 28;

function getAudioExtension(uri: string): string {
  const path = uri.split(/[?#]/, 1)[0];
  return path.match(/\.(m4a|mp4|mp3|aac|wav|ogg|3gp)$/i)?.[1] || 'm4a';
}

export const VoiceMessage: React.FC<VoiceMessageProps> = ({ url, duration, isOwn }) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [position, setPosition] = useState(0);
  const [totalDuration, setTotalDuration] = useState((duration || 0) * 1000);
  const player = useRef(new AudioRecorderPlayer()).current;
  const downloadedAudioPath = useRef<string | null>(null);
  const token = useAppStore((state) => state.token);
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const waveformAnims = useRef(
    Array.from({ length: WAVEFORM_BARS }, () => new Animated.Value(0.3)),
  ).current;

  useEffect(() => {
    return () => {
      player.removePlayBackListener();
      player
        .stopPlayer()
        .catch(() => {})
        .finally(() => {
          void removeDownloadedAudio();
        });
    };
  }, []);

  const removeDownloadedAudio = async () => {
    const path = downloadedAudioPath.current;
    downloadedAudioPath.current = null;
    if (!path) return;
    try {
      if (await RNFS.exists(path)) await RNFS.unlink(path);
    } catch (err) {
      logger.warn('Failed to remove cached voice message', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  useEffect(() => {
    if (isPlaying) {
      Animated.loop(
        Animated.sequence(
          waveformAnims.map((anim) =>
            Animated.timing(anim, {
              toValue: 0.3 + Math.random() * 0.7,
              duration: 150 + Math.random() * 200,
              easing: Easing.ease,
              useNativeDriver: false,
            }),
          ),
        ),
      ).start();
    } else {
      waveformAnims.forEach((anim) => {
        Animated.timing(anim, {
          toValue: 0.3,
          duration: 200,
          useNativeDriver: false,
        }).start();
      });
    }
  }, [isPlaying]);

  const onPlaybackStatusUpdate = (status: PlayBackType) => {
    setPosition(status.currentPosition);
    if (status.duration > 0) setTotalDuration(status.duration);
    if (status.isFinished) {
      setIsPlaying(false);
      setIsPaused(false);
      setPosition(0);
      player.removePlayBackListener();
    }
  };

  const loadAndPlay = async () => {
    if (isLoading) return;
    let stage: 'download' | 'prepare' = 'download';
    let statusCode: number | undefined;
    let bytesDownloaded: number | undefined;
    let responseContentType: string | undefined;
    try {
      if (isPlaying) {
        if (isPaused) {
          await player.resumePlayer();
          setIsPaused(false);
        } else {
          await player.pausePlayer();
          setIsPaused(true);
        }
        return;
      }

      setIsLoading(true);
      await player.stopPlayer().catch(() => {});
      const source = getMediaSource(url, token);
      let playbackUri = source.uri;
      if (/^https?:\/\//i.test(source.uri)) {
        await removeDownloadedAudio();
        const cacheDirectory = `${RNFS.CachesDirectoryPath}/ojchat-voice`;
        if (!(await RNFS.exists(cacheDirectory))) await RNFS.mkdir(cacheDirectory);
        const localPath = `${cacheDirectory}/${randomUUID()}.${getAudioExtension(source.uri)}`;
        downloadedAudioPath.current = localPath;
        const download = RNFS.downloadFile({
          fromUrl: source.uri,
          toFile: localPath,
          headers: source.headers,
          connectionTimeout: 15000,
          readTimeout: 60000,
          begin: (response) => {
            const contentTypeHeader = Object.keys(response.headers).find(
              (key) => key.toLowerCase() === 'content-type',
            );
            responseContentType = contentTypeHeader
              ? response.headers[contentTypeHeader]
              : undefined;
          },
        });
        const result = await download.promise;
        statusCode = result.statusCode;
        bytesDownloaded = result.bytesWritten;
        if (statusCode < 200 || statusCode >= 300) {
          throw new Error(`Audio download returned HTTP ${statusCode}`);
        }
        if (bytesDownloaded === 0) throw new Error('Audio download returned an empty file');
        if (
          responseContentType &&
          /^(text\/|application\/(json|html))/i.test(responseContentType)
        ) {
          throw new Error(`Audio endpoint returned ${responseContentType}`);
        }
        playbackUri = Platform.OS === 'ios' ? `file://${localPath}` : localPath;
      }

      stage = 'prepare';
      player.addPlayBackListener(onPlaybackStatusUpdate);
      await player.startPlayer(playbackUri);
      setIsPlaying(true);
      setIsPaused(false);
    } catch (err) {
      logger.error('Failed to play voice message', {
        stage,
        statusCode,
        bytesDownloaded,
        responseContentType,
        message: err instanceof Error ? err.message : String(err),
      });
      Alert.alert('Unable to play audio', 'Check your connection and try again.');
      await player.stopPlayer().catch(() => {});
      await removeDownloadedAudio();
      player.removePlayBackListener();
      setIsPlaying(false);
      setIsPaused(false);
    } finally {
      setIsLoading(false);
    }
  };

  const formatTime = (ms: number) => {
    const totalSec = Math.floor(ms / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}:${sec.toString().padStart(2, '0')}`;
  };

  const progress = totalDuration > 0 ? position / totalDuration : 0;

  return (
    <View style={[styles.container, isOwn ? styles.ownContainer : styles.otherContainer]}>
      <TouchableOpacity
        style={styles.playButton}
        onPress={loadAndPlay}
        activeOpacity={0.7}
        disabled={isLoading}
        accessibilityRole="button"
        accessibilityLabel={isLoading ? 'Loading audio' : isPlaying ? 'Pause audio' : 'Play audio'}
      >
        <Animated.View style={[styles.playIconContainer, { transform: [{ scale: pulseAnim }] }]}>
          <Ionicons
            name={isPlaying && !isPaused ? 'pause' : 'play'}
            size={18}
            color={isOwn ? colors.white : colors.primary}
          />
        </Animated.View>
      </TouchableOpacity>

      <View style={styles.waveformContainer}>
        <View style={styles.waveform}>
          {waveformAnims.map((anim, i) => {
            const barProgress = i / WAVEFORM_BARS;
            const isActive = barProgress <= progress;
            return (
              <Animated.View
                key={i}
                style={[
                  styles.waveformBar,
                  {
                    height: anim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [4, 18],
                    }),
                    backgroundColor: isActive
                      ? isOwn
                        ? colors.whiteOverlaySoft
                        : colors.primary
                      : isOwn
                        ? colors.whiteOverlayHeavy
                        : colors.gray300,
                  },
                ]}
              />
            );
          })}
        </View>
        <Text style={[styles.duration, isOwn ? styles.ownText : styles.otherText]}>
          {formatTime(position)} / {formatTime(totalDuration)}
        </Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 200,
    maxWidth: 260,
    gap: spacing.sm,
  },
  ownContainer: {},
  otherContainer: {},
  playButton: {
    width: 36,
    height: 36,
    borderRadius: borderRadius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playIconContainer: {
    width: 36,
    height: 36,
    borderRadius: borderRadius.full,
    backgroundColor: colors.whiteOverlayMedium,
    alignItems: 'center',
    justifyContent: 'center',
  },
  waveformContainer: {
    flex: 1,
  },
  waveform: {
    flexDirection: 'row',
    gap: 2,
    alignItems: 'center',
    height: 24,
  },
  waveformBar: {
    width: 3,
    borderRadius: borderRadius.xs,
    minHeight: 4,
  },
  duration: {
    ...typography.small,
    marginTop: 2,
  },
  ownText: { color: colors.whiteOverlaySoft },
  otherText: { color: colors.textSecondary },
});
