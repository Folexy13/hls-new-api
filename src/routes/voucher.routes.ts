import { NextFunction, Request, Response, Router } from 'express';
import { Container } from 'inversify';
import { PrismaClient } from '@prisma/client';
import { z, ZodError } from 'zod';
import { AuthGuard } from '../middlewares/auth.guard';
import { AuthenticatedRequest } from '../types/auth.types';
import { ResponseUtil } from '../utilities/response.utility';
import { VoucherService } from '../services/voucher.service';
import { VoucherRedemptionService } from '../services/voucher-redemption.service';

const idSchema = z.coerce.number().int().positive();
const urlSchema = z.string().trim().url().refine((url) => /^https?:\/\//i.test(url), 'Use an http or https URL.');
const handleSchema = z.string().trim().min(1).max(100).refine((value) => /[a-z0-9]/i.test(value), 'Enter a valid handle.');
const submitSchema = z.object({ handle: handleSchema, confirmed: z.literal(true) });
const taskSchema = z.object({
  platform: z.enum(['Instagram', 'Facebook', 'TikTok', 'YouTube']),
  title: z.string().trim().min(3).max(191),
  destinationUrl: urlSchema,
  endsAt: z.coerce.date(),
  participantLimit: z.coerce.number().int().min(1).max(1000000),
  isOpen: z.boolean().optional(),
});
const rejectSchema = z.object({ reason: z.string().trim().max(500).optional() });
const reasonRequiredSchema = z.object({ reason: z.string().trim().min(3).max(500) });
const settingsSchema = z.object({
  registrationRewardEnabled: z.boolean().optional(),
  registrationRewardKobo: z.coerce.number().int().min(0).max(50000000).optional(),
  registrationRequiresApproval: z.boolean().optional(),
  manualLoadingEnabled: z.boolean().optional(),
  pendingCountsTowardCapacity: z.boolean().optional(),
}).strict();
const manualCreditSchema = z.object({
  userId: z.coerce.number().int().positive().optional(),
  email: z.string().trim().email().optional(),
  amountKobo: z.coerce.number().int().positive().max(50000000),
  reason: z.string().trim().min(3).max(500),
}).refine((data) => Boolean(data.userId || data.email), 'Provide either userId or email.');

const invitationSchema = z.object({
  pharmacyName: z.string().trim().min(2).max(191),
  pharmacyPhone: z.string().trim().max(64).optional(),
  pharmacyEmail: z.string().trim().email().optional().or(z.literal('')),
  pharmacyUserId: z.coerce.number().int().positive().optional(),
});
const linkCodeSchema = z.object({ code: z.string().trim().min(4).max(32) });

const redeemSchema = z.object({
  supplementId: z.coerce.number().int().positive().optional(),
  medicationName: z.string().trim().min(2).max(191).optional(),
  itemCategory: z.string().trim().min(2).max(64).optional(),
  quantity: z.coerce.number().int().min(1).max(100).optional(),
  totalAmountKobo: z.coerce.number().int().positive().max(500000000).optional(),
  voucherAmountKobo: z.coerce.number().int().positive().max(500000000),
});
const confirmPaymentSchema = z.object({
  paymentMethod: z.enum(['cash', 'bank_transfer', 'pos', 'paystack']),
  paymentRef: z.string().trim().max(128).optional(),
});
const settleSchema = z.object({
  settlementRef: z.string().trim().max(128).optional(),
});
const pushSubscriptionSchema = z.object({
  endpoint: z.string().trim().min(10).max(500),
  p256dh: z.string().trim().max(255).optional(),
  auth: z.string().trim().max(255).optional(),
  channel: z.enum(['web_push', 'onesignal', 'browser']).optional(),
});

const requireIdempotencyKey = (req: Request, res: Response): string | null => {
  const key = req.get('Idempotency-Key')?.trim();
  if (!key || key.length > 100) {
    ResponseUtil.error(res, 'An Idempotency-Key header is required.', 400);
    return null;
  }
  return key;
};

export function createVoucherRoutes(container: Container, admin = false) {
  const scopedRouter = Router();
  const prisma = container.get<PrismaClient>('PrismaClient');
  const service = new VoucherService(prisma);
  const redemptionService = new VoucherRedemptionService(prisma, service);
  const auth = container.get(AuthGuard);
  const userId = (req: Request) => (req as AuthenticatedRequest).user.id;

  const run = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof ZodError) {
        return ResponseUtil.error(res, error.issues[0]?.message || 'Check your input and try again.', 400);
      }
      next(error);
    }
  };

  scopedRouter.use(auth.verify());

  if (admin) {
    scopedRouter.use(async (req, _res, next) => {
      try {
        await service.authorize(userId(req), 'admin');
        next();
      } catch (error) {
        next(error);
      }
    });

    scopedRouter.get('/tasks', run(async (req, res) => {
      const data = await service.adminTasks({
        page: req.query.page,
        limit: req.query.limit,
        platform: req.query.platform ? String(req.query.platform) : undefined,
        isOpen: req.query.isOpen !== undefined ? String(req.query.isOpen) : undefined,
        q: req.query.q ? String(req.query.q) : undefined,
      });
      return ResponseUtil.success(res, data);
    }));
    scopedRouter.post('/tasks', run(async (req, res) =>
      ResponseUtil.success(res, await service.saveTask(userId(req), taskSchema.parse(req.body)), 'Voucher task created', 201),
    ));
    scopedRouter.patch('/tasks/:id', run(async (req, res) =>
      ResponseUtil.success(res, await service.saveTask(userId(req), taskSchema.parse(req.body), idSchema.parse(req.params.id)), 'Voucher task updated'),
    ));

    scopedRouter.get('/submissions', run(async (req, res) => {
      const data = await service.submissions({
        page: req.query.page,
        limit: req.query.limit,
        status: req.query.status ? String(req.query.status) : undefined,
        platform: req.query.platform ? String(req.query.platform) : undefined,
        q: req.query.q ? String(req.query.q) : undefined,
      });
      return ResponseUtil.success(res, data);
    }));
    scopedRouter.post('/submissions/:id/approve', run(async (req, res) =>
      ResponseUtil.success(res, await service.review(userId(req), idSchema.parse(req.params.id), true)),
    ));
    scopedRouter.post('/submissions/:id/reject', run(async (req, res) =>
      ResponseUtil.success(res, await service.review(userId(req), idSchema.parse(req.params.id), false, rejectSchema.parse(req.body || {}).reason)),
    ));

    scopedRouter.get('/registration-claims', run(async (req, res) => {
      const data = await service.registrationClaims({
        page: req.query.page,
        limit: req.query.limit,
        status: req.query.status ? String(req.query.status) : undefined,
        q: req.query.q ? String(req.query.q) : undefined,
      });
      return ResponseUtil.success(res, data);
    }));
    scopedRouter.post('/registration-claims/:id/approve', run(async (req, res) =>
      ResponseUtil.success(res, await service.reviewRegistrationClaim(userId(req), idSchema.parse(req.params.id), true)),
    ));
    scopedRouter.post('/registration-claims/:id/reject', run(async (req, res) =>
      ResponseUtil.success(res, await service.reviewRegistrationClaim(userId(req), idSchema.parse(req.params.id), false, rejectSchema.parse(req.body || {}).reason)),
    ));

    scopedRouter.get('/ledger', run(async (req, res) => {
      const data = await service.adminLedger({
        page: req.query.page,
        limit: req.query.limit,
        entryType: req.query.entryType ? String(req.query.entryType) : undefined,
        userId: req.query.userId,
        q: req.query.q ? String(req.query.q) : undefined,
      });
      return ResponseUtil.success(res, data);
    }));
    scopedRouter.post('/ledger/:id/reverse', run(async (req, res) => {
      const key = requireIdempotencyKey(req, res);
      if (!key) return;
      const body = reasonRequiredSchema.parse(req.body);
      return ResponseUtil.success(res, await service.reverseLedgerEntry(userId(req), idSchema.parse(req.params.id), body.reason, key), 'Voucher credit reversed');
    }));
    scopedRouter.post('/manual-credit', run(async (req, res) => {
      const key = requireIdempotencyKey(req, res);
      if (!key) return;
      const body = manualCreditSchema.parse(req.body);
      return ResponseUtil.success(res, await service.manualCredit(userId(req), body, key), 'Manual voucher credit added', 201);
    }));

    scopedRouter.get('/redemptions', run(async (req, res) => {
      const data = await redemptionService.listRedemptions({}, {
        page: req.query.page,
        limit: req.query.limit,
        status: req.query.status ? String(req.query.status) : undefined,
        settlementStatus: req.query.settlementStatus ? String(req.query.settlementStatus) : undefined,
        q: req.query.q ? String(req.query.q) : undefined,
      });
      return ResponseUtil.success(res, data);
    }));
    scopedRouter.post('/redemptions/:id/confirm-payment', run(async (req, res) => {
      const body = confirmPaymentSchema.parse(req.body);
      return ResponseUtil.success(res, await redemptionService.confirmRemainingPayment(userId(req), 'admin', idSchema.parse(req.params.id), body), 'Remaining payment confirmed');
    }));
    scopedRouter.post('/redemptions/:id/settle', run(async (req, res) => {
      const body = settleSchema.parse(req.body || {});
      return ResponseUtil.success(res, await redemptionService.settleRedemption(userId(req), idSchema.parse(req.params.id), body.settlementRef), 'Redemption settled to pharmacy');
    }));
    scopedRouter.post('/redemptions/:id/refund', run(async (req, res) => {
      const body = reasonRequiredSchema.parse(req.body);
      return ResponseUtil.success(res, await redemptionService.refundRedemption(userId(req), idSchema.parse(req.params.id), body.reason), 'Voucher redemption refunded');
    }));

    scopedRouter.get('/settings', run(async (_req, res) => ResponseUtil.success(res, await service.getSettings())));
    scopedRouter.patch('/settings', run(async (req, res) =>
      ResponseUtil.success(res, await service.updateSettings(userId(req), settingsSchema.parse(req.body)), 'Voucher settings updated'),
    ));

    return scopedRouter;
  }

  // Principal/Pharmacy voucher routes (/api/v2/voucher/principal/...)
  const principalRouter = Router();
  principalRouter.use(async (req, _res, next) => {
    try {
      await service.authorize(userId(req), 'principal');
      next();
    } catch (error) {
      next(error);
    }
  });
  principalRouter.get('/invitations', run(async (req, res) => {
    const data = await redemptionService.listPrincipalInvitations(userId(req), {
      page: req.query.page,
      limit: req.query.limit,
      status: req.query.status ? String(req.query.status) : undefined,
    });
    return ResponseUtil.success(res, data);
  }));
  principalRouter.post('/invitations/:id/accept', run(async (req, res) =>
    ResponseUtil.success(res, await redemptionService.acceptPharmacyInvitation(userId(req), { invitationId: idSchema.parse(req.params.id) }), 'Pharmacy invitation linked'),
  ));
  principalRouter.post('/invitations/link-code', run(async (req, res) => {
    const body = linkCodeSchema.parse(req.body);
    return ResponseUtil.success(res, await redemptionService.acceptPharmacyInvitation(userId(req), { code: body.code }), 'Pharmacy invitation linked');
  }));
  principalRouter.get('/redemptions', run(async (req, res) => {
    const data = await redemptionService.listRedemptions({ pharmacyUserId: userId(req) }, {
      page: req.query.page,
      limit: req.query.limit,
      status: req.query.status ? String(req.query.status) : undefined,
      settlementStatus: req.query.settlementStatus ? String(req.query.settlementStatus) : undefined,
      q: req.query.q ? String(req.query.q) : undefined,
    });
    return ResponseUtil.success(res, data);
  }));
  principalRouter.post('/redemptions/:id/confirm-payment', run(async (req, res) => {
    const body = confirmPaymentSchema.parse(req.body);
    return ResponseUtil.success(res, await redemptionService.confirmRemainingPayment(userId(req), 'principal', idSchema.parse(req.params.id), body), 'Remaining payment confirmed');
  }));
  scopedRouter.use('/principal', principalRouter);

  // Benfek voucher routes (/api/v2/voucher/...)
  scopedRouter.use(async (req, _res, next) => {
    try {
      await service.authorize(userId(req), 'benfek');
      next();
    } catch (error) {
      next(error);
    }
  });

  scopedRouter.get('/summary', run(async (req, res) => ResponseUtil.success(res, await service.summary(userId(req)))));
  scopedRouter.get('/eligibility', run(async (req, res) => ResponseUtil.success(res, await redemptionService.eligibility(userId(req)))));
  scopedRouter.get('/tasks', run(async (req, res) => {
    const data = await service.tasks(userId(req), {
      page: req.query.page,
      limit: req.query.limit,
      platform: req.query.platform ? String(req.query.platform) : undefined,
      status: req.query.status ? String(req.query.status) : undefined,
      q: req.query.q ? String(req.query.q) : undefined,
    });
    return ResponseUtil.success(res, data);
  }));
  scopedRouter.get('/tasks/:id', run(async (req, res) => ResponseUtil.success(res, await service.task(userId(req), idSchema.parse(req.params.id)))));
  scopedRouter.post('/tasks/:id/open', run(async (req, res) => ResponseUtil.success(res, await service.open(userId(req), idSchema.parse(req.params.id)))));
  scopedRouter.post('/tasks/:id/submit', run(async (req, res) => {
    const key = requireIdempotencyKey(req, res);
    if (!key) return;
    const body = submitSchema.parse(req.body);
    return ResponseUtil.success(res, await service.submit(userId(req), idSchema.parse(req.params.id), body.handle, key));
  }));

  scopedRouter.get('/history', run(async (req, res) => {
    const data = await service.history(userId(req), {
      page: req.query.page,
      limit: req.query.limit,
      entryType: req.query.entryType ? String(req.query.entryType) : undefined,
    });
    return ResponseUtil.success(res, data);
  }));

  scopedRouter.get('/pharmacies', run(async (req, res) =>
    ResponseUtil.success(res, { items: await redemptionService.searchPharmacies(req.query.q ? String(req.query.q) : undefined) }),
  ));
  scopedRouter.post('/pharmacy-invitations', run(async (req, res) => {
    const body = invitationSchema.parse(req.body);
    return ResponseUtil.success(
      res,
      await redemptionService.createPharmacyInvitation(userId(req), {
        pharmacyName: body.pharmacyName,
        pharmacyPhone: body.pharmacyPhone || undefined,
        pharmacyEmail: body.pharmacyEmail || undefined,
        pharmacyUserId: body.pharmacyUserId,
      }),
      'Pharmacy invitation created',
      201,
    );
  }));

  scopedRouter.get('/medications', run(async (req, res) =>
    ResponseUtil.success(res, await redemptionService.redeemableMedications(userId(req), req.query.q ? String(req.query.q) : undefined)),
  ));
  scopedRouter.get('/redemptions', run(async (req, res) => {
    const data = await redemptionService.listRedemptions({ benfekId: userId(req) }, {
      page: req.query.page,
      limit: req.query.limit,
      status: req.query.status ? String(req.query.status) : undefined,
    });
    return ResponseUtil.success(res, data);
  }));
  scopedRouter.post('/redeem', run(async (req, res) => {
    const key = requireIdempotencyKey(req, res);
    if (!key) return;
    const body = redeemSchema.parse(req.body);
    return ResponseUtil.success(res, await redemptionService.redeem(userId(req), body, key), 'Medication voucher redeemed', 201);
  }));

  scopedRouter.get('/push-config', run(async (req, res) => ResponseUtil.success(res, await service.getPushStatus(userId(req)))));
  scopedRouter.post('/push-subscription', run(async (req, res) => {
    const body = pushSubscriptionSchema.parse(req.body);
    return ResponseUtil.success(res, await service.savePushSubscription(userId(req), body), 'Push notification preference saved', 201);
  }));
  scopedRouter.delete('/push-subscription', run(async (req, res) => {
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : undefined;
    return ResponseUtil.success(res, await service.removePushSubscription(userId(req), endpoint), 'Push notification preference removed');
  }));

  return scopedRouter;
}
