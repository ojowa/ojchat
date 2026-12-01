import { mmkvStorage } from '../services/storage/mmkvStorage';
import { logger } from '../utils/logger';

const CRASH_LOG_KEY = 'com.ojchat.crash-log';
const MAX_CRASH_ENTRIES = 50;

interface CrashEntry {
  time: number;
  error: string;
  componentStack?: string | null;
  info?: Record<string, any>;
}

/**
 * Local-only crash reporter (audit H9). Captures uncaught React errors and
 * stores them in MMKV so they survive a restart for debugging. Nothing is
 * ever sent to Sentry, email, or any remote endpoint — per product decision
 * no remote crash reporting is configured.
 *
 * All MMKV access is defensive: if MMKV isn't initialized (e.g. during
 * tests), the capture is silently skipped rather than throwing.
 */
export class LocalCrashReporter {
  private static async readEntries(): Promise<CrashEntry[]> {
    try {
      const raw = mmkvStorage.getString(CRASH_LOG_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private static async writeEntries(entries: CrashEntry[]): Promise<void> {
    try {
      mmkvStorage.set(CRASH_LOG_KEY, JSON.stringify(entries));
    } catch {
      // MMKV not initialized — skip persistence.
    }
  }

  static async capture(
    error: Error,
    info?: { componentStack?: string | null; [key: string]: any },
  ): Promise<void> {
    const entry: CrashEntry = {
      time: Date.now(),
      error: error?.message ?? String(error),
      componentStack: info?.componentStack ?? null,
    };
    const entries = (await this.readEntries()).slice(-(MAX_CRASH_ENTRIES - 1));
    entries.push(entry);
    await this.writeEntries(entries);
    logger.error('[LocalCrashReporter] captured crash', {
      message: entry.error,
      componentStack: entry.componentStack,
    });
  }

  static async getCrashLog(): Promise<CrashEntry[]> {
    return this.readEntries();
  }

  static async clearCrashLog(): Promise<void> {
    try {
      mmkvStorage.remove(CRASH_LOG_KEY);
    } catch {
      // MMKV not initialized — skip.
    }
  }
}

export function captureException(error: unknown, context?: Record<string, any>): void {
  void LocalCrashReporter.capture(
    error instanceof Error ? error : new Error(String(error)),
    context,
  );
}
