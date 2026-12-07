import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '../../components/common/Button';
import { Input } from '../../components/common/Input';
import { authApi } from '../../services/api/authApi';
import { colors } from '../../theme/colors';
import { spacing } from '../../theme/spacing';
import { typography } from '../../theme/typography';
import { isValidEmail, normalizeEmail } from '../../utils/validators';

interface ForgotPasswordProps {
  navigation: any;
}

export const ForgotPasswordScreen: React.FC<ForgotPasswordProps> = ({ navigation }) => {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [emailError, setEmailError] = useState('');

  const handleSubmit = async () => {
    const normalizedEmail = normalizeEmail(email);
    if (!normalizedEmail) {
      setEmailError('Email is required.');
      return;
    }
    if (!isValidEmail(normalizedEmail)) {
      setEmailError('Enter a valid email address.');
      return;
    }

    setEmail(normalizedEmail);
    setEmailError('');
    setLoading(true);
    try {
      await authApi.forgotPassword(normalizedEmail);
      setSent(true);
    } catch (error: any) {
      Alert.alert(
        'Error',
        error.response?.data?.error?.message ||
          error.response?.data?.message ||
          'Failed to send reset link. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  };

  if (sent) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <KeyboardAvoidingView
          style={styles.safeArea}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
            <Text style={styles.title}>Check Your Email</Text>
            <Text style={styles.subtitle}>We've sent a password reset link to {email}</Text>
            <Button title="Back to Login" onPress={() => navigation.goBack()} />
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.container}>
        <Text style={styles.title}>Forgot Password</Text>
        <Text style={styles.subtitle}>Enter your email to receive a reset link</Text>
        <Input
          label="Email"
          placeholder="Enter your email"
          value={email}
          onChangeText={(value) => {
            setEmail(value);
            if (emailError) setEmailError('');
          }}
          keyboardType="email-address"
          autoCapitalize="none"
          error={emailError}
        />
        <Button title="Send Reset Link" onPress={handleSubmit} loading={loading} />
        <Button title="Back to Login" variant="ghost" onPress={() => navigation.goBack()} />
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.white },
  container: {
    flex: 1,
    backgroundColor: colors.white,
    padding: spacing.xl,
    justifyContent: 'center',
  },
  title: { ...typography.h1, marginBottom: spacing.xs },
  subtitle: { ...typography.body, color: colors.textSecondary, marginBottom: spacing.xl },
});
