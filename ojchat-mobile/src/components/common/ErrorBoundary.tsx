import React, { Component, ErrorInfo, ReactNode } from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { borderRadius } from '../../theme/borderRadius';
import { LocalCrashReporter } from '../../utils/localCrashReporter';
import { getQueryClient, useAppStore } from '../../store';

interface Props {
  children: ReactNode;
}
interface State {
  hasError: boolean;
  error: Error | null;
}

/**
 * Per-route ErrorBoundary wrapper. Wrap individual stack screens so a crash
 * in one subtree doesn't blank the entire app (audit M21).
 */
export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }
  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    // Capture locally (MMKV) so crashes survive restart for debugging.
    // Nothing is sent to Sentry, email, or any remote endpoint (audit H9).
    void LocalCrashReporter.capture(error, errorInfo);
  }

  resetApp = () => {
    // Clear the query cache so stale data doesn't reappear (audit H9/M21).
    const client = getQueryClient();
    if (client) client.clear();
    // Reset auth state so the user lands on a clean screen.
    useAppStore.getState().setAuthenticated(false);
    this.setState({ hasError: false, error: null });
    Alert.alert('App reset', 'The app has been reset after a crash. Please log in again.');
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <View style={styles.container}>
          <Text style={styles.title}>Something went wrong</Text>
          <Text style={styles.message}>{this.state.error?.message}</Text>
          <TouchableOpacity
            style={[styles.button, styles.resetButton]}
            onPress={this.resetApp}
            activeOpacity={0.7}
          >
            <Text style={styles.buttonText}>Reset App</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return this.props.children;
  }
}

/**
 * Lightweight wrapper so individual screens can opt into per-route error
 * isolation without importing the full ErrorBoundary class.
 */
export function ScreenErrorBoundary({ children }: { children: ReactNode }): ReactNode {
  return <ErrorBoundary>{children}</ErrorBoundary>;
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  title: { ...typography.h3, marginBottom: 12 },
  message: {
    ...typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: 20,
  },
  button: {
    backgroundColor: colors.primary,
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: borderRadius.md,
    marginBottom: 8,
  },
  resetButton: {
    backgroundColor: colors.error,
  },
  buttonText: { color: colors.white, ...typography.button },
});
