import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';

import { Button } from '../../components/common/Button';
import type { AuthStackParamList } from '../../navigation/types';
import { authApi } from '../../services/api/authApi';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing } from '../../theme/spacing';
import { borderRadius } from '../../theme/borderRadius';

type Props = NativeStackScreenProps<AuthStackParamList, 'ResetPasswordOtp'>;

// Must cover the backend's PASSWORD_RESET_COOLDOWN_MS (2 min) measured from
// the original send, so a resend tapped as soon as it unlocks always goes out
// instead of being silently dropped by the cooldown.
const RESEND_COOLDOWN_SECONDS = 120;

const formatCountdown = (totalSeconds: number) => {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
};

export const ResetPasswordOtpScreen: React.FC<Props> = ({ navigation, route }) => {
  const { email } = route.params;
  const [otp, setOtp] = useState(['', '', '', '', '', '']);
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(RESEND_COOLDOWN_SECONDS);
  const inputRefs = useRef<Array<TextInput | null>>([]);

  useEffect(() => {
    if (secondsLeft <= 0) return;
    const timer = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [secondsLeft]);

  const handleVerify = async () => {
    const code = otp.join('');
    if (code.length !== 6) {
      setError('Enter the complete 6-digit code.');
      return;
    }
    setLoading(true);
    setError('');
    setNotice('');
    try {
      // apiClient unwraps { success, data }, so this is the inner payload.
      const res: any = await authApi.verifyOtp(email, code, 'password_reset');
      if (res?.verified && res.resetToken) {
        navigation.navigate('NewPassword', { resetToken: res.resetToken });
      } else {
        setError('Verification failed. Please try again.');
      }
    } catch (err: any) {
      setError(
        err.response?.data?.error?.message || err.response?.data?.message || 'Verification failed',
      );
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    setResending(true);
    setError('');
    setNotice('');
    try {
      await authApi.forgotPassword(email);
      setSecondsLeft(RESEND_COOLDOWN_SECONDS);
      setNotice('A new code has been sent to your email.');
    } catch (err: any) {
      setError(
        err.response?.data?.error?.message ||
          err.response?.data?.message ||
          'Could not resend code',
      );
    } finally {
      setResending(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView
        style={styles.safeArea}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <Text style={styles.title}>Enter Reset Code</Text>
          <Text style={styles.subtitle}>
            Enter the 6-digit code sent to {email}. It expires in 10 minutes.
          </Text>
          <View style={styles.otpContainer}>
            {otp.map((digit, index) => (
              <TextInput
                key={index}
                ref={(ref) => {
                  inputRefs.current[index] = ref;
                }}
                style={styles.otpInput}
                value={digit}
                onChangeText={(text) => {
                  const cleaned = text.replace(/\D/g, '');
                  if (cleaned.length > 1) {
                    const digits = cleaned.slice(0, 6).split('');
                    const newOtp = [...otp];
                    digits.forEach((digitValue, digitIndex) => {
                      if (index + digitIndex < 6) newOtp[index + digitIndex] = digitValue;
                    });
                    setOtp(newOtp);
                    inputRefs.current[Math.min(index + digits.length, 5)]?.focus();
                  } else {
                    const newOtp = [...otp];
                    newOtp[index] = cleaned.slice(-1);
                    setOtp(newOtp);
                    if (cleaned && index < 5) inputRefs.current[index + 1]?.focus();
                  }
                  setError('');
                }}
                keyboardType="number-pad"
                maxLength={6}
                textContentType="oneTimeCode"
                selectTextOnFocus
                accessibilityLabel={`Digit ${index + 1} of reset code`}
                maxFontSizeMultiplier={1.5}
              />
            ))}
          </View>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {notice ? <Text style={styles.notice}>{notice}</Text> : null}
          <Button
            title="Verify Code"
            onPress={handleVerify}
            loading={loading}
            disabled={otp.join('').length !== 6}
          />
          <Button
            title={
              secondsLeft > 0
                ? `Resend Code (${formatCountdown(secondsLeft)})`
                : resending
                  ? 'Sending…'
                  : 'Resend Code'
            }
            variant="ghost"
            onPress={handleResend}
            disabled={resending || secondsLeft > 0}
          />
          <Button
            title="Back to Login"
            variant="ghost"
            onPress={() => navigation.navigate('Login')}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.white },
  container: {
    flexGrow: 1,
    backgroundColor: colors.white,
    padding: spacing.xl,
    justifyContent: 'center',
  },
  title: { ...typography.h1, textAlign: 'center', marginBottom: spacing.xs },
  subtitle: {
    ...typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.xl,
  },
  otpContainer: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  otpInput: {
    flex: 1,
    maxWidth: 56,
    minHeight: 56,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.md,
    textAlign: 'center',
    ...typography.h2,
  },
  error: {
    ...typography.caption,
    color: colors.error,
    textAlign: 'center',
    marginBottom: spacing.md,
  },
  notice: {
    ...typography.caption,
    color: colors.success,
    textAlign: 'center',
    marginBottom: spacing.md,
  },
});
