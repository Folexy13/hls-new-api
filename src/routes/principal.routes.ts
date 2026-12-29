import { Router } from 'express';
import { Container } from 'inversify';
import { PrismaClient } from '@prisma/client';
import { z, ZodError } from 'zod';
import { AuthGuard } from '../middlewares/auth.guard';
import { PrincipalController } from '../controllers/principal.controller';
import { authenticatedHandler, ResponseUtil } from '../utilities/response.utility';
import { VoucherService } from '../services/voucher.service';
import { VoucherRedemptionService } from '../services/voucher-redemption.service';

const recordPurchaseSchema = z.object({
  supplementId: z.coerce.number().int().positive(),
  quantity: z.coerce.number().int().min(1).max(1000),
  benfekEmail: z.string().trim().email().optional().or(z.literal('')),
  paymentMethod: z.enum(['cash', 'bank_transfer', 'pos']),
  notes: z.string().trim().max(500).optional(),
});

export const createPrincipalRoutes = (container: Container): Router => {
  const router = Router();
  const authGuard = container.get(AuthGuard);
  const principalController = container.get(PrincipalController);
  const prisma = container.get<PrismaClient>('PrismaClient');
  const voucherService = new VoucherService(prisma);
  const redemptionService = new VoucherRedemptionService(prisma, voucherService);

  // Principals sign themselves up through /auth/register; creating one directly is for admins.
  router.post('/', authGuard.verify(), authenticatedHandler(principalController.createPrincipal.bind(principalController)));
  router.get('/me', authGuard.verify(), authenticatedHandler(principalController.getMe.bind(principalController)));
  router.put('/me', authGuard.verify(), authenticatedHandler(principalController.updateMe.bind(principalController)));
  router.get('/me/income-summary', authGuard.verify(), authenticatedHandler(principalController.getIncomeSummary.bind(principalController)));
  router.get('/me/purchases', authGuard.verify(), authenticatedHandler(async (req, res) => {
    try {
      await voucherService.authorize(req.user.id, 'principal');
      const data = await redemptionService.listPrincipalPurchases(req.user.id, {
        page: req.query.page,
        limit: req.query.limit,
        status: req.query.status ? String(req.query.status) : undefined,
        q: req.query.q ? String(req.query.q) : undefined,
      });
      return ResponseUtil.success(res, data);
    } catch (error: any) {
      return ResponseUtil.error(res, error?.message || 'Failed to load purchases', error?.statusCode || 500);
    }
  }));
  router.post('/me/purchases', authGuard.verify(), authenticatedHandler(async (req, res) => {
    try {
      await voucherService.authorize(req.user.id, 'principal');
      const body = recordPurchaseSchema.parse(req.body);
      const created = await redemptionService.recordPrincipalPurchase(req.user.id, {
        supplementId: body.supplementId,
        quantity: body.quantity,
        benfekEmail: body.benfekEmail || undefined,
        paymentMethod: body.paymentMethod,
        notes: body.notes,
      });
      return ResponseUtil.success(res, created, 'Purchase recorded', 201);
    } catch (error: any) {
      if (error instanceof ZodError) {
        return ResponseUtil.error(res, error.issues[0]?.message || 'Check purchase details and try again.', 400);
      }
      return ResponseUtil.error(res, error?.message || 'Failed to record purchase', error?.statusCode || 500);
    }
  }));
  router.get('/me/notifications', authGuard.verify(), authenticatedHandler(principalController.getNotificationSummary.bind(principalController)));
  router.patch('/me/notifications/read-all', authGuard.verify(), authenticatedHandler(principalController.markAllNotificationsRead.bind(principalController)));
  router.patch('/me/notifications/:id/read', authGuard.verify(), authenticatedHandler(principalController.markNotificationRead.bind(principalController)));
  router.delete('/me/notifications/:id', authGuard.verify(), authenticatedHandler(principalController.deleteNotification.bind(principalController)));
  router.post('/me/credits/:id/resolve', authGuard.verify(), authenticatedHandler(principalController.resolveCredit.bind(principalController)));
  router.post('/benfeks', authGuard.verify(), authenticatedHandler(principalController.createBenfek.bind(principalController)));
  router.get('/me/benfeks', authGuard.verify(), authenticatedHandler(principalController.getMyBenfeks.bind(principalController)));
  router.get('/', authGuard.verify(), authenticatedHandler(principalController.getPrincipals.bind(principalController)));
  router.get('/:id', authGuard.verify(), authenticatedHandler(principalController.getPrincipalById.bind(principalController)));
  router.put('/:id', authGuard.verify(), authenticatedHandler(principalController.updatePrincipal.bind(principalController)));
  router.delete('/:id', authGuard.verify(), authenticatedHandler(principalController.deletePrincipal.bind(principalController)));

  return router;
};
