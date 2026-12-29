import { createHash } from 'crypto';
import { unavailableReason } from '../utilities/product-availability.utility';
import { Prisma, PrismaClient } from '@prisma/client';
import { AppError } from '../utilities/errors';
import { NotificationWorkflowService } from './notification-workflow.service';
import {
  ActiveIngredientSpec,
  computeApprovalSnapshotHash,
  DraftPackProposal,
  evaluateClinicalSafety,
  GalleryProductInput,
  generateClinicalDrafts,
  listConfiguredAiProviders,
  PiiStrippedBenfekInput,
  stripBenfekPii,
} from './researcher-clinical-engine.service';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

const BLOCKING_SAFETY_CODES = new Set([
  'PRODUCT_NOT_IN_GALLERY',
  'PRODUCT_EXPIRED',
  'PRODUCT_UNAVAILABLE',
  'ALLERGEN_CONFLICT',
  'ALLERGEN_MARINE_OMEGA3',
  'EXCEEDS_UPPER_LIMIT',
]);

export class ResearcherAiService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly notificationWorkflows?: NotificationWorkflowService,
  ) {}

  async assertResearcher(userId: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, researcherType: true, firstName: true, lastName: true, email: true },
    });
    if (!user || user.role !== 'researcher') {
      throw new AppError('Researcher permission is required for this clinical workspace action.', 403, 'FORBIDDEN');
    }
    return user;
  }

  async assertAdmin(userId: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true },
    });
    if (!user || user.role !== 'admin') {
      throw new AppError('Administrator permission is required to verify pharmacist credentials.', 403, 'FORBIDDEN');
    }
    return user;
  }

  async getApprovalEligibility(userId: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        researcherType: true,
        pharmacistCredential: true,
      },
    });
    const isResearcher = user?.role === 'researcher';
    const cred = user?.pharmacistCredential || null;
    const isNotExpired = !cred?.expiresAt || new Date(cred.expiresAt).getTime() > Date.now();
    const hasVerifiedPharmacistCredential = Boolean(cred && cred.status === 'verified' && isNotExpired);
    return {
      isResearcher,
      hasVerifiedPharmacistCredential,
      canClinicallyApprove: isResearcher && hasVerifiedPharmacistCredential,
      credential: cred
        ? {
            id: cred.id,
            licenseNumber: cred.licenseNumber,
            issuingBody: cred.issuingBody,
            status: isNotExpired ? cred.status : 'expired',
            verifiedAt: cred.verifiedAt?.toISOString() || null,
            expiresAt: cred.expiresAt?.toISOString() || null,
            notes: cred.notes,
          }
        : null,
    };
  }

  async assertVerifiedPharmacistResearcher(userId: number) {
    const eligibility = await this.getApprovalEligibility(userId);
    if (!eligibility.canClinicallyApprove) {
      throw new AppError(
        'Clinical approval requires both active researcher permission and a verified, non-expired pharmacist credential.',
        403,
        'PHARMACIST_CREDENTIAL_REQUIRED',
      );
    }
    return eligibility;
  }

  async submitPharmacistCredential(
    userId: number,
    input: { licenseNumber: string; issuingBody?: string; expiresAt?: Date | null; notes?: string | null },
  ) {
    await this.assertResearcher(userId);
    const saved = await this.prisma.pharmacistCredential.upsert({
      where: { userId },
      create: {
        userId,
        licenseNumber: input.licenseNumber.trim(),
        issuingBody: input.issuingBody?.trim() || 'PCN',
        status: 'pending',
        expiresAt: input.expiresAt || null,
        notes: input.notes?.trim() || null,
      },
      update: {
        licenseNumber: input.licenseNumber.trim(),
        issuingBody: input.issuingBody?.trim() || 'PCN',
        status: 'pending',
        verifiedBy: null,
        verifiedAt: null,
        expiresAt: input.expiresAt || null,
        notes: input.notes?.trim() || null,
      },
    });
    return saved;
  }

  async verifyPharmacistCredential(
    adminId: number,
    targetUserId: number,
    input: { status: 'verified' | 'revoked'; expiresAt?: Date | null; notes?: string | null },
  ) {
    await this.assertAdmin(adminId);
    const existing = await this.prisma.pharmacistCredential.findUnique({ where: { userId: targetUserId } });
    if (!existing) throw new AppError('Pharmacist credential submission not found.', 404, 'NOT_FOUND');

    return this.prisma.pharmacistCredential.update({
      where: { userId: targetUserId },
      data: {
        status: input.status,
        verifiedBy: input.status === 'verified' ? adminId : null,
        verifiedAt: input.status === 'verified' ? new Date() : null,
        ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      },
    });
  }

  async listCredentials(adminId: number) {
    await this.assertAdmin(adminId);
    return this.prisma.pharmacistCredential.findMany({
      orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
      include: {
        user: { select: { id: true, firstName: true, lastName: true, email: true, role: true, researcherType: true } },
      },
    });
  }

  private mapGalleryProduct(raw: any): GalleryProductInput {
    const profile = raw.clinicalProfile || null;
    return {
      id: raw.id,
      name: raw.name,
      description: raw.description || '',
      price: Number(raw.price || 0),
      stock: Number(raw.stock || 0),
      category: raw.category || null,
      manufacturer: raw.manufacturer || null,
      strength: raw.strength || null,
      dosageForm: raw.dosageForm || null,
      expiryDate: raw.expiryDate || null,
      status: raw.status || 'in_stock',
      tags: raw.tags && typeof raw.tags === 'object' ? (raw.tags as Record<string, string[]>) : null,
      clinicalProfile: profile
        ? {
            servingSize: profile.servingSize || null,
            packSize: profile.packSize ?? null,
            dosageForm: profile.dosageForm || null,
            activeIngredients: Array.isArray(profile.activeIngredients) ? (profile.activeIngredients as ActiveIngredientSpec[]) : [],
            allergens: Array.isArray(profile.allergens) ? (profile.allergens as string[]) : [],
            warnings: Array.isArray(profile.warnings) ? (profile.warnings as string[]) : [],
            contraindications: Array.isArray(profile.contraindications) ? (profile.contraindications as string[]) : [],
            targetTags: Array.isArray(profile.targetTags) ? (profile.targetTags as string[]) : [],
            labelSource: profile.labelSource || null,
            verifiedStatus: profile.verifiedStatus || 'unverified',
            verifiedAt: profile.verifiedAt || null,
          }
        : null,
    };
  }

  private async loadLiveGallery(ids?: number[]): Promise<GalleryProductInput[]> {
    const rows = await this.prisma.supplement.findMany({
      where: ids?.length ? { id: { in: ids } } : undefined,
      include: { clinicalProfile: true },
      orderBy: { createdAt: 'desc' },
      take: ids?.length ? ids.length : 250,
    });
    return rows.map((row) => this.mapGalleryProduct(row));
  }

  async upsertClinicalProfile(
    actorId: number,
    supplementId: number,
    input: {
      servingSize?: string | null;
      packSize?: number | null;
      dosageForm?: string | null;
      activeIngredients?: ActiveIngredientSpec[];
      allergens?: string[];
      warnings?: string[];
      contraindications?: string[];
      targetTags?: string[];
      labelSource?: string | null;
      verifiedStatus?: 'unverified' | 'verified' | 'flagged';
    },
  ) {
    const actor = await this.prisma.user.findUnique({ where: { id: actorId }, select: { role: true } });
    if (!actor || !['researcher', 'admin'].includes(actor.role)) {
      throw new AppError('Researcher or admin permission is required to manage clinical profiles.', 403, 'FORBIDDEN');
    }
    if (input.verifiedStatus === 'verified' && actor.role !== 'admin') {
      await this.assertVerifiedPharmacistResearcher(actorId);
    }

    const supplement = await this.prisma.supplement.findUnique({ where: { id: supplementId }, select: { id: true } });
    if (!supplement) throw new AppError('Supplement not found.', 404, 'NOT_FOUND');

    return this.prisma.supplementClinicalProfile.upsert({
      where: { supplementId },
      create: {
        supplementId,
        servingSize: input.servingSize || null,
        packSize: input.packSize ?? null,
        dosageForm: input.dosageForm || null,
        activeIngredients: (input.activeIngredients || []) as unknown as Prisma.InputJsonValue,
        allergens: (input.allergens || []) as unknown as Prisma.InputJsonValue,
        warnings: (input.warnings || []) as unknown as Prisma.InputJsonValue,
        contraindications: (input.contraindications || []) as unknown as Prisma.InputJsonValue,
        targetTags: (input.targetTags || []) as unknown as Prisma.InputJsonValue,
        labelSource: input.labelSource || null,
        verifiedStatus: input.verifiedStatus || 'unverified',
        verifiedBy: input.verifiedStatus === 'verified' ? actorId : null,
        verifiedAt: input.verifiedStatus === 'verified' ? new Date() : null,
      },
      update: {
        ...(input.servingSize !== undefined ? { servingSize: input.servingSize } : {}),
        ...(input.packSize !== undefined ? { packSize: input.packSize } : {}),
        ...(input.dosageForm !== undefined ? { dosageForm: input.dosageForm } : {}),
        ...(input.activeIngredients !== undefined ? { activeIngredients: input.activeIngredients as unknown as Prisma.InputJsonValue } : {}),
        ...(input.allergens !== undefined ? { allergens: input.allergens as unknown as Prisma.InputJsonValue } : {}),
        ...(input.warnings !== undefined ? { warnings: input.warnings as unknown as Prisma.InputJsonValue } : {}),
        ...(input.contraindications !== undefined ? { contraindications: input.contraindications as unknown as Prisma.InputJsonValue } : {}),
        ...(input.targetTags !== undefined ? { targetTags: input.targetTags as unknown as Prisma.InputJsonValue } : {}),
        ...(input.labelSource !== undefined ? { labelSource: input.labelSource } : {}),
        ...(input.verifiedStatus !== undefined
          ? {
              verifiedStatus: input.verifiedStatus,
              verifiedBy: input.verifiedStatus === 'verified' ? actorId : null,
              verifiedAt: input.verifiedStatus === 'verified' ? new Date() : null,
            }
          : {}),
      },
    });
  }

  async getConfiguredProviders(actorId: number) {
    await this.assertResearcher(actorId);
    return listConfiguredAiProviders();
  }

  async generateDraftSession(actorId: number, rawCode: string, rawIdempotencyKey: string, preferredProvider?: string) {
    await this.assertResearcher(actorId);
    const quizCodeStr = rawCode.trim().toUpperCase();
    const idempotencyKey = hash(`ai-draft:${actorId}:${quizCodeStr}:${rawIdempotencyKey}`);

    const replay = await this.prisma.researcherAiSession.findUnique({
      where: { idempotencyKey },
      include: { auditEvents: { orderBy: { createdAt: 'desc' }, take: 20 } },
    });
    if (replay) return this.hydrateSession(replay);

    const quizCode = await this.prisma.quizCode.findUnique({ where: { code: quizCodeStr } });
    if (!quizCode) throw new AppError('Invalid benfek code.', 404, 'NOT_FOUND');
    if (!quizCode.isUsed) throw new AppError('Benfek has not completed registration.', 400, 'BENFEK_UNREGISTERED');

    const strippedInput = stripBenfekPii(quizCode as unknown as Record<string, unknown>);
    const gallery = await this.loadLiveGallery();
    const generated = await generateClinicalDrafts(strippedInput, gallery, preferredProvider);

    const created = await this.prisma.$transaction(async (tx) => {
      const session = await tx.researcherAiSession.create({
        data: {
          quizCode: quizCodeStr,
          createdById: actorId,
          idempotencyKey,
          provider: generated.provider,
          modelName: generated.modelName,
          status: generated.status,
          piiStrippedInput: strippedInput as unknown as Prisma.InputJsonValue,
          missingInfoQuestions: generated.missingInfoQuestions as unknown as Prisma.InputJsonValue,
          safetyFlags: generated.safetyFlags as unknown as Prisma.InputJsonValue,
          draftPacks: generated.packs as unknown as Prisma.InputJsonValue,
          outsideGallerySuggestions: generated.outsideGallerySuggestions as unknown as Prisma.InputJsonValue,
          version: 1,
        },
      });
      await tx.researcherAiAuditEvent.create({
        data: {
          sessionId: session.id,
          actorId,
          action: 'draft_generated',
          details: {
            provider: generated.provider,
            modelName: generated.modelName,
            status: generated.status,
            packCount: generated.packs.length,
            safetyFlagCount: generated.safetyFlags.length,
          },
        },
      });
      return tx.researcherAiSession.findUnique({
        where: { id: session.id },
        include: { auditEvents: { orderBy: { createdAt: 'desc' }, take: 20 } },
      });
    });

    return this.hydrateSession(created!);
  }

  async listSessionsForCode(actorId: number, rawCode: string) {
    await this.assertResearcher(actorId);
    const quizCode = rawCode.trim().toUpperCase();
    const sessions = await this.prisma.researcherAiSession.findMany({
      where: { quizCode },
      orderBy: { createdAt: 'desc' },
      take: 15,
      include: {
        createdBy: { select: { id: true, firstName: true, lastName: true, email: true } },
        approvedBy: { select: { id: true, firstName: true, lastName: true, email: true } },
        auditEvents: {
          orderBy: { createdAt: 'desc' },
          take: 25,
          include: { actor: { select: { id: true, firstName: true, lastName: true } } },
        },
      },
    });
    return Promise.all(sessions.map((session) => this.hydrateSession(session)));
  }

  private async hydrateSession(session: any) {
    const packs = (Array.isArray(session.draftPacks) ? session.draftPacks : []) as unknown as DraftPackProposal[];
    const itemIds = Array.from(new Set(packs.flatMap((p) => p.items.map((i) => i.supplementId))));
    const gallery = itemIds.length ? await this.loadLiveGallery(itemIds) : [];
    const galleryMap = new Map(gallery.map((g) => [g.id, g]));
    const liveHash = computeApprovalSnapshotHash(packs, galleryMap);
    const approvalValid = Boolean(
      session.status === 'approved' && session.approvalSnapshotHash && session.approvalSnapshotHash === liveHash,
    );

    return {
      id: session.id,
      quizCode: session.quizCode,
      provider: session.provider,
      modelName: session.modelName,
      status: session.status,
      version: session.version,
      piiStrippedInput: session.piiStrippedInput as PiiStrippedBenfekInput,
      missingInfoQuestions: Array.isArray(session.missingInfoQuestions) ? session.missingInfoQuestions : [],
      safetyFlags: Array.isArray(session.safetyFlags) ? session.safetyFlags : [],
      draftPacks: packs,
      outsideGallerySuggestions: Array.isArray(session.outsideGallerySuggestions) ? session.outsideGallerySuggestions : [],
      approvedBy: session.approvedBy || null,
      approvedById: session.approvedById,
      approvedAt: session.approvedAt?.toISOString?.() || session.approvedAt || null,
      approvalNotes: session.approvalNotes || null,
      approvalValid,
      dispatchedById: session.dispatchedById,
      dispatchedAt: session.dispatchedAt?.toISOString?.() || session.dispatchedAt || null,
      auditEvents: session.auditEvents || [],
      createdAt: session.createdAt?.toISOString?.() || session.createdAt,
      updatedAt: session.updatedAt?.toISOString?.() || session.updatedAt,
    };
  }

  async updateDraftSession(actorId: number, sessionId: number, editedPacks: DraftPackProposal[]) {
    await this.assertResearcher(actorId);
    const session = await this.prisma.researcherAiSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new AppError('AI draft session not found.', 404, 'NOT_FOUND');
    if (session.status === 'dispatched') {
      throw new AppError('Dispatched sessions cannot be modified; generate a new draft version instead.', 409, 'ALREADY_DISPATCHED');
    }

    const itemIds = Array.from(new Set(editedPacks.flatMap((p) => p.items.map((i) => i.supplementId))));
    const gallery = itemIds.length ? await this.loadLiveGallery(itemIds) : [];
    const galleryMap = new Map(gallery.map((g) => [g.id, g]));

    for (const id of itemIds) {
      if (!galleryMap.has(id)) {
        throw new AppError(`Supplement #${id} does not exist in the live gallery.`, 400, 'INVALID_PRODUCT');
      }
    }

    const input = session.piiStrippedInput as unknown as PiiStrippedBenfekInput;
    const evaluated = evaluateClinicalSafety(input, editedPacks, galleryMap);
    const newHash = computeApprovalSnapshotHash(evaluated.packs, galleryMap);

    const wasApproved = session.status === 'approved';
    const approvalInvalidated = wasApproved && session.approvalSnapshotHash !== newHash;
    const nextStatus = approvalInvalidated ? 'awaiting_review' : session.status;

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.researcherAiSession.update({
        where: { id: sessionId },
        data: {
          draftPacks: evaluated.packs as unknown as Prisma.InputJsonValue,
          safetyFlags: evaluated.safetyFlags as unknown as Prisma.InputJsonValue,
          missingInfoQuestions: evaluated.missingInfoQuestions as unknown as Prisma.InputJsonValue,
          status: nextStatus,
          version: { increment: 1 },
          ...(approvalInvalidated
            ? { approvedById: null, approvedAt: null, approvalSnapshotHash: null }
            : {}),
        },
      });
      await tx.researcherAiAuditEvent.create({
        data: {
          sessionId,
          actorId,
          action: approvalInvalidated ? 'approval_invalidated' : 'draft_edited',
          details: {
            version: saved.version,
            previousStatus: session.status,
            nextStatus,
            safetyFlagCount: evaluated.safetyFlags.length,
          },
        },
      });
      return tx.researcherAiSession.findUnique({
        where: { id: sessionId },
        include: {
          approvedBy: { select: { id: true, firstName: true, lastName: true, email: true } },
          auditEvents: { orderBy: { createdAt: 'desc' }, take: 25 },
        },
      });
    });

    return this.hydrateSession(updated!);
  }

  async submitForReview(actorId: number, sessionId: number) {
    await this.assertResearcher(actorId);
    const session = await this.prisma.researcherAiSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new AppError('AI draft session not found.', 404, 'NOT_FOUND');
    if (session.status === 'dispatched') {
      throw new AppError('Session has already been dispatched.', 409, 'ALREADY_DISPATCHED');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.researcherAiSession.update({
        where: { id: sessionId },
        data: { status: 'awaiting_review' },
      });
      await tx.researcherAiAuditEvent.create({
        data: {
          sessionId,
          actorId,
          action: 'submitted_for_review',
          details: { version: session.version },
        },
      });
      return tx.researcherAiSession.findUnique({
        where: { id: sessionId },
        include: { auditEvents: { orderBy: { createdAt: 'desc' }, take: 25 } },
      });
    });

    return this.hydrateSession(updated!);
  }

  async approveSession(actorId: number, sessionId: number, approvalNotes?: string) {
    // Enforce BOTH active researcher permission AND verified non-expired pharmacist credential.
    await this.assertVerifiedPharmacistResearcher(actorId);

    const session = await this.prisma.researcherAiSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new AppError('AI draft session not found.', 404, 'NOT_FOUND');
    if (session.status === 'dispatched') {
      throw new AppError('Session has already been dispatched.', 409, 'ALREADY_DISPATCHED');
    }

    const packs = (Array.isArray(session.draftPacks) ? session.draftPacks : []) as unknown as DraftPackProposal[];
    const itemIds = Array.from(new Set(packs.flatMap((p) => p.items.map((i) => i.supplementId))));
    const gallery = itemIds.length ? await this.loadLiveGallery(itemIds) : [];
    const galleryMap = new Map(gallery.map((g) => [g.id, g]));

    const input = session.piiStrippedInput as unknown as PiiStrippedBenfekInput;
    const evaluated = evaluateClinicalSafety(input, packs, galleryMap);

    const blockingFlags = evaluated.safetyFlags.filter((flag) => BLOCKING_SAFETY_CODES.has(flag.code));
    if (blockingFlags.length > 0) {
      throw new AppError(
        `Cannot approve draft while unresolved high-severity safety blockers exist: ${blockingFlags[0].message}`,
        409,
        'CLINICAL_SAFETY_BLOCKER',
      );
    }

    const unapprovedOverBudget = evaluated.packs.find((p) => !p.withinBudget && !p.budgetOverrideReason?.trim());
    if (unapprovedOverBudget) {
      throw new AppError(
        `${unapprovedOverBudget.packName} exceeds its budget tier ceiling. Adjust items or record a clinical override reason before approving.`,
        409,
        'BUDGET_EXCEEDED',
      );
    }

    const snapshotHash = computeApprovalSnapshotHash(evaluated.packs, galleryMap);
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.researcherAiSession.update({
        where: { id: sessionId },
        data: {
          status: 'approved',
          draftPacks: evaluated.packs as unknown as Prisma.InputJsonValue,
          safetyFlags: evaluated.safetyFlags as unknown as Prisma.InputJsonValue,
          approvedById: actorId,
          approvedAt: new Date(),
          approvalNotes: approvalNotes?.trim() || null,
          approvalSnapshotHash: snapshotHash,
        },
      });
      await tx.researcherAiAuditEvent.create({
        data: {
          sessionId,
          actorId,
          action: 'approved',
          details: {
            version: session.version,
            snapshotHash,
            approvalNotes: approvalNotes?.trim() || null,
          },
        },
      });
      return tx.researcherAiSession.findUnique({
        where: { id: sessionId },
        include: {
          approvedBy: { select: { id: true, firstName: true, lastName: true, email: true } },
          auditEvents: { orderBy: { createdAt: 'desc' }, take: 25 },
        },
      });
    });

    return this.hydrateSession(updated!);
  }

  async dispatchApprovedSession(actorId: number, sessionId: number, selectedPackIds?: string[]) {
    await this.assertResearcher(actorId);
    const session = await this.prisma.researcherAiSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new AppError('AI draft session not found.', 404, 'NOT_FOUND');
    if (session.status === 'dispatched') {
      return this.hydrateSession(session);
    }
    if (session.status !== 'approved' || !session.approvedById || !session.approvalSnapshotHash) {
      throw new AppError('Packs must receive verified researcher-pharmacist clinical approval before dispatch.', 409, 'APPROVAL_REQUIRED');
    }

    const packs = (Array.isArray(session.draftPacks) ? session.draftPacks : []) as unknown as DraftPackProposal[];
    const itemIds = Array.from(new Set(packs.flatMap((p) => p.items.map((i) => i.supplementId))));
    const gallery = itemIds.length ? await this.loadLiveGallery(itemIds) : [];
    const galleryMap = new Map(gallery.map((g) => [g.id, g]));

    // Revalidate live prices, stock, expiry, and verification against the approved snapshot hash!
    const liveHash = computeApprovalSnapshotHash(packs, galleryMap);
    if (liveHash !== session.approvalSnapshotHash) {
      await this.prisma.$transaction(async (tx) => {
        await tx.researcherAiSession.update({
          where: { id: sessionId },
          data: { status: 'awaiting_review', approvedById: null, approvedAt: null, approvalSnapshotHash: null },
        });
        await tx.researcherAiAuditEvent.create({
          data: {
            sessionId,
            actorId,
            action: 'approval_invalidated',
            details: { reason: 'Material price, stock, expiry, or label verification changed since clinical approval.' },
          },
        });
      });
      throw new AppError(
        'Product pricing, stock, expiry, or verification changed since clinical approval. Re-approve before dispatching.',
        409,
        'APPROVAL_INVALIDATED',
      );
    }

    const packsToDispatch = packs.filter(
      (pack) => pack.items.length > 0 && (!selectedPackIds?.length || selectedPackIds.includes(pack.packId)),
    );
    if (!packsToDispatch.length) {
      throw new AppError('No non-empty approved packs selected for dispatch.', 400, 'NO_PACKS');
    }
    // An approved product can pass its expiry date without any change to its record.
    for (const item of packsToDispatch.flatMap((pack) => pack.items)) {
      const problem = unavailableReason(galleryMap.get(item.supplementId), item.quantity);
      if (problem) throw new AppError(`This pack cannot be dispatched: ${problem}.`, 409, 'PRODUCT_UNAVAILABLE');
    }

    const quizCode = await this.prisma.quizCode.findUnique({ where: { code: session.quizCode } });
    if (!quizCode) throw new AppError('Associated Benfek quiz code was not found.', 404, 'NOT_FOUND');

    const updated = await this.prisma.$transaction(async (tx) => {
      const dispatchedPackIds: number[] = [];

      for (const pack of packsToDispatch) {
        const upserted = await tx.researcherPack.upsert({
          where: { quizCode_packId: { quizCode: session.quizCode, packId: pack.packId } },
          create: {
            quizCode: session.quizCode,
            packId: pack.packId,
            packName: pack.packName,
            rationale: pack.rationale,
            researcherId: actorId,
            status: 'dispatched',
            approvalStatus: 'dispatched',
            approvedById: session.approvedById,
            approvedAt: session.approvedAt,
            approvalNotes: session.approvalNotes,
            approvalSnapshotHash: session.approvalSnapshotHash,
            dispatchedById: actorId,
            dispatchedAt: new Date(),
            aiDraftSessionId: session.id,
            budgetMinKobo: pack.budgetMinKobo,
            budgetMaxKobo: pack.budgetMaxKobo,
            computedTotalKobo: pack.computedTotalKobo,
            budgetOverrideReason: pack.budgetOverrideReason || null,
          },
          update: {
            packName: pack.packName,
            rationale: pack.rationale,
            researcherId: actorId,
            status: 'dispatched',
            approvalStatus: 'dispatched',
            approvedById: session.approvedById,
            approvedAt: session.approvedAt,
            approvalNotes: session.approvalNotes,
            approvalSnapshotHash: session.approvalSnapshotHash,
            dispatchedById: actorId,
            dispatchedAt: new Date(),
            aiDraftSessionId: session.id,
            budgetMinKobo: pack.budgetMinKobo,
            budgetMaxKobo: pack.budgetMaxKobo,
            computedTotalKobo: pack.computedTotalKobo,
            budgetOverrideReason: pack.budgetOverrideReason || null,
          },
        });

        await tx.researcherPackItem.deleteMany({ where: { packId: upserted.id } });
        for (const item of pack.items) {
          await tx.researcherPackItem.create({
            data: {
              packId: upserted.id,
              supplementId: item.supplementId,
              quantity: item.quantity,
              rationale: item.rationale,
              doseAmount: item.doseAmount,
              doseFrequency: item.doseFrequency,
              doseTiming: item.doseTiming,
              durationDays: item.durationDays,
              dosingNotes: item.dosingNotes,
              clinicalEvidenceRefs: item.evidenceRefs as unknown as Prisma.InputJsonValue,
            },
          });
        }

        dispatchedPackIds.push(upserted.id);
        if (this.notificationWorkflows) {
          await this.notificationWorkflows.enqueue(
            `pack-ready:${upserted.id}`,
            'pack_available',
            { packId: upserted.id },
            undefined,
            quizCode.id,
            tx,
          );
        }
      }

      await tx.researcherAiSession.update({
        where: { id: sessionId },
        data: { status: 'dispatched', dispatchedById: actorId, dispatchedAt: new Date() },
      });
      await tx.researcherAiAuditEvent.create({
        data: {
          sessionId,
          actorId,
          action: 'dispatched',
          details: { dispatchedPackIds, packTierIds: packsToDispatch.map((p) => p.packId) },
        },
      });

      return tx.researcherAiSession.findUnique({
        where: { id: sessionId },
        include: {
          approvedBy: { select: { id: true, firstName: true, lastName: true, email: true } },
          auditEvents: { orderBy: { createdAt: 'desc' }, take: 25 },
        },
      });
    }, { timeout: 20000 });

    return this.hydrateSession(updated!);
  }

  async createOutsideGalleryRequest(
    actorId: number,
    input: {
      sessionId?: number;
      quizCode: string;
      productName: string;
      activeIngredient: string;
      suggestedDose?: string;
      rationale: string;
      estimatedPriceNaira?: number | null;
    },
  ) {
    await this.assertResearcher(actorId);
    const created = await this.prisma.outsideGalleryProductRequest.create({
      data: {
        sessionId: input.sessionId || null,
        quizCode: input.quizCode.trim().toUpperCase(),
        requestedById: actorId,
        productName: input.productName.trim(),
        activeIngredient: input.activeIngredient.trim(),
        suggestedDose: input.suggestedDose?.trim() || null,
        rationale: input.rationale.trim(),
        estimatedPriceNaira: input.estimatedPriceNaira ?? null,
        status: 'pending_verification',
      },
    });
    if (input.sessionId) {
      await this.prisma.researcherAiAuditEvent.create({
        data: {
          sessionId: input.sessionId,
          actorId,
          action: 'outside_product_requested',
          details: { requestId: created.id, productName: created.productName },
        },
      });
    }
    return created;
  }

  async listOutsideGalleryRequests(actorId: number, quizCode?: string) {
    await this.assertResearcher(actorId);
    return this.prisma.outsideGalleryProductRequest.findMany({
      where: quizCode ? { quizCode: quizCode.trim().toUpperCase() } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        requestedBy: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });
  }
}
