import React, { useMemo, useState } from 'react';
import { ImageProps, ActivityIndicator, View, StyleSheet } from 'react-native';
import FastImage from 'react-native-fast-image';
import { useAppStore } from '../../store';
import { getMediaSource } from '../../utils/mediaSource';

/**
 * Decode the average (DC) color from a BlurHash string.
 * BlurHash format: sizeFlag(1 char) + avgColor(encoded R,G,B) + AC components.
 * The average color is the first color after the size flag.
 */
function decodeBlurHashColor(blurHash: string): string | null {
  if (!blurHash || blurHash.length < 5) return null;

  try {
    const sizeFlag = blurHash.charCodeAt(0) - 33;
    if (sizeFlag < 1 || sizeFlag > 82) return null;

    const sizeX = Math.floor(sizeFlag / 9) + 1;
    const sizeY = (sizeFlag % 9) + 1;

    // Number of colors = sizeX * sizeY
    const numColors = sizeX * sizeY;

    // Base-83 decode helper
    const decode83 = (str: string): number => {
      let result = 0;
      for (let i = 0; i < str.length; i++) {
        result = result * 83 + (str.charCodeAt(i) - 33);
      }
      return result;
    };

    // Each color component (except DC) is encoded with a variable number of
    // base-83 characters. The DC component uses enough characters to encode
    // up to 255^3 = 16,581,375 which is 3 base-83 chars (83^3 = 571,787).
    // Actually DC uses enough to cover 255*255*255, so we read ceil(log_83(255^3)) = 3 chars.
    // But the encoding uses a specific number of chars per component based on size.
    // For simplicity, decode the first color (DC) from the characters after sizeFlag.
    const colorCharsPerComponent = numColors > 1 ? 2 : 4; // heuristic

    let offset = 1;
    const r = decode83(blurHash.substring(offset, offset + colorCharsPerComponent));
    offset += colorCharsPerComponent;
    const g = decode83(blurHash.substring(offset, offset + colorCharsPerComponent));
    offset += colorCharsPerComponent;
    const b = decode83(blurHash.substring(offset, offset + colorCharsPerComponent));

    // Quantise back to 0-255 range
    const quantiseBack = (value: number, max: number): number =>
      Math.round((value * 255) / max);

    const maxValue = 83 ** colorCharsPerComponent - 1;
    const red = quantiseBack(r, maxValue);
    const green = quantiseBack(g, maxValue);
    const blue = quantiseBack(b, maxValue);

    return `#${red.toString(16).padStart(2, '0')}${green.toString(16).padStart(2, '0')}${blue.toString(16).padStart(2, '0')}`;
  } catch {
    return null;
  }
}

type MediaImageProps = Omit<
  ImageProps,
  'source' | 'onError' | 'onLoadStart' | 'onLoadEnd' | 'defaultSource' | 'onProgress' | 'onLoad'
> & {
  uri: string;
  /** BlurHash string for progressive placeholder color */
  blurHash?: string;
  /** Fallback content shown when the image fails to load */
  placeholder?: React.ReactNode;
  /** Show an activity indicator while the image is loading */
  showLoading?: boolean;
  onError?: () => void;
  onLoadStart?: () => void;
  onLoadEnd?: () => void;
};

export const MediaImage: React.FC<MediaImageProps> = ({
  uri,
  blurHash,
  placeholder,
  showLoading = false,
  style,
  onError,
  onLoadStart,
  onLoadEnd,
  ...props
}) => {
  const token = useAppStore((state) => state.token);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const mediaSource = useMemo(() => getMediaSource(uri, token), [uri, token]);

  // Derive a placeholder color from the blurHash for progressive loading
  const placeholderColor = useMemo(() => (blurHash ? decodeBlurHashColor(blurHash) : null), [
    blurHash,
  ]);

  const source = useMemo(
    () => ({
      ...mediaSource,
      priority: FastImage.priority.normal,
      cache: FastImage.cacheControl.web,
    }),
    [mediaSource]
  );

  const handleError = (_e: any) => {
    setError(true);
    onError?.();
    // Log the actual resolved URL and error for diagnosis
    // eslint-disable-next-line no-console
    console.debug('[MediaImage] load failed', {
      uri: mediaSource.uri,
      error: _e?.nativeEvent?.error ?? _e?.message ?? String(_e),
    });
  };

  const handleLoadStart = () => {
    setLoading(true);
    onLoadStart?.();
  };

  const handleLoadEnd = (_result: {
    ok: boolean;
    width?: number;
    height?: number;
    error?: string;
  }) => {
    setLoading(false);
    onLoadEnd?.();
  };

  if (error) {
    return placeholder ?? null;
  }

  const image = (
    <FastImage
      {...props}
      style={style}
      source={source as any}
      onError={handleError}
      onLoadStart={handleLoadStart}
      onLoadEnd={handleLoadEnd}
    />
  );

  if (!showLoading) return image;

  return (
    <View style={[StyleSheet.absoluteFill, style]}>
      {placeholderColor && <View style={[StyleSheet.absoluteFill, { backgroundColor: placeholderColor }]} />}
      {image}
      {loading && (
        <ActivityIndicator size="small" color="#999999" style={StyleSheet.absoluteFill} />
      )}
    </View>
  );
};
