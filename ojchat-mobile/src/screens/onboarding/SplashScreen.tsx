import { useNavigation } from '@react-navigation/native';
import React from 'react';
import { View, StyleSheet, StatusBar } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '../../components/common';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { colors } from '../../theme/colors';
import { spacing } from '../../theme/spacing';
import { typography } from '../../theme/typography';
import { borderRadius } from '../../theme/borderRadius';

const SplashScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();

  React.useEffect(() => {
    const timeout = setTimeout(() => navigation.replace('Welcome'), 800);
    return () => clearTimeout(timeout);
  }, [navigation]);

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={colors.primary} />
      <View style={styles.content}>
        <View style={styles.logoContainer}>
          <View style={styles.logoCircle}>
            <View style={styles.heart}>
              <View style={[styles.heartHalf, styles.heartLeft]} />
              <View style={[styles.heartHalf, styles.heartRight]} />
            </View>
          </View>
          <Text variant="h1" style={styles.logoText} maxFontSizeMultiplier={1.5}>
            OJChat
          </Text>
        </View>
        <Text variant="body" style={styles.tagline}>
          Find Your Connection
        </Text>
      </View>
      <View style={[styles.bottom, { bottom: Math.max(insets.bottom, spacing.xxl) }]}>
        <LoadingSpinner size="small" color={colors.white} />
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.primary,
    justifyContent: 'center',
    alignItems: 'center',
  },
  content: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  logoContainer: {
    alignItems: 'center',
  },
  logoCircle: {
    width: 100,
    height: 100,
    borderRadius: borderRadius.full,
    backgroundColor: colors.white,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  heart: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  heartHalf: {
    width: 20,
    height: 20,
    borderRadius: borderRadius.input,
    backgroundColor: colors.primary,
  },
  heartLeft: {
    transform: [{ rotate: '-45deg' }, { translateX: 4 }],
  },
  heartRight: {
    transform: [{ rotate: '45deg' }, { translateX: -4 }],
  },
  logoText: {
    color: colors.white,
    ...typography.displaySmall,
    fontWeight: '700',
  },
  tagline: {
    color: colors.white,
    marginTop: spacing.md,
    opacity: 0.9,
  },
  bottom: {
    position: 'absolute',
  },
});

export default SplashScreen;
