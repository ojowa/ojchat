import React, { useMemo } from 'react';
import { Image, ImageProps } from 'react-native';
import { useAppStore } from '../../store';
import { getMediaSource } from '../../utils/mediaSource';

type MediaImageProps = Omit<ImageProps, 'source'> & { uri: string };

export const MediaImage: React.FC<MediaImageProps> = ({ uri, ...props }) => {
  const token = useAppStore((state) => state.token);
  const source = useMemo(() => getMediaSource(uri, token), [uri, token]);

  return <Image {...props} source={source} />;
};
