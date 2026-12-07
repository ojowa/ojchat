import React, { useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';

import { Button } from '../../components/common/Button';
import { Input } from '../../components/common/Input';
import type { AuthStackParamList } from '../../navigation/types';
import { authApi } from '../../services/api/authApi';
import { colors } from '../../theme/colors';
import { spacing } from '../../theme/spacing';
import { typography } from '../../theme/typography';
import { isValidPassword, PASSWORD_POLICY_MESSAGE } from '../../utils/validators';

type Props = NativeStackScreenProps<AuthStackParamList, 'NewPassword'>;

export const NewPasswordScreen: React.FC<Props> = ({ navigation, route }) => {
  const { resetToken } = route.params;
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async () => {
    if (!isValidPassword(password)) {
      Alert.alert('Invalid password', PASSWORD_POLICY_MESSAGE);
      return;
    }
    if (password !== confirmPassword) {
      Alert.alert('Passwords do not match', 'Enter the same password in both fields.');
      return;
    }

    setLoading(true);
    try {
      await authApi.resetPassword(resetToken, password);
      Alert.alert('Password updated', 'You can now sign in with your new password.', [
        {
          text: 'Go to Login',
          onPress: () => navigation.reset({ index: 0, routes: [{ name: 'Login' }] }),
        },
      ]);
    } catch (error: any) {
      Alert.alert(
        'Unable to reset password',
        error.response?.data?.error?.message ||
          error.response?.data?.message ||
          'This reset code may have expired. Request a new one and try again.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView
        style={styles.safeArea}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <View>
            <Text style={styles.title}>Create a New Password</Text>
            <Text style={styles.subtitle}>{PASSWORD_POLICY_MESSAGE}</Text>
            <Input
              label="New password"
              placeholder="Enter new password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              maxLength={128}
              textContentType="password"
              autoComplete="password"
              returnKeyType="next"
            />
            <Input
              label="Confirm password"
              placeholder="Enter password again"
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              secureTextEntry
              maxLength={128}
              textContentType="password"
              autoComplete="password"
              returnKeyType="done"
              onSubmitEditing={handleSubmit}
            />
            <Button title="Update Password" onPress={handleSubmit} loading={loading} />
            <Button
              title="Back to Login"
              variant="ghost"
              onPress={() => navigation.navigate('Login')}
            />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.white },
  container: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: spacing.xl,
  },
  title: { ...typography.h1, marginBottom: spacing.xs },
  subtitle: { ...typography.body, color: colors.textSecondary, marginBottom: spacing.xl },
});
