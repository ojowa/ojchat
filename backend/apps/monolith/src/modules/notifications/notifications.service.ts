import { Injectable, NotFoundException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, LessThan } from 'typeorm';
import {
  Notification,
  NotificationPreference,
  DeviceToken,
  NotificationDelivery,
} from '@app/common/entities';
import * as admin from 'firebase-admin';

// Bundle id from ojchat-mobile/ios (PRODUCT_BUNDLE_IDENTIFIER) — required as
// the APNs topic so FCM routes the payload to the right iOS app.
const IOS_BUNDLE_ID = 'com.ojchat.app';

// FCM accepts at most 500 tokens per multicast call (P2-1).
const FCM_MULTICAST_BATCH_SIZE = 500;

// Coalescing window for identical non-call pushes (P2-7).
const PUSH_COALESCE_WINDOW_MS = 5_000;

/** Shared FCM payload without a target — spread into `sendEachForMulticast`/`send`. */
type PushBaseMessage = Omit<admin.messaging.TokenMessage, 'token'>;

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private firebaseApp: admin.app.App | null = null;
  /** Coalescing key -> epoch ms of the last send (P2-7). */
  private readonly recentPushes = new Map<string, number>();

  constructor(
    @InjectRepository(Notification) private notifRepo: Repository<Notification>,
    @InjectRepository(NotificationPreference) private prefRepo: Repository<NotificationPreference>,
    @InjectRepository(DeviceToken) private tokenRepo: Repository<DeviceToken>,
    @InjectRepository(NotificationDelivery) private deliveryRepo: Repository<NotificationDelivery>,
  ) {}

  async getNotifications(userId: string, page = 1, limit = 20) {
    const [notifications, total] = await this.notifRepo.findAndCount({
      where: { userId },
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    const unreadCount = await this.notifRepo
      .createQueryBuilder('n')
      .where('n.userId = :userId', { userId })
      .andWhere('n.readAt IS NULL')
      .getCount();
    return {
      notifications,
      unreadCount,
      meta: { page, limit, total, hasMore: total > page * limit },
    };
  }

  async getPreferences(userId: string) {
    let prefs = await this.prefRepo.findOne({ where: { userId } });
    if (!prefs) {
      prefs = this.prefRepo.create({ userId });
      await this.prefRepo.save(prefs);
    }
    return prefs;
  }

  async updatePreferences(userId: string, data: any) {
    let prefs = await this.prefRepo.findOne({ where: { userId } });
    if (!prefs) {
      prefs = this.prefRepo.create({ userId });
      Object.assign(prefs, data);
    } else {
      Object.assign(prefs, data);
    }
    await this.prefRepo.save(prefs);
    return prefs;
  }

  async markAsRead(userId: string, data: any) {
    if (data.markAs === 'all') {
      await this.notifRepo
        .createQueryBuilder()
        .update(Notification)
        .set({ readAt: new Date() })
        .where('userId = :userId AND readAt IS NULL', { userId })
        .execute();
    } else if (data.notificationIds?.length) {
      await this.notifRepo
        .createQueryBuilder()
        .update(Notification)
        .set({ readAt: new Date() })
        .where('id IN (:...ids) AND userId = :userId', { ids: data.notificationIds, userId })
        .execute();
    }
    return { marked: true };
  }

  async registerDevice(userId: string, data: any) {
    const existing = await this.tokenRepo.findOne({ where: { token: data.token } });
    if (existing) {
      await this.tokenRepo.update(existing.id, {
        userId,
        platform: data.platform,
        deviceId: data.deviceId,
        active: true,
      });
      return existing;
    }
    const deviceToken = this.tokenRepo.create({
      userId,
      token: data.token,
      platform: data.platform,
      deviceId: data.deviceId,
    });
    try {
      return await this.tokenRepo.save(deviceToken);
    } catch (error: any) {
      // Two registrations raced past the findOne above; the unique index on
      // `token` turns the losing insert into a unique violation, and the
      // winner's row is what the caller wants (P2-3).
      const uniqueViolation = error?.code === '23505' || error?.driverError?.code === '23505';
      const winner = uniqueViolation
        ? await this.tokenRepo.findOne({ where: { token: data.token } })
        : null;
      if (!winner) throw error;
      await this.tokenRepo.update(winner.id, {
        userId,
        platform: data.platform,
        deviceId: data.deviceId,
        active: true,
      });
      return winner;
    }
  }

  async unregisterDevice(userId: string, token: string) {
    await this.tokenRepo.update(
      { userId, token },
      { active: false },
    );
    return { unregistered: true };
  }

  async trackDelivery(data: {
    notificationId: string;
    userId: string;
    type: string;
    title: string;
    body: string;
    channel?: string;
    platform?: string;
    metadata?: any;
  }) {
    const delivery = this.deliveryRepo.create({
      notificationId: data.notificationId,
      userId: data.userId,
      type: data.type,
      title: data.title,
      body: data.body,
      channel: data.channel || 'push',
      platform: data.platform,
      status: 'sent',
      delivered: true,
      deliveredAt: new Date(),
      metadata: data.metadata,
    });
    return this.deliveryRepo.save(delivery);
  }

  async markDelivered(id: string) {
    await this.deliveryRepo.update(id, {
      delivered: true,
      deliveredAt: new Date(),
      status: 'delivered',
    });
    return { updated: true };
  }

  async markOpened(id: string) {
    await this.deliveryRepo.update(id, { opened: true, openedAt: new Date() });
    return { updated: true };
  }

  async markClicked(id: string) {
    await this.deliveryRepo.update(id, { clicked: true, clickedAt: new Date() });
    return { updated: true };
  }

  async markFailed(id: string, reason: string) {
    await this.deliveryRepo.update(id, { status: 'failed', failureReason: reason });
    return { updated: true };
  }

  async createAndPush(userId: string, type: string, title: string, body: string, data?: any) {
    const prefs = await this.prefRepo.findOne({ where: { userId } });
    if (prefs) {
      if (type === 'new_match' && !prefs.matchNotify) return null;
      if (type === 'new_message' && !prefs.messageNotify) return null;
      if (type === 'new_like' && !prefs.likeNotify) return null;
      if (type === 'super_like' && !prefs.superLikeNotify) return null;
      if (type === 'incoming_call' && !prefs.callNotify) return null;

      // P1-5: quiet hours never suppress calls — an incoming call must ring
      // even inside the quiet window (the callNotify gate above still applies).
      // The window is still evaluated against the server clock; moving it to
      // the user's timezone needs a per-user timezone column (follow-up).
      if (prefs.quietHoursStart && prefs.quietHoursEnd && type !== 'incoming_call') {
        const now = new Date();
        const currentMinutes = now.getHours() * 60 + now.getMinutes();
        const [startH, startM] = prefs.quietHoursStart.split(':').map(Number);
        const [endH, endM] = prefs.quietHoursEnd.split(':').map(Number);
        const startMinutes = startH * 60 + startM;
        const endMinutes = endH * 60 + endM;
        if (startMinutes > endMinutes) {
          if (currentMinutes >= startMinutes || currentMinutes < endMinutes) return null;
        } else {
          if (currentMinutes >= startMinutes && currentMinutes < endMinutes) return null;
        }
      }
    }

    const notification = this.notifRepo.create({
      userId,
      type,
      title,
      body,
      data,
      channel: 'push',
    });
    const saved = await this.notifRepo.save(notification);

    // P2-7: coalesce identical non-call pushes (same user + type +
    // conversation) sent within the window. The in-app row above is always
    // inserted — only the FCM send is skipped. The map is in-memory and per
    // process, so each instance keeps its own window: a best-effort throttle,
    // not a cross-replica guarantee.
    if (type !== 'incoming_call' && this.shouldCoalescePush(userId, type, data)) {
      return saved;
    }

    const sentTokens = await this.sendPushToUser(userId, {
      title,
      body,
      data: { ...data, notificationId: saved.id, type },
    });

    // P2-6: delivery telemetry once FCM accepted the message on at least one
    // device. Rows without a successful send stay `pending` — no delivery row
    // is written for failures.
    if (sentTokens > 0) {
      const sentAt = new Date();
      await this.notifRepo.update(saved.id, { status: 'sent', sentAt });
      saved.status = 'sent';
      saved.sentAt = sentAt;
      await this.deliveryRepo.save(
        this.deliveryRepo.create({
          notificationId: saved.id,
          userId,
          type,
          title,
          body,
          channel: 'push',
          status: 'sent',
          metadata: { source: 'server', tokensAccepted: sentTokens },
        }),
      );
    }

    return saved;
  }

  /**
   * P2-7: true when an identical push (same user, type and conversation) was
   * already sent within the coalescing window; records the timestamp when it
   * returns false so the next identical push inside the window is dropped.
   */
  private shouldCoalescePush(userId: string, type: string, data?: any): boolean {
    const now = Date.now();
    // Sweep expired keys so the map stays bounded by the pushes in one window.
    for (const [key, sentAt] of this.recentPushes) {
      if (now - sentAt >= PUSH_COALESCE_WINDOW_MS) this.recentPushes.delete(key);
    }
    const key = `${userId}:${type}:${data?.conversationId ?? ''}`;
    const lastSentAt = this.recentPushes.get(key);
    if (lastSentAt !== undefined && now - lastSentAt < PUSH_COALESCE_WINDOW_MS) {
      return true;
    }
    this.recentPushes.set(key, now);
    return false;
  }

  /**
   * Send an FCM push to every active device token of a user.
   *
   * Returns the number of tokens FCM accepted the message for (used by
   * `createAndPush` for delivery telemetry). Tokens are sent in multicast
   * batches of ≤500 (P2-1); invalid tokens are pruned immediately and
   * transient failures are retried per token (P2-4).
   */
  async sendPushToUser(
    userId: string,
    payload: { title: string; body: string; data?: any },
  ): Promise<number> {
    const tokens = await this.tokenRepo.find({ where: { userId, active: true } });
    if (tokens.length === 0) return 0;
    const firebaseApp = this.getFirebaseApp();
    if (!firebaseApp) {
      this.logger.warn(`Push not configured; ${tokens.length} active device token(s) retained`);
      return 0;
    }

    const data = Object.fromEntries(
      Object.entries(payload.data ?? {}).map(([key, value]) => [key, String(value ?? '')]),
    );

    // Per-type routing (P1-2 / P2-2): the channel ids match the notifee
    // channels the mobile app creates (`messages`, `matches`, `calls`), and
    // only calls may surface content on the lock screen.
    const type = String(data.type ?? '');
    const isCall = type === 'incoming_call';
    const isMessage = type === 'new_message';

    const message: PushBaseMessage = {
      notification: { title: payload.title, body: payload.body },
      data,
      android: {
        // Calls ring immediately; everything else can wait for delivery (P2-2).
        priority: isCall ? 'high' : 'normal',
        ttl: isCall ? 30_000 : 900_000,
        // Collapse bursts per category on-device (P2-2).
        collapseKey: isCall ? 'incoming_call' : isMessage ? 'messages' : 'social',
        notification: {
          channelId: isCall ? 'calls' : isMessage ? 'messages' : 'matches',
          tag: isCall
            ? data.callId ?? type
            : isMessage
              ? `message:${data.conversationId ?? ''}`
              : type,
          visibility: isCall ? 'public' : 'private',
          sound: 'default',
          defaultVibrateTimings: true,
        },
      },
      apns: {
        headers: {
          'apns-priority': '10',
          // Calls expire with the ring window; everything else after 1 hour.
          'apns-expiration': isCall ? '30' : '3600',
          'apns-push-type': 'alert',
          'apns-topic': IOS_BUNDLE_ID,
        },
        payload: {
          aps: {
            alert: { title: payload.title, body: payload.body },
            sound: 'default',
            'mutable-content': 1,
            'content-available': 1,
            category: isCall ? 'incoming_call' : isMessage ? 'message' : undefined,
          },
        },
      },
    };

    const messaging = firebaseApp.messaging();
    let sent = 0;

    // P2-1: batch the sends instead of one sequential round trip per token.
    for (let offset = 0; offset < tokens.length; offset += FCM_MULTICAST_BATCH_SIZE) {
      const batch = tokens.slice(offset, offset + FCM_MULTICAST_BATCH_SIZE);
      let response: admin.messaging.BatchResponse;
      try {
        response = await messaging.sendEachForMulticast({
          tokens: batch.map((token) => token.token),
          ...message,
        });
      } catch (error: any) {
        // The whole call failed (auth/transport level) before FCM could
        // answer per token — nothing can be attributed, so just log and move
        // on to the next batch.
        this.logger.warn(
          `FCM multicast failed for ${batch.length} token(s): ${error?.message ?? error}`,
        );
        continue;
      }

      const retryTokens: DeviceToken[] = [];
      for (let i = 0; i < batch.length; i++) {
        const token = batch[i];
        const result = response.responses[i];
        if (result.success) {
          sent++;
          continue;
        }
        const code = String(result.error?.code ?? '');
        if (this.isInvalidTokenCode(code)) {
          await this.tokenRepo.update(token.id, { active: false });
          this.logger.warn(`Pruned invalid device token ${token.id} (${code})`);
        } else if (this.isTransientFcmCode(code)) {
          retryTokens.push(token);
        } else {
          this.logger.warn(
            `FCM send failed for device ${token.id}: ${result.error?.message ?? result.error}`,
          );
        }
      }

      // P2-4: retry only the transient failures — one independent delay chain
      // per token, so a failing token never blocks the others.
      if (retryTokens.length > 0) {
        const results = await Promise.all(
          retryTokens.map((token) => this.sendWithRetry(messaging, token, message)),
        );
        sent += results.filter(Boolean).length;
      }
    }

    return sent;
  }

  /**
   * P2-4: retry a single token after a transient FCM failure — up to two
   * attempts (after 1 s and 3 s) before giving up. Invalid tokens are pruned
   * on the way; non-transient errors give up immediately.
   */
  private async sendWithRetry(
    messaging: admin.messaging.Messaging,
    token: DeviceToken,
    message: PushBaseMessage,
  ): Promise<boolean> {
    for (const delayMs of [1_000, 3_000]) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      try {
        await messaging.send({ ...message, token: token.token });
        return true;
      } catch (error: any) {
        const code = String(error?.code ?? '');
        if (this.isInvalidTokenCode(code)) {
          await this.tokenRepo.update(token.id, { active: false });
          this.logger.warn(`Pruned invalid device token ${token.id} (${code})`);
          return false;
        }
        if (!this.isTransientFcmCode(code)) {
          this.logger.warn(`FCM send failed for device ${token.id}: ${error?.message ?? error}`);
          return false;
        }
      }
    }
    this.logger.warn(`FCM send gave up on device ${token.id} after transient failures`);
    return false;
  }

  /** Token is gone/invalid — prune it instead of retrying (P2-4). */
  private isInvalidTokenCode(code: string): boolean {
    return (
      code.includes('registration-token-not-valid') ||
      code.includes('registration-token-not-registered') ||
      code.includes('messaging/invalid-registration-token') ||
      code.includes('messaging/registration-token-not-registered')
    );
  }

  /** Worth another attempt shortly: throttling, server-side or 5xx errors. */
  private isTransientFcmCode(code: string): boolean {
    const lower = code.toLowerCase();
    if (!lower) return false;
    if (
      lower.includes('throttled') ||
      lower.includes('internal-error') ||
      lower.includes('server-unavailable') ||
      lower.includes('unavailable')
    ) {
      return true;
    }
    // HTTP-style 5xx codes (e.g. `500`, `messaging/503`).
    return /(?:^|[^0-9])5\d{2}(?:[^0-9]|$)/.test(lower);
  }

  private getFirebaseApp(): admin.app.App | null {
    if (this.firebaseApp) return this.firebaseApp;
    if (admin.apps.length > 0) {
      this.firebaseApp = admin.app();
      return this.firebaseApp;
    }

    const projectId = process.env.FIREBASE_PROJECT_ID;
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
    const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');
    if (projectId && clientEmail && privateKey) {
      this.firebaseApp = admin.initializeApp({
        credential: admin.credential.cert({ projectId, clientEmail, privateKey }),
      });
      return this.firebaseApp;
    }

    if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      this.firebaseApp = admin.initializeApp({
        credential: admin.credential.applicationDefault(),
      });
      return this.firebaseApp;
    }

    return null;
  }

  async cleanupOldNotifications() {
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    await this.notifRepo.delete({
      createdAt: LessThan(thirtyDaysAgo),
      readAt: LessThan(thirtyDaysAgo),
    });
  }
}
