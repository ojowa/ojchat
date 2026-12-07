import React, { useState } from 'react';
import { View, TextInput, Text, StyleSheet, ViewStyle, TouchableOpacity } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { borderRadius } from '../../theme/borderRadius';
import { spacing } from '../../theme/spacing';

interface InputProps {
  label?: string;
  placeholder: string;
  value: string;
  onChangeText: (text: string) => void;
  secureTextEntry?: boolean;
  multiline?: boolean;
  error?: string;
  style?: ViewStyle;
  keyboardType?: 'default' | 'email-address' | 'phone-pad' | 'numeric';
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  maxLength?: number;
  returnKeyType?: 'done' | 'next' | 'go' | 'search';
  onSubmitEditing?: () => void;
  disabled?: boolean;
  showClear?: boolean;
  textContentType?: 'none' | 'username' | 'password' | 'emailAddress';
  autoComplete?: 'off' | 'username' | 'password' | 'email';
}

export const Input: React.FC<InputProps> = ({
  label,
  placeholder,
  value,
  onChangeText,
  secureTextEntry,
  multiline,
  error,
  style,
  keyboardType,
  autoCapitalize,
  maxLength,
  returnKeyType,
  onSubmitEditing,
  disabled,
  showClear,
  textContentType,
  autoComplete,
}) => {
  const [focused, setFocused] = useState(false);
  const [secureVisible, setSecureVisible] = useState(false);

  return (
    <View style={[styles.container, style]}>
      {label && <Text style={[styles.label, disabled && styles.labelDisabled]}>{label}</Text>}
      <View style={styles.inputWrapper}>
        <TextInput
          style={[
            styles.input,
            focused && styles.focused,
            !!error && styles.errorBorder,
            multiline && styles.multiline,
            disabled && styles.inputDisabled,
            (showClear || secureTextEntry) && styles.inputWithAction,
          ]}
          placeholder={placeholder}
          placeholderTextColor={colors.gray400}
          value={value}
          onChangeText={onChangeText}
          secureTextEntry={secureTextEntry && !secureVisible}
          multiline={multiline}
          keyboardType={keyboardType}
          autoCapitalize={autoCapitalize}
          maxLength={maxLength}
          returnKeyType={returnKeyType}
          onSubmitEditing={onSubmitEditing}
          editable={!disabled}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          textContentType={textContentType}
          autoComplete={autoComplete}
        />
        <View style={styles.actions}>
          {secureTextEntry && (
            <TouchableOpacity
              onPress={() => setSecureVisible(!secureVisible)}
              style={styles.actionButton}
              accessibilityRole="button"
              accessibilityLabel={secureVisible ? 'Hide password' : 'Show password'}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name={secureVisible ? 'eye-off-outline' : 'eye-outline'} size={20} color={colors.gray500} />
            </TouchableOpacity>
          )}
          {showClear && value.length > 0 && (
            <TouchableOpacity onPress={() => onChangeText('')} style={styles.actionButton}>
              <Ionicons name="close" size={18} color={colors.gray400} />
            </TouchableOpacity>
          )}
        </View>
      </View>
      {maxLength && !multiline && (
        <Text style={styles.charCount}>
          {value.length}/{maxLength}
        </Text>
      )}
      {error && <Text style={styles.errorText}>{error}</Text>}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { marginBottom: spacing.md },
  label: { ...typography.caption, color: colors.textSecondary, marginBottom: spacing.xs },
  labelDisabled: { opacity: 0.5 },
  inputWrapper: { flexDirection: 'row', alignItems: 'center' },
  input: {
    ...typography.body,
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    color: colors.textPrimary,
    backgroundColor: colors.white,
  },
  focused: { borderColor: colors.primary },
  errorBorder: { borderColor: colors.error },
  inputDisabled: { backgroundColor: colors.gray50, color: colors.gray400 },
  inputWithAction: { paddingRight: spacing.xl },
  multiline: { minHeight: 100, textAlignVertical: 'top' },
  actions: { flexDirection: 'row', position: 'absolute', right: spacing.sm },
  actionButton: { padding: spacing.xs },
  actionText: typography.body,
  actionClear: { ...typography.caption, color: colors.gray400, fontWeight: '700' },
  charCount: { ...typography.small, color: colors.gray400, textAlign: 'right', marginTop: 2 },
  errorText: { ...typography.small, color: colors.error, marginTop: spacing.xs },
});
