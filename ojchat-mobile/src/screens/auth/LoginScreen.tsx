import React, { useState, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Input } from '../../components/common/Input';
import { Button } from '../../components/common/Button';
import { useAuth } from '../../hooks/useAuth';
import { apiClient } from '../../services/api/apiClient';
import { getCachedApiUrl } from '../../lib/network';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing } from '../../theme/spacing';
import { logger } from '../../utils/logger';

interface LoginScreenProps {
  navigation: any;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ navigation }) => {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const { login, loading, error: authError, pending2FA } = useAuth();
  const [serverError, setServerError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const cooldownRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleLogin = async () => {
    logger.info('Sign-in button pressed', {
      hasIdentifier: Boolean(identifier.trim()),
      hasPassword: Boolean(password),
      cooldown,
    });
    if (!identifier || !password || cooldown > 0) return;
    setServerError(null);
    logger.info('Sign-in attempt started');
    try {
      const result = await login(identifier, password);
      logger.info('Sign-in request succeeded', {
        requires2FA: Boolean(result?.requires2fa),
        authenticated: Boolean(result?.user && result?.tokens),
      });
      if (result?.requires2fa) {
        navigation.navigate('TwoFactorVerify');
      } else if (result?.user && result?.tokens) {
        // RootNavigator switches to Main when isAuthenticated becomes true
      }
    } catch (err: any) {
      const requestId = err?.response?.data?.error?.requestId;
      logger.warn('Sign-in request failed', {
        code: err?.code,
        status: err?.response?.status,
        requestId,
        isAxiosError: Boolean(err?.isAxiosError),
        errorType: err instanceof Error ? err.name : typeof err,
        apiBaseURL: getCachedApiUrl() ?? apiClient.defaults.baseURL ?? null,
        message: err?.isAxiosError ? err.message : undefined,
      });
      const msg =
        err?.code === 'ECONNABORTED' || err?.code === 'ERR_NETWORK'
          ? `Cannot reach server at ${getCachedApiUrl() ?? 'the configured API'}. Check your WiFi.`
          : err?.response?.data?.message || err?.message || 'Login failed';
      setServerError(msg);
      setCooldown(5);
      if (cooldownRef.current) clearInterval(cooldownRef.current);
      cooldownRef.current = setInterval(() => {
        setCooldown((prev) => {
          if (prev <= 1) {
            if (cooldownRef.current) clearInterval(cooldownRef.current);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={styles.title}>Welcome Back</Text>
          <Text style={styles.subtitle}>Sign in to continue</Text>
          <Input
            label="Email or Phone"
            placeholder="Enter your email or phone"
            value={identifier}
            onChangeText={setIdentifier}
            keyboardType="email-address"
            autoCapitalize="none"
            textContentType="username"
            autoComplete="username"
            returnKeyType="next"
          />
          <Input
            label="Password"
            placeholder="Enter your password"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            textContentType="password"
            autoComplete="password"
            returnKeyType="go"
            onSubmitEditing={handleLogin}
          />
          {(authError || serverError) && (
            <Text style={styles.error}>
              {authError || serverError}
              {cooldown > 0 ? ` (${cooldown}s)` : ''}
            </Text>
          )}
          <Button
            title={cooldown > 0 ? `Try again in ${cooldown}s` : 'Sign In'}
            onPress={handleLogin}
            loading={loading}
            disabled={cooldown > 0}
            style={styles.button}
          />
          <TouchableOpacity onPress={() => navigation.navigate('ForgotPassword')}>
            <Text style={styles.forgot}>Forgot Password?</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => navigation.navigate('Register')}>
            <Text style={styles.link}>
              Don't have an account? <Text style={styles.linkBold}>Sign Up</Text>
            </Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.white },
  content: { flex: 1, justifyContent: 'center', padding: spacing.xl },
  title: { ...typography.h1, marginBottom: spacing.xs },
  subtitle: { ...typography.body, color: colors.textSecondary, marginBottom: spacing.xl },
  error: { ...typography.caption, color: colors.error, marginBottom: spacing.md },
  button: { marginTop: spacing.md },
  forgot: {
    ...typography.caption,
    color: colors.primary,
    textAlign: 'center',
    marginTop: spacing.md,
  },
  link: {
    ...typography.caption,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: spacing.lg,
  },
  linkBold: { color: colors.primary, fontWeight: '600' },
});
