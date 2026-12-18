import { logError } from '../utilities/safe-logger.utility';
import { Response } from 'express';
import { injectable, inject } from 'inversify';
import { PrismaClient } from '@prisma/client';
import { ZodError } from 'zod';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { AuthenticatedRequest } from '../types/auth.types';
import { ResponseUtil } from '../utilities/response.utility';
import {
  ChangeBenfekPasswordSchema,
  SaveGamePointsSchema,
  UpdateBenfekProfileSchema,
} from '../DTOs/benfek.dto';
import { NotificationService } from '../services/notification.service';
import { NotificationWorkflowService } from '../services/notification-workflow.service';
import { InvoiceService } from '../services/invoice.service';
import { AppError } from '../utilities/errors';
import { z } from 'zod';
import { formatHealthField } from '../utilities/health-field.utility';
import { getPhoneSearchVariants, normalizeEmail, normalizePhone } from '../utilities/contact-normalizer.utility';
import { ensureOperationalQuizCodeForBenfek, isSystemPrincipalEmail } from '../utilities/benfek-link.utility';

const HLS_PHARMACY_NAME = 'HLS Pharmacy';

const resolveDefaultPharmacyFromPrincipal = (principal?: {
  profession?: string | null;
  currentPlaceOfWork?: string | null;
  phone?: string | null;
  whatsappNumber?: string | null;
  referPharmacy?: boolean | null;
  referredPharmacyName?: string | null;
  referredPharmacyPhone?: string | null;
}) => {
  const profession = principal?.profession?.trim().toLowerCase() || '';

  if (profession === 'hls ap') {
    return {
      preferredPharmacyName: HLS_PHARMACY_NAME,
      preferredPharmacyPhone: null,
    };
  }

  if (profession === 'pharmacist' && principal?.currentPlaceOfWork?.trim()) {
    return {
      preferredPharmacyName: principal.currentPlaceOfWork.trim(),
      preferredPharmacyPhone: principal.phone?.trim() || principal.whatsappNumber?.trim() || null,
    };
  }

  if (profession !== 'pharmacist' && principal?.referPharmacy && principal.referredPharmacyName?.trim()) {
    return {
      preferredPharmacyName: principal.referredPharmacyName.trim(),
      preferredPharmacyPhone: principal.referredPharmacyPhone?.trim() || null,
    };
  }

  return {
    preferredPharmacyName: null,
    preferredPharmacyPhone: null,
  };
};

import { EmailService } from '../services/email.service';

@injectable()
export class BenfekController {
  constructor(
    @inject('PrismaClient') private prisma: PrismaClient,
    @inject(NotificationService) private notificationService: NotificationService,
    @inject(EmailService) private emailService: EmailService,
    @inject(NotificationWorkflowService) private workflows: NotificationWorkflowService,
    @inject(InvoiceService) private invoices: InvoiceService
  ) {}

  private buildPackFingerprint(items: Array<{
    supplementId: number;
    quantity: number;
    supplement: { price: number };
  }>) {
    const normalized = items
      .map((item) => ({
        supplementId: Number(item.supplementId),
        quantity: Number(item.quantity || 1),
        price: Number(item.supplement.price || 0),
      }))
      .sort((a, b) => a.supplementId - b.supplementId);

    return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  }

  private async buildProfile(userId: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        phone: true,
        whatsappNumber: true,
        deliveryAddress: true,
        dropOffAddress: true,
        preferredPharmacyName: true,
        preferredPharmacyPhone: true,
        notificationRemindersEnabled: true,
        role: true,
      },
    });

    if (!user) return null;

    const quizCode = await this.prisma.quizCode.findFirst({
      where: { usedBy: userId, isUsed: true },
      orderBy: [{ usedAt: 'desc' }, { updatedAt: 'desc' }],
      select: {
        code: true,
        benfekName: true,
        benfekPhone: true,
        benfekAge: true,
        benfekGender: true,
        basicNickname: true,
        basicWeight: true,
        basicHeight: true,
        lifestyleHabits: true,
        lifestyleFun: true,
        lifestyleDesires: true,
        lifestylePriority: true,
        preferenceDrugForm: true,
        preferenceBudget: true,
        allergies: true,
        scares: true,
        familyCondition: true,
        medications: true,
        hasCurrentCondition: true,
        creator: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            whatsappNumber: true,
            profession: true,
            currentPlaceOfWork: true,
            referPharmacy: true,
            referredPharmacyName: true,
            referredPharmacyPhone: true,
          },
        },
      },
    });

    let resolvedUser = user;
    const defaultPharmacy = resolveDefaultPharmacyFromPrincipal(quizCode?.creator);

    if (
      !resolvedUser.preferredPharmacyName?.trim() &&
      defaultPharmacy.preferredPharmacyName
    ) {
      resolvedUser = await this.prisma.user.update({
        where: { id: userId },
        data: {
          preferredPharmacyName: defaultPharmacy.preferredPharmacyName,
          preferredPharmacyPhone: resolvedUser.preferredPharmacyPhone?.trim() || defaultPharmacy.preferredPharmacyPhone,
        },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          phone: true,
          whatsappNumber: true,
          deliveryAddress: true,
          dropOffAddress: true,
          preferredPharmacyName: true,
          preferredPharmacyPhone: true,
          notificationRemindersEnabled: true,
          role: true,
        },
      });
    }

    return {
      ...resolvedUser,
      fullName: `${resolvedUser.firstName} ${resolvedUser.lastName}`.trim(),
      quizCode: quizCode
        ? {
            code: quizCode.code,
            benfekName: quizCode.benfekName,
            benfekPhone: quizCode.benfekPhone,
            benfekAge: quizCode.benfekAge,
            benfekGender: quizCode.benfekGender,
            quiz: {
              basics: {
                nickname: quizCode.basicNickname,
                weight: quizCode.basicWeight,
                height: quizCode.basicHeight,
              },
              lifestyle: {
                habits: quizCode.lifestyleHabits,
                funActivities: quizCode.lifestyleFun,
                desires: quizCode.lifestyleDesires,
                priority: quizCode.lifestylePriority,
              },
              preferences: {
                drugForm: quizCode.preferenceDrugForm,
                budget: quizCode.preferenceBudget,
              },
            },
            health: {
              allergies: formatHealthField(quizCode.allergies),
              scares: formatHealthField(quizCode.scares),
              familyCondition: formatHealthField(quizCode.familyCondition),
              medications: formatHealthField(quizCode.medications),
              hasCurrentCondition: quizCode.hasCurrentCondition,
              currentConditions: formatHealthField((quizCode as any).currentConditions),
            },
            principal: isSystemPrincipalEmail(quizCode.creator?.email) ? null : quizCode.creator,
          }
        : null,
    };
  }

  private readonly supportTicketSchema = z.object({
    category: z.string().trim().min(1, 'Category is required').max(80),
    subject: z.string().trim().min(1, 'Subject is required').max(160),
    message: z.string().trim().min(1, 'Message is required').max(5000),
  });

  private async supportUser(req: AuthenticatedRequest, res: Response) {
    if (!req.user?.id) {
      ResponseUtil.error(res, 'Authentication required', 401);
      return null;
    }
    const user = await this.prisma.user.findUnique({ where: { id: req.user.id },
      select: { id: true, role: true, firstName: true, lastName: true, email: true } });
    if (!user || !['benfek', 'principal', 'wholesaler'].includes(user.role)) {
      ResponseUtil.error(res, 'Support is available to Benfeks, principals and wholesalers', 403);
      return null;
    }
    return user;
  }

  private async syncBenfekNotifications(userId: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        phone: true,
        whatsappNumber: true,
        deliveryAddress: true,
        dropOffAddress: true,
        preferredPharmacyName: true,
        preferredPharmacyPhone: true,
      },
    });

    const quizCodes = await this.prisma.quizCode.findMany({
      where: { usedBy: userId, isUsed: true },
      select: { code: true },
    });
    const quizCodeValues = quizCodes.map((quizCode) => quizCode.code);

    const [
      unreadNoticeCount,
      cartItemCount,
      failedPaymentCount,
      activeOrderCount,
      readyPacks,
    ] = await Promise.all([
      this.prisma.inbox.count({
        where: {
          userId,
          isRead: false,
        },
      }),
      this.prisma.cartItem.count({
        where: {
          cart: { userId },
        },
      }),
      this.prisma.payment.count({
        where: {
          userId,
          status: 'failed',
        },
      }),
      this.prisma.order.count({
        where: {
          userId,
          status: { in: ['paid', 'processing', 'shipped'] },
        },
      }),
      quizCodeValues.length
        ? this.prisma.researcherPack.findMany({
            where: {
              quizCode: { in: quizCodeValues },
              status: 'dispatched',
            },
            select: {
              id: true,
              packId: true,
              items: {
                select: {
                  supplementId: true,
                  quantity: true,
                  supplement: { select: { price: true } },
                },
              },
            },
          })
        : Promise.resolve([]),
    ]);

    const successfulPackPayments = await this.prisma.payment.findMany({
      where: {
        userId,
        status: 'success',
      },
      select: { metadata: true },
    });
    const paidPackIds = new Set<string>();
    const paidPackSnapshots = new Set<string>();
    for (const payment of successfulPackPayments) {
      if (!payment.metadata) continue;
      try {
        const metadata = JSON.parse(payment.metadata) as {
          packDbId?: unknown;
          packId?: unknown;
          packSnapshotFingerprint?: unknown;
        };
        if (
          typeof metadata.packId === 'string' &&
          metadata.packId.trim() &&
          !metadata.packSnapshotFingerprint
        ) {
          paidPackIds.add(metadata.packId.trim());
        }
        if (
          metadata.packDbId &&
          typeof metadata.packSnapshotFingerprint === 'string' &&
          metadata.packSnapshotFingerprint.trim()
        ) {
          paidPackSnapshots.add(`${Number(metadata.packDbId)}:${metadata.packSnapshotFingerprint}`);
        }
      } catch {
        // Ignore malformed payment metadata.
      }
    }

    const unpaidReadyPackCount = readyPacks.filter(
      (pack) => {
        if (pack.items.length === 0) return false;
        const fingerprint = this.buildPackFingerprint(pack.items);
        if (paidPackSnapshots.has(`${pack.id}:${fingerprint}`)) return false;
        return !paidPackIds.has(pack.packId);
      }
    ).length;

    const missingProfileFields = [
      ['WhatsApp or phone number', user?.whatsappNumber || user?.phone],
      ['Delivery address', user?.deliveryAddress],
      ['Preferred pharmacy', user?.preferredPharmacyName],
      ['Preferred pharmacy phone', user?.preferredPharmacyPhone],
    ]
      .filter(([, value]) => !String(value || '').trim())
      .map(([label]) => label);

    const detectedItems = [
      ...(unpaidReadyPackCount > 0
        ? [{
            sourceKey: 'benfek_pack_ready',
            type: 'benfek_pack_ready',
            title: 'Nutrient packs ready',
            message: `${unpaidReadyPackCount} nutrient pack${unpaidReadyPackCount === 1 ? ' is' : 's are'} ready for review or payment.`,
            count: unpaidReadyPackCount,
            href: '/benfek/dashboard',
          }]
        : []),
      ...(activeOrderCount > 0
        ? [{
            sourceKey: 'benfek_order_active',
            type: 'benfek_order_active',
            title: 'Order update',
            message: `${activeOrderCount} order${activeOrderCount === 1 ? ' is' : 's are'} paid, processing, or on the way.`,
            count: activeOrderCount,
            href: '/benfek/account',
          }]
        : []),
      ...(failedPaymentCount > 0
        ? [{
            sourceKey: 'benfek_payment_failed',
            type: 'benfek_payment_failed',
            title: 'Payment needs attention',
            message: `${failedPaymentCount} payment attempt${failedPaymentCount === 1 ? ' has' : 's have'} failed. Please retry checkout if needed.`,
            count: failedPaymentCount,
            href: '/cart',
          }]
        : []),
      ...(unreadNoticeCount > 0
        ? [{
            sourceKey: 'benfek_hls_notice',
            type: 'benfek_hls_notice',
            title: 'New HLS notice',
            message: `${unreadNoticeCount} unread support or HLS notice${unreadNoticeCount === 1 ? '' : 's'} need your attention.`,
            count: unreadNoticeCount,
            href: '/support',
          }]
        : []),
      ...(cartItemCount > 0
        ? [{
            sourceKey: 'benfek_cart_waiting',
            type: 'benfek_cart_waiting',
            title: 'Items in cart',
            message: `${cartItemCount} item${cartItemCount === 1 ? ' is' : 's are'} waiting in your cart.`,
            count: cartItemCount,
            href: '/cart',
          }]
        : []),
      ...(missingProfileFields.length > 0
        ? [{
            sourceKey: 'benfek_complete_profile',
            type: 'benfek_complete_profile',
            title: 'Complete your profile',
            message: `Add ${missingProfileFields.slice(0, 3).join(', ')}${missingProfileFields.length > 3 ? ', and more' : ''}.`,
            count: 1,
            href: '/benfek/profile',
          }]
        : []),
      ...(quizCodeValues.length === 0
        ? [{
            sourceKey: 'benfek_quiz_link_missing',
            type: 'benfek_quiz_link_missing',
            title: 'Complete your assessment',
            message: 'Validate your quiz code or complete the assessment so HLS can personalize your experience.',
            count: 1,
            href: '/assessment',
          }]
        : []),
    ];

    const activeSourceKeys = detectedItems.map((item) => item.sourceKey);
    const existingNotifications = await this.prisma.principalNotification.findMany({
      where: {
        userId,
        sourceKey: { in: activeSourceKeys.length ? activeSourceKeys : ['__none__'] },
      },
    });
    const existingBySourceKey = new Map(
      existingNotifications.map((notification) => [notification.sourceKey, notification])
    );

    await Promise.all(
      detectedItems.map((item) => {
        const fingerprint = JSON.stringify({
          count: item.count,
          message: item.message,
          href: item.href,
        });
        const existing = existingBySourceKey.get(item.sourceKey);
        if (!existing) {
          return this.prisma.principalNotification.create({
            data: {
              userId,
              sourceKey: item.sourceKey,
              type: item.type,
              title: item.title,
              message: item.message,
              href: item.href,
              count: item.count,
              fingerprint,
            },
          });
        }

        const conditionChanged = existing.fingerprint !== fingerprint;
        return this.prisma.principalNotification.update({
          where: { id: existing.id },
          data: {
            type: item.type,
            title: item.title,
            message: item.message,
            href: item.href,
            count: item.count,
            fingerprint,
            isRead: conditionChanged ? false : existing.isRead,
            isDeleted: conditionChanged ? false : existing.isDeleted,
          },
        });
      })
    );

    const benfekSourcePrefix = 'benfek_';
    if (activeSourceKeys.length > 0) {
      await this.prisma.principalNotification.updateMany({
        where: {
          userId,
          sourceKey: { startsWith: benfekSourcePrefix, notIn: activeSourceKeys },
          isDeleted: false,
        },
        data: { isRead: true, isDeleted: true },
      });
    } else {
      await this.prisma.principalNotification.updateMany({
        where: {
          userId,
          sourceKey: { startsWith: benfekSourcePrefix },
          isDeleted: false,
        },
        data: { isRead: true, isDeleted: true },
      });
    }

    const notifications = await this.prisma.principalNotification.findMany({
      where: {
        userId,
        OR: [{ sourceKey: { startsWith: benfekSourcePrefix } }, { sourceKey: { startsWith: 'voucher_' } }],
        isDeleted: false,
      },
      orderBy: [{ updatedAt: 'desc' }],
    });

    const items = notifications.map((notification) => ({
      id: notification.id,
      type: notification.type,
      title: notification.title,
      message: notification.message,
      href: notification.href,
      count: notification.count,
      isRead: notification.isRead,
      updatedAt: notification.updatedAt,
    }));

    return {
      count: items
        .filter((item) => !item.isRead)
        .reduce((sum, item) => sum + Number(item.count || 0), 0),
      packs: { readyCount: unpaidReadyPackCount },
      orders: { activeCount: activeOrderCount },
      payments: { failedCount: failedPaymentCount },
      cart: { itemCount: cartItemCount },
      hlsNotices: { unreadCount: unreadNoticeCount },
      profile: {
        incomplete: missingProfileFields.length > 0,
        missingFields: missingProfileFields,
      },
      assessment: { linkedQuizCodes: quizCodeValues.length },
      items,
    };
  }

  getNotificationSummary = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return ResponseUtil.error(res, 'Authentication required', 401);
      }

      const summary = await this.syncBenfekNotifications(userId);
      return ResponseUtil.success(res, summary, 'Benfek notification summary retrieved');
    } catch (error) {
      return ResponseUtil.error(res, 'Failed to retrieve benfek notifications', 500, error);
    }
  };

  markAllNotificationsRead = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return ResponseUtil.error(res, 'Authentication required', 401);
      }

      await this.prisma.principalNotification.updateMany({
        where: {
          userId,
          OR: [{ sourceKey: { startsWith: 'benfek_' } }, { sourceKey: { startsWith: 'voucher_' } }],
          isDeleted: false,
          isRead: false,
        },
        data: { isRead: true },
      });
      return ResponseUtil.success(res, { read: true }, 'Benfek notifications marked as read');
    } catch (error) {
      return ResponseUtil.error(res, 'Failed to mark benfek notifications as read', 500, error);
    }
  };

  deleteNotification = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.user?.id;
      const notificationId = Number.parseInt(String(req.params.id), 10);
      if (!userId) {
        return ResponseUtil.error(res, 'Authentication required', 401);
      }
      if (!notificationId) {
        return ResponseUtil.error(res, 'Invalid notification id', 400);
      }

      await this.prisma.principalNotification.updateMany({
        where: {
          id: notificationId,
          userId,
          OR: [{ sourceKey: { startsWith: 'benfek_' } }, { sourceKey: { startsWith: 'voucher_' } }],
          isDeleted: false,
        },
        data: { isDeleted: true, isRead: true },
      });
      return ResponseUtil.success(res, { id: notificationId }, 'Benfek notification deleted');
    } catch (error) {
      return ResponseUtil.error(res, 'Failed to delete benfek notification', 500, error);
    }
  };

  getProfile = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return ResponseUtil.error(res, 'Authentication required', 401);
      }

      const profile = await this.buildProfile(userId);
      if (!profile) {
        return ResponseUtil.error(res, 'Benfek profile not found', 404);
      }

      return ResponseUtil.success(res, { profile }, 'Benfek profile retrieved');
    } catch (error) {
      return ResponseUtil.error(res, 'Failed to retrieve benfek profile', 500, error);
    }
  };

  updateProfile = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return ResponseUtil.error(res, 'Authentication required', 401);
      }

      const data = UpdateBenfekProfileSchema.parse(req.body);

      const userData: Record<string, unknown> = {};
      const userFields = [
        'email',
        'firstName',
        'lastName',
        'phone',
        'whatsappNumber',
        'deliveryAddress',
        'dropOffAddress',
        'preferredPharmacyName',
        'preferredPharmacyPhone',
        'notificationRemindersEnabled',
      ] as const;

      for (const field of userFields) {
        if (field in data) {
          userData[field] = data[field];
        }
      }

      if (typeof data.email === 'string') {
        const email = normalizeEmail(data.email);
        const existingEmail = await this.prisma.user.findFirst({
          where: { email, id: { not: userId } },
          select: { id: true },
        });
        if (existingEmail) {
          return ResponseUtil.error(res, 'Email address is already registered.', 409);
        }
        userData.email = email;
      }

      if (typeof data.phone === 'string') {
        const phone = normalizePhone(data.phone);
        const existingPhone = await this.prisma.user.findFirst({
          where: { id: { not: userId }, phone: { in: getPhoneSearchVariants(phone) } },
          select: { id: true },
        });
        if (existingPhone) {
          return ResponseUtil.error(res, 'Phone number is already registered.', 409);
        }
        userData.phone = phone;
      }

      if (Object.keys(userData).length > 0) {
        await this.prisma.user.update({
          where: { id: userId },
          data: userData,
        });
      }

      const refreshedUser = await this.prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          phone: true,
        },
      });

      if (!refreshedUser) {
        return ResponseUtil.error(res, 'Benfek profile not found', 404);
      }

      let quizCode = await this.prisma.quizCode.findFirst({
        where: { usedBy: userId, isUsed: true },
        orderBy: [{ usedAt: 'desc' }, { updatedAt: 'desc' }],
        select: { id: true, createdBy: true, creator: { select: { email: true } } },
      });

      if (!quizCode) {
        quizCode = await ensureOperationalQuizCodeForBenfek(this.prisma, refreshedUser, {
          createdBy: undefined,
        }).then((created) => ({
          id: created.id,
          createdBy: created.createdBy,
          creator: null as any,
        }));
      }

      if (!quizCode) {
        return ResponseUtil.error(res, 'Failed to create or load your benfek code.', 500);
      }

      if (typeof data.principalEmail === 'string' && data.principalEmail.trim()) {
        const principalEmail = normalizeEmail(data.principalEmail);
        const principal = await this.prisma.user.findFirst({
          where: { email: principalEmail, role: 'principal' },
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
          },
        });

        if (!principal) {
          return ResponseUtil.error(res, 'No principal account was found with that email.', 404);
        }

        if (
          quizCode.createdBy !== principal.id &&
          !isSystemPrincipalEmail(quizCode.creator?.email)
        ) {
          return ResponseUtil.error(res, 'Your account is already linked to a principal.', 409);
        }

        await this.prisma.quizCode.update({
          where: { id: quizCode.id },
          data: {
            createdBy: principal.id,
            benfekName: data.benfekName || `${refreshedUser.firstName} ${refreshedUser.lastName}`.trim(),
            benfekEmail: refreshedUser.email,
            benfekPhone: normalizePhone(refreshedUser.phone),
          },
        });
      }

      if (quizCode) {
        const quizData: Record<string, unknown> = {};
        const quizFieldMap: Record<string, string> = {
          benfekName: 'benfekName',
          benfekAge: 'benfekAge',
          benfekGender: 'benfekGender',
          allergies: 'allergies',
          scares: 'scares',
          familyCondition: 'familyCondition',
          medications: 'medications',
          hasCurrentCondition: 'hasCurrentCondition',
          basicNickname: 'basicNickname',
          basicWeight: 'basicWeight',
          basicHeight: 'basicHeight',
          lifestyleHabits: 'lifestyleHabits',
          lifestyleFun: 'lifestyleFun',
          lifestyleDesires: 'lifestyleDesires',
          lifestylePriority: 'lifestylePriority',
          preferenceDrugForm: 'preferenceDrugForm',
          preferenceBudget: 'preferenceBudget',
        };

        for (const [payloadField, quizField] of Object.entries(quizFieldMap)) {
          if (payloadField in data) {
            quizData[quizField] = (data as Record<string, unknown>)[payloadField];
          }
        }

        if (Object.keys(quizData).length > 0) {
          await this.prisma.$transaction(async tx => {
            const previous = await tx.quizCode.findUnique({ where: { id: quizCode.id } });
            await tx.quizCode.update({ where: { id: quizCode.id }, data: quizData });
            if (previous?.preferenceBudget == null && quizData.preferenceBudget != null)
              await this.workflows.enqueueAssessmentCompleted(quizCode.id, tx);
          });
        }
      }

      await this.workflows.syncPharmacySelection(userId).catch(error => logError("[Pharmacy] Selection notification failed", error?.message));
      const profile = await this.buildProfile(userId);
      return ResponseUtil.success(res, { profile }, 'Benfek profile updated');
    } catch (error) {
      if (error instanceof ZodError) {
        return ResponseUtil.error(res, 'Validation failed', 400, error);
      }
      return ResponseUtil.error(res, 'Failed to update benfek profile', 500, error);
    }
  };

  changePassword = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return ResponseUtil.error(res, 'Authentication required', 401);
      }

      const data = ChangeBenfekPasswordSchema.parse(req.body);
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, password: true },
      });

      if (!user) {
        return ResponseUtil.error(res, 'Benfek profile not found', 404);
      }

      const isPasswordValid = await bcrypt.compare(data.currentPassword, user.password);
      if (!isPasswordValid) {
        return ResponseUtil.error(res, 'Current password is incorrect', 400);
      }

      const isSamePassword = await bcrypt.compare(data.newPassword, user.password);
      if (isSamePassword) {
        return ResponseUtil.error(res, 'New password must be different from your current password', 400);
      }

      const hashedPassword = await bcrypt.hash(data.newPassword, 10);
      await this.prisma.user.update({
        where: { id: userId },
        data: { password: hashedPassword },
      });

      return ResponseUtil.success(res, null, 'Password updated successfully');
    } catch (error) {
      if (error instanceof ZodError) {
        return ResponseUtil.error(res, 'Validation failed', 400, error);
      }
      return ResponseUtil.error(res, 'Failed to update password', 500, error);
    }
  };

  getOrders = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return ResponseUtil.error(res, 'Authentication required', 401);
      }

      const orders = await this.prisma.order.findMany({
        where: { userId },
        include: {
          items: {
            include: {
              supplement: {
                select: {
                  id: true,
                  name: true,
                  imageUrl: true,
                },
              },
            },
          },
          payment: {
            select: {
              status: true,
              method: true,
              paystackReference: true,
              paidAt: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      return ResponseUtil.success(res, { orders }, 'Benfek orders retrieved');
    } catch (error) {
      return ResponseUtil.error(res, 'Failed to retrieve benfek orders', 500, error);
    }
  };

  getMyPacks = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return ResponseUtil.error(res, 'Authentication required', 401);
      }

      const quizCodes = await this.prisma.quizCode.findMany({
        where: { usedBy: userId, isUsed: true },
        select: { code: true },
      });

      if (!quizCodes.length) {
        return ResponseUtil.success(res, [], 'Benfek packs retrieved');
      }

      const packs = await this.prisma.researcherPack.findMany({
        where: {
          quizCode: { in: quizCodes.map((quizCode) => quizCode.code) },
          status: 'dispatched',
        },
        include: {
          items: {
            include: {
              supplement: true,
            },
          },
        },
        orderBy: [
          { updatedAt: 'desc' },
          { createdAt: 'desc' },
        ],
      });

      const packPayments = await this.prisma.payment.findMany({
        where: {
          userId,
          status: 'success',
        },
        select: {
          id: true,
          status: true,
          paidAt: true,
          paystackReference: true,
          metadata: true,
          order: {
            select: {
              id: true,
              status: true,
            },
          },
        },
        orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
      });

      const paymentByPackId = new Map<
        string,
        {
          packDbId: number | null;
          packSnapshotFingerprint: string | null;
          status: string;
          paidAt: Date | null;
          paystackReference: string | null;
          orderId: number;
          orderStatus: string;
        }
      >();

      for (const payment of packPayments) {
        if (!payment.metadata) continue;

        try {
          const metadata = JSON.parse(payment.metadata) as {
            packDbId?: unknown;
            packId?: unknown;
            packSnapshotFingerprint?: unknown;
          };
          const packId = typeof metadata.packId === 'string' ? metadata.packId.trim() : '';
          if (!packId || paymentByPackId.has(packId)) continue;

          paymentByPackId.set(packId, {
            packDbId: Number(metadata.packDbId) || null,
            packSnapshotFingerprint:
              typeof metadata.packSnapshotFingerprint === 'string'
                ? metadata.packSnapshotFingerprint
                : null,
            status: payment.status,
            paidAt: payment.paidAt,
            paystackReference: payment.paystackReference ?? null,
            orderId: payment.order.id,
            orderStatus: payment.order.status,
          });
        } catch {
          // Ignore malformed metadata and keep building the remaining pack state.
        }
      }

      const packsWithPaymentState = packs.map((pack) => {
        const payment = paymentByPackId.get(pack.packId);
        const currentFingerprint = this.buildPackFingerprint(pack.items);
        const matchesCurrentPack =
          !!payment &&
          (
            !payment.packSnapshotFingerprint ||
            (
              payment.packDbId === pack.id &&
              payment.packSnapshotFingerprint === currentFingerprint
            )
          );

        return {
          ...pack,
          payment: matchesCurrentPack && payment
            ? {
                isPaid: true,
                ...payment,
              }
            : {
                isPaid: false,
                status: null,
                paidAt: null,
                paystackReference: null,
                orderId: null,
                orderStatus: null,
              },
        };
      });

      return ResponseUtil.success(res, packsWithPaymentState, 'Benfek packs retrieved');
    } catch (error) {
      return ResponseUtil.error(res, 'Failed to retrieve benfek packs', 500, error);
    }
  };

  getSupportTickets = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const user = await this.supportUser(req, res);
      if (!user) return;
      const userId = user.id;

      const tickets = await this.prisma.inbox.findMany({
        where: {
          userId,
          subject: {
            startsWith: '[Support]',
          },
        },
        include: { replies: { orderBy: { createdAt: 'asc' } } },
        orderBy: { createdAt: 'desc' },
      });

      return ResponseUtil.success(
        res,
        {
          tickets: tickets.map((ticket) => {
            const [prefixedCategory, ...messageParts] = ticket.message.split('\n\n');
            const category = prefixedCategory.startsWith('Category: ')
              ? prefixedCategory.replace('Category: ', '').trim()
              : 'General';

            return {
              id: ticket.id,
              category,
              subject: ticket.subject.replace(/^\[Support\]\s*/, '').trim(),
              message: messageParts.join('\n\n').trim() || ticket.message,
              status: ticket.isRead ? 'resolved' : 'open',
              createdAt: ticket.createdAt,
              updatedAt: ticket.updatedAt,
              replies: ticket.replies.map(reply => ({ id: reply.id, message: reply.message, createdAt: reply.createdAt })),
            };
          }),
        },
        'Support tickets retrieved'
      );
    } catch (error) {
      return ResponseUtil.error(res, 'Failed to retrieve support tickets', 500, error);
    }
  };

  createSupportTicket = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const user = await this.supportUser(req, res);
      if (!user) return;
      const userId = user.id;

      const data = this.supportTicketSchema.parse(req.body);
      const ticket = await this.prisma.$transaction(async tx => {
        const saved = await tx.inbox.create({
          data: {
            userId,
            subject: `[Support] ${data.subject}`,
            message: `Category: ${data.category}\n\n${data.message}`,
            isRead: false,
          },
        });
        await this.workflows.enqueue(`support-received:${saved.id}`, 'support_received', { subject: data.subject }, userId, undefined, tx);
        return saved;
      });

      const userType = user.role.charAt(0).toUpperCase() + user.role.slice(1);

      await this.emailService.notifyAdmin(
        `New Support Ticket from ${userType}`,
        `Complaints or messages from ${userType.toLowerCase()}`,
        [
          { label: "User ID", value: String(userId) },
          { label: "User Name", value: user ? `${user.firstName || ''} ${user.lastName || ''}`.trim() : 'Unknown' },
          { label: "Email", value: user?.email || 'N/A' },
          { label: "Role", value: user?.role || 'N/A' },
          { label: "Category", value: data.category },
          { label: "Subject", value: data.subject },
          { label: "Message", value: data.message }
        ]
      ).catch((error: unknown) => logError('Background operation failed', error));

      return ResponseUtil.success(
        res,
        {
          ticket: {
            id: ticket.id,
            category: data.category,
            subject: data.subject,
            message: data.message,
            status: 'open',
            createdAt: ticket.createdAt,
            updatedAt: ticket.updatedAt,
          },
        },
        'Support ticket created',
        201
      );
    } catch (error) {
      if (error instanceof ZodError) {
        return ResponseUtil.error(res, 'Validation failed', 400, error);
      }
      return ResponseUtil.error(res, 'Failed to create support ticket', 500, error);
    }
  };

  saveGamePoints = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = SaveGamePointsSchema.parse(req.body);
      const userId = req.user?.id;
      const where = userId
        ? { userId }
        : data.quizCode
          ? { quizCode: data.quizCode }
          : null;

      if (!where) {
        return ResponseUtil.error(res, 'A signed-in benfek or quiz code is required', 400);
      }

      const existing = await this.prisma.benfekGamePoint.findFirst({ where });
      const gamePoints = existing
        ? await this.prisma.benfekGamePoint.update({
            where: { id: existing.id },
            data: {
              points: data.points,
              email: data.email,
              phone: data.phone,
              quizCode: data.quizCode,
              metadata: data.metadata,
            },
          })
        : await this.prisma.benfekGamePoint.create({
            data: {
              userId,
              quizCode: data.quizCode,
              email: data.email,
              phone: data.phone,
              points: data.points,
              metadata: data.metadata,
            },
          });

      if (userId && data.quizCode) {
        await this.prisma.quizCode.updateMany({
          where: { code: data.quizCode },
          data: {
            usedBy: userId,
            isUsed: true,
            usedAt: new Date(),
          },
        });
      }

      return ResponseUtil.success(res, { gamePoints }, 'Game points saved');
    } catch (error) {
      if (error instanceof ZodError) return ResponseUtil.error(res, 'Validation failed', 400, error);
      return ResponseUtil.error(res, 'Failed to save game points', 500, error);
    }
  };

  getMyGamePoints = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const gamePoints = await this.prisma.benfekGamePoint.findUnique({
        where: { userId: req.user.id },
      });

      return ResponseUtil.success(res, { gamePoints }, 'Game points retrieved');
    } catch (error) {
      return ResponseUtil.error(res, 'Failed to retrieve game points', 500, error);
    }
  };

  requestInvoice = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await this.invoices.request(req.user.id, req.body);
      return ResponseUtil.success(res, result, 'Invoice notification request saved', 202);
    } catch (error) {
      return ResponseUtil.error(res, error instanceof AppError ? error.message : 'Unable to request invoice',
        error instanceof AppError ? error.statusCode : error instanceof ZodError ? 400 : 500);
    }
  };

  getInvoice = async (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      return ResponseUtil.success(res, { invoice: await this.invoices.read(req.user.id, String(req.params.id), req.query.token) });
    } catch (error) {
      return ResponseUtil.error(res, error instanceof AppError ? error.message : 'Unable to load invoice',
        error instanceof AppError ? error.statusCode : 500);
    }
  };
}
