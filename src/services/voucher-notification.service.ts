import axios from 'axios';
import { PrismaClient } from '@prisma/client';
import { logError } from '../utilities/safe-logger.utility';

export interface VoucherPushConfig {
  inAppEnabled: boolean;
  browserNotificationSupported: boolean;
  webPushConfigured: boolean;
  vapidPublicKey: string | null;
  oneSignalConfigured: boolean;
}

export class VoucherNotificationService {
  constructor(private readonly prisma: PrismaClient) {}

  getPushConfig(): VoucherPushConfig {
    const vapidPublicKey = process.env.VAPID_PUBLIC_KEY?.trim() || null;
    const oneSignalConfigured = Boolean(process.env.ONESIGNAL_APP_ID?.trim() && process.env.ONESIGNAL_API_KEY?.trim());
    return {
      inAppEnabled: true,
      browserNotificationSupported: true,
      webPushConfigured: Boolean(vapidPublicKey && process.env.VAPID_PRIVATE_KEY?.trim()),
      vapidPublicKey,
      oneSignalConfigured,
    };
  }

  async dispatchExternalChannels(userId: number, title: string, message: string, urlPath = '/benfek/voucher') {
    const appId = process.env.ONESIGNAL_APP_ID?.trim();
    const apiKey = process.env.ONESIGNAL_API_KEY?.trim();
    if (!appId || !apiKey) return;

    try {
      const subscriptions = await this.prisma.voucherPushSubscription.findMany({
        where: { userId, enabled: true },
        select: { endpoint: true },
        take: 10,
      });
      if (!subscriptions.length) return;

      const frontendBase = (process.env.FRONTEND_BASE_URL || 'https://hlsnigeria.com').replace(/\/$/, '');
      await axios.post(
        'https://onesignal.com/api/v1/notifications',
        {
          app_id: appId,
          include_aliases: { external_id: [String(userId)] },
          target_channel: 'push',
          headings: { en: title },
          contents: { en: message },
          url: `${frontendBase}${urlPath}`,
        },
        {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Basic ${apiKey}`,
          },
          timeout: 8000,
        },
      );
    } catch (error) {
      logError('[VoucherPush] External push dispatch failed', error);
    }
  }
}
