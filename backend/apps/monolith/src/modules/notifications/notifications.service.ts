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

// expo-server-sdk is ESM-only and incompatible with Vercel's CJS serverless.
// The mobile app now uses @notifee/react-native (not Expo push), so push
// sending is a no-op stub here. Device tokens are still stored for future use.
const Expo = null as any;

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private firebaseApp: admin.app.App | null = null;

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
    return this.tokenRepo.save(deviceToken);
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

      if (prefs.quietHoursStart && prefs.quietHoursEnd) {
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

    await this.sendPushToUser(userId, {
      title,
      body,
      data: { ...data, notificationId: saved.id, type },
    });

    return saved;
  }

  async sendPushToUser(userId: string, payload: { title: string; body: string; data?: any }) {
    const tokens = await this.tokenRepo.find({ where: { userId, active: true } });
    if (tokens.length === 0) return;
    const firebaseApp = this.getFirebaseApp();
    if (!firebaseApp) {
      this.logger.warn(`Push not configured; ${tokens.length} active device token(s) retained`);
      return;
    }

    const data = Object.fromEntries(
      Object.entries(payload.data ?? {}).map(([key, value]) => [key, String(value ?? '')]),
    );
    for (const token of tokens) {
      try {
        await firebaseApp.messaging().send({
          token: token.token,
          notification: { title: payload.title, body: payload.body },
          data,
          android: {
            priority: 'high',
            ttl: 30_000,
            notification: {
              channelId: 'calls',
              tag: data.callId,
              visibility: 'public',
              sound: 'default',
              defaultVibrateTimings: true,
            },
          },
          apns: {
            headers: { 'apns-priority': '10', 'apns-expiration': '30' },
            payload: {
              aps: {
                alert: { title: payload.title, body: payload.body },
                sound: 'default',
                'mutable-content': 1,
                'content-available': 1,
                category: 'incoming_call',
              },
            },
          },
        });
      } catch (error: any) {
        const code = String(error?.code ?? '');
        if (
          code.includes('registration-token-not-valid') ||
          code.includes('registration-token-not-registered') ||
          code.includes('messaging/invalid-registration-token') ||
          code.includes('messaging/registration-token-not-registered')
        ) {
          await this.tokenRepo.update(token.id, { active: false });
        }
        this.logger.warn(`FCM send failed for device ${token.id}: ${error?.message ?? error}`);
      }
    }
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
