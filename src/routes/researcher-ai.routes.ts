import { NextFunction, Request, Response, Router } from 'express';
import { Container } from 'inversify';
import { PrismaClient } from '@prisma/client';
import { z, ZodError } from 'zod';
import { AuthenticatedRequest } from '../types/auth.types';
import { ResponseUtil } from '../utilities/response.utility';
import { NotificationWorkflowService } from '../services/notification-workflow.service';
import { ResearcherAiService } from '../services/researcher-ai.service';
import type { DraftPackProposal } from '../services/researcher-clinical-engine.service';

const idSchema = z.coerce.number().int().positive();

const generateDraftSchema = z.object({
  code: z.string().trim().min(2).max(64),
  provider: z.enum(['auto', 'gemini', 'openai', 'anthropic', 'deterministic']).optional(),
});

const draftItemSchema = z.object({
  supplementId: z.coerce.number().int().positive(),
  name: z.string().trim().min(1).max(191),
  quantity: z.coerce.number().int().min(1).max(24),
  unitPriceKobo: z.coerce.number().int().nonnegative(),
  lineTotalKobo: z.coerce.number().int().nonnegative().optional().default(0),
  dosageForm: z.string().nullable().optional().default(null),
  verifiedStatus: z.string().optional().default('unverified'),
  doseAmount: z.string().trim().min(1).max(100),
  doseFrequency: z.string().trim().min(1).max(100),
  doseTiming: z.string().trim().min(1).max(120),
  durationDays: z.coerce.number().int().min(1).max(365).default(30),
  dosingNotes: z.string().max(500).nullable().optional().default(null),
  rationale: z.string().max(1000).optional().default(''),
  evidenceRefs: z.array(z.object({
    id: z.string(),
    title: z.string(),
    source: z.string(),
    url: z.string().url(),
  })).optional().default([]),
});

const draftPackSchema = z.object({
  packId: z.enum(['economic', 'doctors_choice', 'premium_offer']),
  packName: z.string().trim().min(1).max(100),
  rationale: z.string().max(1500).optional().default(''),
  budgetMinKobo: z.number().int().nullable().optional().default(null),
  budgetMaxKobo: z.number().int().nullable().optional().default(null),
  computedTotalKobo: z.number().int().nonnegative().optional().default(0),
  withinBudget: z.boolean().optional().default(true),
  budgetStatus: z.enum(['within_budget', 'below_budget', 'over_budget', 'no_budget_set']).optional().default('no_budget_set'),
  budgetOverrideReason: z.string().max(500).nullable().optional().default(null),
  items: z.array(draftItemSchema),
  nutrientTotals: z.array(z.any()).optional().default([]),
});

const updateDraftSchema = z.object({
  draftPacks: z.array(draftPackSchema).min(1).max(3),
});

const approveSchema = z.object({
  approvalNotes: z.string().trim().max(1000).optional(),
});

const dispatchSchema = z.object({
  packIds: z.array(z.enum(['economic', 'doctors_choice', 'premium_offer'])).optional(),
});

const credentialSubmitSchema = z.object({
  licenseNumber: z.string().trim().min(3).max(128),
  issuingBody: z.string().trim().min(2).max(128).optional().default('PCN'),
  expiresAt: z.coerce.date().nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

const credentialVerifySchema = z.object({
  status: z.enum(['verified', 'revoked']),
  expiresAt: z.coerce.date().nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

const clinicalProfileSchema = z.object({
  servingSize: z.string().trim().max(120).nullable().optional(),
  packSize: z.coerce.number().int().positive().max(10000).nullable().optional(),
  dosageForm: z.string().trim().max(80).nullable().optional(),
  activeIngredients: z.array(z.object({
    name: z.string().trim().min(1).max(120),
    amount: z.coerce.number().nonnegative(),
    unit: z.string().trim().min(1).max(32),
    dailyValuePercent: z.coerce.number().nonnegative().nullable().optional(),
  })).optional(),
  allergens: z.array(z.string().trim().min(1).max(80)).optional(),
  warnings: z.array(z.string().trim().min(1).max(300)).optional(),
  contraindications: z.array(z.string().trim().min(1).max(300)).optional(),
  targetTags: z.array(z.string().trim().min(1).max(80)).optional(),
  labelSource: z.string().trim().max(191).nullable().optional(),
  verifiedStatus: z.enum(['unverified', 'verified', 'flagged']).optional(),
});

const outsideProductSchema = z.object({
  sessionId: z.coerce.number().int().positive().optional(),
  quizCode: z.string().trim().min(2).max(64),
  productName: z.string().trim().min(2).max(191),
  activeIngredient: z.string().trim().min(2).max(191),
  suggestedDose: z.string().trim().max(191).optional(),
  rationale: z.string().trim().min(5).max(1500),
  estimatedPriceNaira: z.coerce.number().nonnegative().nullable().optional(),
});

export function createResearcherAiRoutes(container: Container): Router {
  const router = Router();
  const prisma = container.get<PrismaClient>('PrismaClient');
  const workflows = container.get(NotificationWorkflowService);
  const service = new ResearcherAiService(prisma, workflows);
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

  router.get('/eligibility', run(async (req, res) =>
    ResponseUtil.success(res, await service.getApprovalEligibility(userId(req))),
  ));
  router.get('/providers', run(async (req, res) =>
    ResponseUtil.success(res, await service.getConfiguredProviders(userId(req))),
  ));

  router.post('/credentials', run(async (req, res) => {
    const body = credentialSubmitSchema.parse(req.body);
    return ResponseUtil.success(res, await service.submitPharmacistCredential(userId(req), body), 'Pharmacist credential submitted for verification', 201);
  }));
  router.get('/credentials', run(async (req, res) =>
    ResponseUtil.success(res, { items: await service.listCredentials(userId(req)) }),
  ));
  router.patch('/credentials/:userId', run(async (req, res) => {
    const body = credentialVerifySchema.parse(req.body);
    return ResponseUtil.success(res, await service.verifyPharmacistCredential(userId(req), idSchema.parse(req.params.userId), body), 'Pharmacist credential updated');
  }));

  router.put('/supplements/:supplementId/clinical-profile', run(async (req, res) => {
    const body = clinicalProfileSchema.parse(req.body);
    return ResponseUtil.success(
      res,
      await service.upsertClinicalProfile(userId(req), idSchema.parse(req.params.supplementId), body),
      'Clinical profile saved',
    );
  }));

  router.post('/sessions', run(async (req, res) => {
    const key = req.get('Idempotency-Key')?.trim();
    if (!key || key.length > 100) {
      return ResponseUtil.error(res, 'An Idempotency-Key header is required.', 400);
    }
    const body = generateDraftSchema.parse(req.body);
    return ResponseUtil.success(
      res,
      await service.generateDraftSession(userId(req), body.code, key, body.provider),
      'AI draft session created',
      201,
    );
  }));
  router.get('/sessions/by-code/:code', run(async (req, res) =>
    ResponseUtil.success(res, { items: await service.listSessionsForCode(userId(req), String(req.params.code || '')) }),
  ));
  router.patch('/sessions/:id', run(async (req, res) => {
    const body = updateDraftSchema.parse(req.body);
    return ResponseUtil.success(
      res,
      await service.updateDraftSession(userId(req), idSchema.parse(req.params.id), body.draftPacks as unknown as DraftPackProposal[]),
      'AI draft updated',
    );
  }));
  router.post('/sessions/:id/submit-review', run(async (req, res) =>
    ResponseUtil.success(res, await service.submitForReview(userId(req), idSchema.parse(req.params.id)), 'Draft submitted for clinical review'),
  ));
  router.post('/sessions/:id/approve', run(async (req, res) => {
    const body = approveSchema.parse(req.body || {});
    return ResponseUtil.success(
      res,
      await service.approveSession(userId(req), idSchema.parse(req.params.id), body.approvalNotes),
      'Draft clinically approved',
    );
  }));
  router.post('/sessions/:id/dispatch', run(async (req, res) => {
    const body = dispatchSchema.parse(req.body || {});
    return ResponseUtil.success(
      res,
      await service.dispatchApprovedSession(userId(req), idSchema.parse(req.params.id), body.packIds),
      'Approved packs dispatched',
    );
  }));

  router.get('/outside-gallery-requests', run(async (req, res) =>
    ResponseUtil.success(res, {
      items: await service.listOutsideGalleryRequests(userId(req), req.query.code ? String(req.query.code) : undefined),
    }),
  ));
  router.post('/outside-gallery-requests', run(async (req, res) => {
    const body = outsideProductSchema.parse(req.body);
    return ResponseUtil.success(res, await service.createOutsideGalleryRequest(userId(req), body), 'Outside-gallery product requested', 201);
  }));

  return router;
}
