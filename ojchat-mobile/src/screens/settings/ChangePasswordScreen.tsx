import React, { useState } from 'react';
import { View, StyleSheet, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '../../components/common/Button';
import { Input } from '../../components/common/Input';
import { ENDPOINTS } from '../../constants/endpoints';
import { apiClient } from '../../services/api/apiClient';
import { colors } from '../../theme/colors';
import { spacing } from '../../theme/spacing';
import { isValidPassword, PASSWORD_POLICY_MESSAGE } from '../../utils/validators';

export default function ChangePasswordScreen({ navigation }: any) {
  const [current, setCurrent] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSave = async () => {
    if (!current || !newPass) return;
    if (!isValidPassword(newPass)) {
      Alert.alert('Error', PASSWORD_POLICY_MESSAGE);
      return;
    }
    if (newPass !== confirmPass) {
      Alert.alert('Error', 'Passwords do not match');
      return;
    }
    setLoading(true);
    try {
      await apiClient.post(ENDPOINTS.AUTH.PASSWORD_CHANGE, {
        currentPassword: current,
        newPassword: newPass,
      });
      Alert.alert('Success', 'Password changed');
      navigation.goBack();
    } catch (error: any) {
      Alert.alert(
        'Error',
        error.response?.data?.error?.message ||
          error.response?.data?.message ||
          'Failed to change password. Check your current password.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.container}>
        <Input
          label="Current Password"
          placeholder="Enter current password"
          value={current}
          onChangeText={setCurrent}
          secureTextEntry
        />
        <Input
          label="New Password"
          placeholder="Enter new password"
          value={newPass}
          onChangeText={setNewPass}
          secureTextEntry
          maxLength={128}
        />
        <Input
          label="Confirm New Password"
          placeholder="Confirm new password"
          value={confirmPass}
          onChangeText={setConfirmPass}
          secureTextEntry
          maxLength={128}
        />
        <Button title="Change Password" onPress={handleSave} loading={loading} style={styles.btn} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.white },
  container: { flex: 1, padding: spacing.xl, backgroundColor: colors.white },
  btn: { marginTop: spacing.lg },
});
