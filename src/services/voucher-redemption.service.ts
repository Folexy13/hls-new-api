import { createHash, randomBytes } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { AppError } from '../utilities/errors';
import { isExpired, notExpiredWhere } from '../utilities/product-availability.utility';
import { SYSTEM_PRINCIPAL_EMAIL } from '../utilities/benfek-link.utility';
import { buildPagination, formatNaira, normalizePage, VoucherService } from './voucher.service';
import { VoucherNotificationService } from './voucher-notification.service';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const shortCode = (prefix: string) => `${prefix}-${randomBytes(4).toString('hex').toUpperCase()}`;

export function isMedicationCategory(category?: string | null): boolean {
  const normalized = String(category || '').trim().toLowerCase();
  if (!normalized) return false;
  if (normalized === 'supplement' || normalized === 'supplements' || normalized.includes('supplement')) {
    return false;
  }
  return true;
}

function assertNotExpired(product: { name: string; expiryDate?: Date | null } | null, nextStep = '') {
  if (product && isExpired(product.expiryDate)) {
    throw new AppError(`${product.name} has expired and cannot be dispensed.${nextStep}`, 409, 'PRODUCT_EXPIRED');
  }
}

function normalizePhoneDigits(phone?: string | null): string {
  return String(phone || '').replace(/\D/g, '');
}

export class VoucherRedemptionService {
  private readonly voucherService: VoucherService;
  private readonly externalNotifications: VoucherNotificationService;

  constructor(private readonly prisma: PrismaClient, voucherService?: VoucherService) {
    this.voucherService = voucherService || new VoucherService(prisma);
    this.externalNotifications = new VoucherNotificationService(prisma);
  }

  private displayPharmacyName(user: {
    firstName?: string | null;
    lastName?: string | null;
    currentPlaceOfWork?: string | null;
    referredPharmacyName?: string | null;
    email?: string | null;
  }) {
    return (
      user.currentPlaceOfWork?.trim() ||
      user.referredPharmacyName?.trim() ||
      `${user.firstName || ''} ${user.lastName || ''}`.trim() ||
      user.email ||
      'Pharmacy'
    );
  }

  /**
   * Takes stock only while enough is left, so two sales cannot share the last unit.
   * Call it before creating the order: order lines lock the product row and could deadlock.
   */
  private async takeStock(tx: Prisma.TransactionClient, supplementId: number, quantity: number) {
    const { count } = await tx.supplement.updateMany({
      where: { id: supplementId, stock: { gte: quantity } },
      data: { stock: { decrement: quantity } },
    });
    return count === 1;
  }

  /** Pass the transaction when inside one: a second connection per request can use up the pool. */
  async resolveLinkedPharmacy(benfekId: number, db: Prisma.TransactionClient = this.prisma) {
    const request = await db.pharmacyRequest.findUnique({
      where: { userId: benfekId },
      include: {
        pharmacyUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            currentPlaceOfWork: true,
            referredPharmacyName: true,
          },
        },
      },
    });
    if (request?.status === 'accepted' && request.pharmacyUser) {
      return {
        id: request.pharmacyUser.id,
        name: request.pharmacyName || this.displayPharmacyName(request.pharmacyUser),
        phone: request.pharmacyPhone || request.pharmacyUser.phone || null,
        email: request.pharmacyUser.email,
        linkedAt: request.acceptedAt?.toISOString() || null,
      };
    }

    const invitation = await db.pharmacyInvitation.findFirst({
      where: { benfekId, status: 'accepted', pharmacyUserId: { not: null } },
      orderBy: { linkedAt: 'desc' },
      include: {
        pharmacyUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            currentPlaceOfWork: true,
            referredPharmacyName: true,
          },
        },
      },
    });
    if (invitation?.pharmacyUser) {
      return {
        id: invitation.pharmacyUser.id,
        name: invitation.pharmacyName || this.displayPharmacyName(invitation.pharmacyUser),
        phone: invitation.pharmacyPhone || invitation.pharmacyUser.phone || null,
        email: invitation.pharmacyUser.email,
        linkedAt: invitation.linkedAt?.toISOString() || null,
      };
    }
    return null;
  }

  async eligibility(benfekId: number) {
    const [balance, linkedPharmacy, invitations, registrationClaim] = await Promise.all([
      this.voucherService.totals(benfekId),
      this.resolveLinkedPharmacy(benfekId),
      this.prisma.pharmacyInvitation.findMany({
        where: { benfekId },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      this.prisma.voucherRegistrationClaim.findUnique({
        where: { userId: benfekId },
        select: { status: true, rewardKobo: true, rejectReason: true, createdAt: true },
      }),
    ]);

    let lockReason: string | null = null;
    if (!linkedPharmacy) {
      lockReason = 'Link or invite a qualifying pharmacy to unlock medication voucher spending.';
    } else if (balance.approvedKobo <= 0) {
      lockReason = 'You need an approved voucher balance before redeeming for medications.';
    }

    const eligible = Boolean(linkedPharmacy && balance.approvedKobo > 0);
    return {
      approvedKobo: balance.approvedKobo,
      pendingKobo: balance.pendingKobo,
      spendingStatus: (eligible ? 'eligible' : 'locked') as 'eligible' | 'locked',
      eligible,
      lockReason,
      medicationOnly: true,
      linkedPharmacy,
      invitations: invitations.map((inv) => ({
        id: inv.id,
        code: inv.code,
        pharmacyName: inv.pharmacyName,
        pharmacyPhone: inv.pharmacyPhone,
        pharmacyEmail: inv.pharmacyEmail,
        pharmacyUserId: inv.pharmacyUserId,
        status: inv.status,
        linkedAt: inv.linkedAt?.toISOString() || null,
        createdAt: inv.createdAt.toISOString(),
      })),
      registrationClaim: registrationClaim
        ? {
            status: registrationClaim.status,
            rewardKobo: registrationClaim.rewardKobo,
            rejectReason: registrationClaim.rejectReason,
          }
        : null,
    };
  }

  async searchPharmacies(query?: string) {
    const search = query?.trim();
    const users = await this.prisma.user.findMany({
      where: {
        role: { in: ['principal', 'pharmacy'] },
        email: { not: SYSTEM_PRINCIPAL_EMAIL },
        ...(search
          ? {
              OR: [
                { firstName: { contains: search } },
                { lastName: { contains: search } },
                { currentPlaceOfWork: { contains: search } },
                { referredPharmacyName: { contains: search } },
                { email: { contains: search } },
                { phone: { contains: search } },
              ],
            }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        businessName: true,
        email: true,
        phone: true,
        currentPlaceOfWork: true,
        referredPharmacyName: true,
        workCityAddress: true,
      },
    });
    return users.map((user) => ({
      id: user.id,
      name: user.businessName?.trim() || this.displayPharmacyName(user),
      ownerName: `${user.firstName} ${user.lastName}`.trim(),
      email: user.email,
      phone: user.phone || null,
      location: user.workCityAddress?.trim() || null,
    }));
  }

  async createPharmacyInvitation(
    benfekId: number,
    input: { pharmacyName: string; pharmacyPhone?: string; pharmacyEmail?: string; pharmacyUserId?: number },
  ) {
    const name = input.pharmacyName.trim();
    const phone = input.pharmacyPhone?.replace(/\s+/g, '').trim() || null;
    const email = input.pharmacyEmail?.trim().toLowerCase() || null;

    let targetPrincipal: { id: number; email: string; phone: string | null; firstName: string; lastName: string; currentPlaceOfWork: string | null; referredPharmacyName: string | null } | null = null;
    if (input.pharmacyUserId) {
      targetPrincipal = await this.prisma.user.findFirst({
        where: { id: input.pharmacyUserId, role: { in: ['principal', 'pharmacy'] } },
        select: { id: true, email: true, phone: true, firstName: true, lastName: true, currentPlaceOfWork: true, referredPharmacyName: true },
      });
      if (!targetPrincipal) throw new AppError('Selected pharmacy account was not found.', 404, 'NOT_FOUND');
    } else if (email) {
      targetPrincipal = await this.prisma.user.findFirst({
        where: { email, role: { in: ['principal', 'pharmacy'] } },
        select: { id: true, email: true, phone: true, firstName: true, lastName: true, currentPlaceOfWork: true, referredPharmacyName: true },
      });
    } else if (phone) {
      const digits = normalizePhoneDigits(phone);
      if (digits.length >= 7) {
        const suffix = digits.slice(-10);
        targetPrincipal = await this.prisma.user.findFirst({
          where: {
            role: { in: ['principal', 'pharmacy'] },
            OR: [{ phone: { contains: suffix } }, { whatsappNumber: { contains: suffix } }],
          },
          select: { id: true, email: true, phone: true, firstName: true, lastName: true, currentPlaceOfWork: true, referredPharmacyName: true },
        });
      }
    }

    const invitation = await this.prisma.$transaction(async (tx) => {
      const existingPending = await tx.pharmacyInvitation.findFirst({
        where: {
          benfekId,
          status: 'pending',
          ...(targetPrincipal ? { pharmacyUserId: targetPrincipal.id } : { pharmacyName: name }),
        },
      });
      if (existingPending) return existingPending;

      const created = await tx.pharmacyInvitation.create({
        data: {
          code: shortCode('PHM'),
          benfekId,
          pharmacyUserId: targetPrincipal?.id || null,
          pharmacyName: targetPrincipal ? this.displayPharmacyName(targetPrincipal) : name,
          pharmacyPhone: phone || targetPrincipal?.phone || null,
          pharmacyEmail: email || targetPrincipal?.email || null,
          status: 'pending',
        },
      });

      await tx.user.update({
        where: { id: benfekId },
        data: {
          preferredPharmacyName: created.pharmacyName,
          preferredPharmacyPhone: created.pharmacyPhone,
        },
      });

      await tx.pharmacyRequest.upsert({
        where: { userId: benfekId },
        create: {
          userId: benfekId,
          pharmacyUserId: targetPrincipal?.id || null,
          pharmacyName: created.pharmacyName,
          pharmacyPhone: created.pharmacyPhone,
          status: 'pending',
        },
        update: {
          pharmacyUserId: targetPrincipal?.id || null,
          pharmacyName: created.pharmacyName,
          pharmacyPhone: created.pharmacyPhone,
          status: 'pending',
          version: { increment: 1 },
          approvedById: null,
          acceptedAt: null,
        },
      });

      if (targetPrincipal) {
        await this.voucherService.notice(
          tx,
          targetPrincipal.id,
          `pharmacy_invite:${created.id}`,
          'New pharmacy invitation',
          `A Benfek invited your pharmacy (${created.code}). Accept the link in Vouchers to enable medication redemptions.`,
          '/principal/voucher',
        );
      }

      return created;
    }, { timeout: 15000, maxWait: 15000 });

    return {
      id: invitation.id,
      code: invitation.code,
      pharmacyName: invitation.pharmacyName,
      pharmacyPhone: invitation.pharmacyPhone,
      pharmacyEmail: invitation.pharmacyEmail,
      pharmacyUserId: invitation.pharmacyUserId,
      status: invitation.status,
      linkedAt: invitation.linkedAt?.toISOString() || null,
      createdAt: invitation.createdAt.toISOString(),
    };
  }

  async listPrincipalInvitations(principalId: number, query: { page?: unknown; limit?: unknown; status?: string } = {}) {
    const { page, limit, skip } = normalizePage(query);
    const principal = await this.prisma.user.findUnique({
      where: { id: principalId },
      select: { email: true, phone: true, whatsappNumber: true },
    });
    const phoneDigits = normalizePhoneDigits(principal?.phone || principal?.whatsappNumber);
    const phoneSuffix = phoneDigits.length >= 7 ? phoneDigits.slice(-10) : null;

    const where: Prisma.PharmacyInvitationWhereInput = {
      ...(query.status && query.status !== 'all' ? { status: query.status } : {}),
      OR: [
        { pharmacyUserId: principalId },
        ...(principal?.email ? [{ pharmacyUserId: null, pharmacyEmail: principal.email.toLowerCase() }] : []),
        ...(phoneSuffix ? [{ pharmacyUserId: null, pharmacyPhone: { contains: phoneSuffix } }] : []),
      ],
    };

    const [total, rows] = await Promise.all([
      this.prisma.pharmacyInvitation.count({ where }),
      this.prisma.pharmacyInvitation.findMany({
        where,
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        skip,
        take: limit,
        include: {
          benfek: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
        },
      }),
    ]);

    return {
      items: rows.map((row) => ({
        id: row.id,
        code: row.code,
        pharmacyName: row.pharmacyName,
        pharmacyPhone: row.pharmacyPhone,
        pharmacyEmail: row.pharmacyEmail,
        status: row.status,
        linkedAt: row.linkedAt?.toISOString() || null,
        createdAt: row.createdAt.toISOString(),
        benfek: row.benfek,
      })),
      pagination: buildPagination(total, page, limit),
    };
  }

  async acceptPharmacyInvitation(principalId: number, input: { invitationId?: number; code?: string }) {
    const principal = await this.prisma.user.findUnique({
      where: { id: principalId },
      select: { id: true, email: true, phone: true, firstName: true, lastName: true, currentPlaceOfWork: true, referredPharmacyName: true },
    });
    if (!principal) throw new AppError('Pharmacy account not found.', 404, 'NOT_FOUND');

    const result = await this.prisma.$transaction(async (tx) => {
      const invitation = input.invitationId
        ? await tx.pharmacyInvitation.findUnique({ where: { id: input.invitationId } })
        : input.code
          ? await tx.pharmacyInvitation.findUnique({ where: { code: input.code.trim().toUpperCase() } })
          : null;

      if (!invitation) throw new AppError('Pharmacy invitation not found.', 404, 'NOT_FOUND');
      if (invitation.pharmacyUserId && invitation.pharmacyUserId !== principalId) {
        throw new AppError('This invitation is assigned to another pharmacy account.', 403, 'FORBIDDEN');
      }

      // An accepted invitation works once; it must not undo the Benfek's later choice of pharmacy.
      if (invitation.status === 'accepted') {
        const linked = await this.resolveLinkedPharmacy(invitation.benfekId, tx);
        if (linked?.id !== principalId) {
          throw new AppError('This invitation has already been used and the Benfek has since changed pharmacy. Ask them for a new invitation.', 409, 'INVITATION_USED');
        }
        return { invitation, benfekId: invitation.benfekId, message: null };
      }

      const now = new Date();
      const pharmacyName = this.displayPharmacyName(principal);
      const updated = await tx.pharmacyInvitation.update({
        where: { id: invitation.id },
        data: {
          pharmacyUserId: principalId,
          pharmacyName,
          pharmacyPhone: principal.phone || invitation.pharmacyPhone,
          pharmacyEmail: principal.email,
          status: 'accepted',
          linkedAt: now,
        },
      });

      await tx.pharmacyRequest.upsert({
        where: { userId: invitation.benfekId },
        create: {
          userId: invitation.benfekId,
          pharmacyUserId: principalId,
          pharmacyName,
          pharmacyPhone: principal.phone || invitation.pharmacyPhone,
          status: 'accepted',
          approvedById: principalId,
          acceptedAt: now,
        },
        update: {
          pharmacyUserId: principalId,
          pharmacyName,
          pharmacyPhone: principal.phone || invitation.pharmacyPhone,
          status: 'accepted',
          approvedById: principalId,
          acceptedAt: now,
        },
      });

      const msg = `${pharmacyName} accepted your pharmacy link. You can now redeem vouchers for medications there.`;
      await this.voucherService.notice(
        tx,
        invitation.benfekId,
        `pharmacy_linked:${updated.id}`,
        'Pharmacy linked for voucher spending',
        msg,
      );

      return { invitation: updated, benfekId: invitation.benfekId, message: msg };
    }, { timeout: 15000, maxWait: 15000 });

    if (result.message) {
      void this.externalNotifications.dispatchExternalChannels(
        result.benfekId,
        'Pharmacy linked for voucher spending',
        result.message,
        '/benfek/voucher',
      );
    }

    return {
      id: result.invitation.id,
      code: result.invitation.code,
      status: result.invitation.status,
      pharmacyUserId: result.invitation.pharmacyUserId,
      pharmacyName: result.invitation.pharmacyName,
      linkedAt: result.invitation.linkedAt?.toISOString() || null,
    };
  }

  async redeemableMedications(benfekId: number, query?: string) {
    const linkedPharmacy = await this.resolveLinkedPharmacy(benfekId);
    if (!linkedPharmacy) return { linkedPharmacy: null, items: [] };

    const search = query?.trim();
    const products = await this.prisma.supplement.findMany({
      where: {
        userId: linkedPharmacy.id,
        stock: { gt: 0 },
        price: { gt: 0 },
        AND: [notExpiredWhere()],
        ...(search ? { OR: [{ name: { contains: search } }, { manufacturer: { contains: search } }] } : {}),
      },
      orderBy: { name: 'asc' },
      take: 100,
      select: {
        id: true,
        name: true,
        category: true,
        price: true,
        stock: true,
        strength: true,
        manufacturer: true,
        status: true,
      },
    });

    const medications = products
      .filter((item) => isMedicationCategory(item.category || 'Medication') && item.status.toLowerCase() !== 'inactive')
      .map((item) => ({
        id: item.id,
        name: item.name,
        category: item.category || 'Medication',
        priceKobo: Math.round(item.price * 100),
        stock: item.stock,
        strength: item.strength || null,
        manufacturer: item.manufacturer || null,
      }));

    return { linkedPharmacy, items: medications };
  }

  async redeem(
    benfekId: number,
    input: {
      supplementId?: number;
      medicationName?: string;
      itemCategory?: string;
      quantity?: number;
      totalAmountKobo?: number;
      voucherAmountKobo: number;
    },
    rawIdempotencyKey: string,
  ) {
    const idempotencyKey = hash(`redeem:${benfekId}:${rawIdempotencyKey}`);
    const quantity = Math.max(1, input.quantity || 1);

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM User WHERE id = ${benfekId} FOR UPDATE`;

      const replay = await tx.voucherRedemption.findUnique({ where: { idempotencyKey } });
      if (replay) return { redemption: replay, isNew: false };

      const linkedPharmacy = await this.resolveLinkedPharmacy(benfekId, tx);
      if (!linkedPharmacy) {
        throw new AppError('Link a qualifying pharmacy before spending your voucher.', 409, 'PHARMACY_REQUIRED');
      }

      let medicationName = input.medicationName?.trim() || '';
      let itemCategory = input.itemCategory?.trim() || 'Medication';
      let totalAmountKobo = input.totalAmountKobo || 0;
      let supplementId: number | null = null;

      if (input.supplementId) {
        const product = await tx.supplement.findUnique({ where: { id: input.supplementId } });
        if (!product) throw new AppError('Selected medication was not found.', 404, 'NOT_FOUND');
        if (product.userId && product.userId !== linkedPharmacy.id) {
          throw new AppError('This medication does not belong to your linked pharmacy.', 403, 'FORBIDDEN');
        }
        assertNotExpired(product);
        if (product.stock < quantity) {
          throw new AppError('Insufficient stock at the pharmacy for this medication.', 409, 'OUT_OF_STOCK');
        }
        const resolvedCategory = product.category?.trim() || 'Medication';
        if (!isMedicationCategory(resolvedCategory)) {
          throw new AppError('Vouchers can only be redeemed for medications, not supplements.', 400, 'MEDICATION_ONLY');
        }
        supplementId = product.id;
        medicationName = product.name;
        itemCategory = resolvedCategory;
        totalAmountKobo = Math.round(product.price * 100) * quantity;
      } else {
        if (!medicationName) throw new AppError('Medication name is required.', 400, 'VALIDATION_ERROR');
        if (!isMedicationCategory(itemCategory)) {
          throw new AppError('Vouchers can only be redeemed for medications, not supplements.', 400, 'MEDICATION_ONLY');
        }
        if (totalAmountKobo <= 0) throw new AppError('Medication total amount must be greater than zero.', 400, 'VALIDATION_ERROR');
      }

      if (input.voucherAmountKobo <= 0) {
        throw new AppError('Voucher amount to redeem must be greater than zero.', 400, 'VALIDATION_ERROR');
      }
      if (input.voucherAmountKobo > totalAmountKobo) {
        throw new AppError('Voucher amount cannot exceed the medication total.', 400, 'EXCEEDS_TOTAL');
      }

      const balance = await this.voucherService.totals(benfekId, tx);
      if (balance.approvedKobo < input.voucherAmountKobo) {
        throw new AppError('Insufficient approved voucher balance.', 409, 'INSUFFICIENT_BALANCE');
      }

      const remainingPaymentKobo = totalAmountKobo - input.voucherAmountKobo;
      const isFullyCovered = remainingPaymentKobo === 0;
      const code = shortCode('VCH');

      let orderId: number | null = null;
      if (isFullyCovered) {
        if (supplementId && !(await this.takeStock(tx, supplementId, quantity))) {
          throw new AppError('Insufficient stock at the pharmacy for this medication.', 409, 'OUT_OF_STOCK');
        }
        const order = await tx.order.create({
          data: {
            userId: benfekId,
            status: 'paid',
            total: totalAmountKobo / 100,
            totalQuantity: quantity,
            notes: `Voucher redemption ${code} (${medicationName})`,
            ...(supplementId
              ? {
                  items: {
                    create: {
                      supplementId,
                      quantity,
                      price: totalAmountKobo / 100 / quantity,
                      productName: medicationName,
                    },
                  },
                }
              : {}),
          },
        });
        orderId = order.id;
      }

      const redemption = await tx.voucherRedemption.create({
        data: {
          code,
          benfekId,
          pharmacyUserId: linkedPharmacy.id,
          orderId,
          supplementId,
          medicationName,
          itemCategory,
          quantity,
          totalAmountKobo,
          voucherAmountKobo: input.voucherAmountKobo,
          remainingPaymentKobo,
          remainingPaymentStatus: isFullyCovered ? 'not_required' : 'pending',
          status: isFullyCovered ? 'completed' : 'pending_payment',
          settlementStatus: 'unsettled',
          idempotencyKey,
        },
      });

      await tx.voucherLedger.create({
        data: {
          userId: benfekId,
          redemptionId: redemption.id,
          eventKey: `redemption:${redemption.id}`,
          entryType: 'redemption',
          status: 'approved',
          amountKobo: -input.voucherAmountKobo,
          note: `Redeemed ${formatNaira(input.voucherAmountKobo)} for ${medicationName} (${code})`,
        },
      });

      const benfekMessage = isFullyCovered
        ? `Voucher redemption ${code} for ${medicationName} (${formatNaira(input.voucherAmountKobo)}) is complete.`
        : `Voucher redemption ${code} applied ${formatNaira(input.voucherAmountKobo)} toward ${medicationName}. Pay ${formatNaira(remainingPaymentKobo)} at ${linkedPharmacy.name} to complete.`;
      await this.voucherService.notice(tx, benfekId, `voucher_redemption:${redemption.id}`, 'Voucher redeemed', benfekMessage);

      const pharmacyMessage = isFullyCovered
        ? `Benfek redeemed voucher ${code} for ${medicationName} (${formatNaira(input.voucherAmountKobo)}, fully covered).`
        : `Benfek redeemed voucher ${code} for ${medicationName}. Confirm remaining payment of ${formatNaira(remainingPaymentKobo)} in Vouchers.`;
      await this.voucherService.notice(
        tx,
        linkedPharmacy.id,
        `pharmacy_redemption:${redemption.id}`,
        'New voucher redemption',
        pharmacyMessage,
        '/principal/voucher',
      );

      return { redemption, isNew: true, benfekMessage, pharmacyId: linkedPharmacy.id, pharmacyMessage };
    }, { timeout: 15000, maxWait: 15000 });

    if (result.isNew && result.benfekMessage) {
      void this.externalNotifications.dispatchExternalChannels(benfekId, 'Voucher redeemed', result.benfekMessage, '/benfek/voucher');
    }
    return this.shapeRedemption(result.redemption);
  }

  async confirmRemainingPayment(
    actorId: number,
    actorRole: string,
    redemptionId: number,
    input: { paymentMethod: 'cash' | 'bank_transfer' | 'pos' | 'paystack'; paymentRef?: string },
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<Array<{ id: number }>>`SELECT id FROM VoucherRedemption WHERE id = ${redemptionId} FOR UPDATE`;
      if (!locked) throw new AppError('Voucher redemption not found.', 404, 'NOT_FOUND');

      const redemption = await tx.voucherRedemption.findUnique({ where: { id: redemptionId } });
      if (!redemption) throw new AppError('Voucher redemption not found.', 404, 'NOT_FOUND');
      if (actorRole !== 'admin' && redemption.pharmacyUserId !== actorId) {
        throw new AppError('Only the linked pharmacy or an administrator can confirm remaining payment.', 403, 'FORBIDDEN');
      }
      if (redemption.status === 'refunded' || redemption.status === 'cancelled') {
        throw new AppError('Refunded or cancelled redemptions cannot be confirmed.', 409, 'INVALID_STATE');
      }
      if (redemption.status === 'completed' && redemption.remainingPaymentStatus !== 'pending') {
        return { redemption, notify: false };
      }

      const outOfStock = () =>
        new AppError(
          `Not enough stock of ${redemption.medicationName} for this redemption. Update your stock if this is wrong; otherwise do not take payment and ask an administrator to refund the voucher.`,
          409,
          'OUT_OF_STOCK',
        );
      let orderId = redemption.orderId;
      if (!orderId) {
        // The medicine is handed over at this step and may have expired or sold out since the voucher was redeemed
        if (redemption.supplementId) {
          const product = await tx.supplement.findUnique({ where: { id: redemption.supplementId } });
          assertNotExpired(product, ' Do not take payment; ask an administrator to refund the voucher.');
          if (product && product.stock < redemption.quantity) throw outOfStock();
        }
        if (redemption.supplementId) {
          const taken = await this.takeStock(tx, redemption.supplementId, redemption.quantity);
          // Another sale took the last units since the check above
          if (!taken) throw outOfStock();
        }
        const order = await tx.order.create({
          data: {
            userId: redemption.benfekId,
            status: 'paid',
            total: redemption.totalAmountKobo / 100,
            totalQuantity: redemption.quantity,
            notes: `Voucher redemption ${redemption.code} (${redemption.medicationName})`,
            ...(redemption.supplementId
              ? {
                  items: {
                    create: {
                      supplementId: redemption.supplementId,
                      quantity: redemption.quantity,
                      price: redemption.totalAmountKobo / 100 / redemption.quantity,
                      productName: redemption.medicationName,
                    },
                  },
                }
              : {}),
          },
        });
        orderId = order.id;

        if (redemption.remainingPaymentKobo > 0) {
          await tx.payment.create({
            data: {
              userId: redemption.benfekId,
              orderId: order.id,
              amount: redemption.remainingPaymentKobo / 100,
              method: input.paymentMethod,
              status: 'success',
              currency: 'NGN',
              paidAt: new Date(),
              metadata: JSON.stringify({
                redemptionId: redemption.id,
                redemptionCode: redemption.code,
                paymentRef: input.paymentRef?.trim() || null,
                voucherAmountKobo: redemption.voucherAmountKobo,
              }),
            },
          });
        }
      }

      const updated = await tx.voucherRedemption.update({
        where: { id: redemption.id },
        data: {
          orderId,
          remainingPaymentStatus: redemption.remainingPaymentKobo > 0 ? 'confirmed' : 'not_required',
          remainingPaymentMethod: input.paymentMethod,
          remainingPaymentRef: input.paymentRef?.trim() || null,
          remainingPaymentConfirmedBy: actorId,
          remainingPaymentConfirmedAt: new Date(),
          status: 'completed',
        },
      });

      const msg = `Remaining payment for ${redemption.medicationName} (${redemption.code}) has been confirmed.`;
      await this.voucherService.notice(
        tx,
        redemption.benfekId,
        `voucher_payment_confirmed:${redemption.id}`,
        'Redemption completed',
        msg,
      );
      return { redemption: updated, notify: true, message: msg };
    }, { timeout: 15000, maxWait: 15000 });

    if (result.notify && result.message) {
      void this.externalNotifications.dispatchExternalChannels(
        result.redemption.benfekId,
        'Redemption completed',
        result.message,
        '/benfek/voucher',
      );
    }
    return this.shapeRedemption(result.redemption);
  }

  async settleRedemption(adminId: number, redemptionId: number, settlementRef?: string) {
    return this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<Array<{ id: number }>>`SELECT id FROM VoucherRedemption WHERE id = ${redemptionId} FOR UPDATE`;
      if (!locked) throw new AppError('Voucher redemption not found.', 404, 'NOT_FOUND');

      const redemption = await tx.voucherRedemption.findUnique({ where: { id: redemptionId } });
      if (!redemption) throw new AppError('Voucher redemption not found.', 404, 'NOT_FOUND');
      if (redemption.settlementStatus === 'settled') return this.shapeRedemption(redemption);
      if (redemption.status !== 'completed') {
        throw new AppError('Only completed redemptions with confirmed payment can be settled to the pharmacy.', 409, 'NOT_COMPLETED');
      }

      await tx.wallet.upsert({
        where: { userId: redemption.pharmacyUserId },
        create: {
          userId: redemption.pharmacyUserId,
          balance: redemption.voucherAmountKobo / 100,
        },
        update: {
          balance: { increment: redemption.voucherAmountKobo / 100 },
        },
      });

      const updated = await tx.voucherRedemption.update({
        where: { id: redemption.id },
        data: {
          settlementStatus: 'settled',
          settledAt: new Date(),
          settledBy: adminId,
          settlementRef: settlementRef?.trim() || `STL-${redemption.code}`,
        },
      });

      await this.voucherService.notice(
        tx,
        redemption.pharmacyUserId,
        `pharmacy_settlement:${redemption.id}`,
        'Voucher redemption settled',
        `${formatNaira(redemption.voucherAmountKobo)} for voucher ${redemption.code} (${redemption.medicationName}) has been credited to your wallet.`,
        '/principal/voucher',
      );

      return this.shapeRedemption(updated);
    }, { timeout: 15000, maxWait: 15000 });
  }

  async refundRedemption(adminId: number, redemptionId: number, reason: string) {
    const cleanReason = reason.trim();
    if (!cleanReason) throw new AppError('A reason is required to refund a redemption.', 400, 'VALIDATION_ERROR');

    const result = await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<Array<{ id: number }>>`SELECT id FROM VoucherRedemption WHERE id = ${redemptionId} FOR UPDATE`;
      if (!locked) throw new AppError('Voucher redemption not found.', 404, 'NOT_FOUND');

      const redemption = await tx.voucherRedemption.findUnique({ where: { id: redemptionId } });
      if (!redemption) throw new AppError('Voucher redemption not found.', 404, 'NOT_FOUND');
      if (redemption.status === 'refunded') return { redemption, notify: false };
      if (redemption.settlementStatus === 'settled') {
        throw new AppError('Settled redemptions cannot be refunded directly after pharmacy payout.', 409, 'ALREADY_SETTLED');
      }

      await tx.voucherLedger.create({
        data: {
          userId: redemption.benfekId,
          redemptionId: redemption.id,
          actorId: adminId,
          eventKey: `refund:${redemption.id}`,
          entryType: 'refund',
          status: 'approved',
          amountKobo: redemption.voucherAmountKobo,
          note: `Refund for ${redemption.code}: ${cleanReason}`,
        },
      });

      const updated = await tx.voucherRedemption.update({
        where: { id: redemption.id },
        data: { status: 'refunded' },
      });

      const msg = `${formatNaira(redemption.voucherAmountKobo)} from voucher redemption ${redemption.code} was refunded: ${cleanReason}`;
      await this.voucherService.notice(tx, redemption.benfekId, `voucher_refund:${redemption.id}`, 'Voucher refunded', msg);
      await this.voucherService.notice(
        tx,
        redemption.pharmacyUserId,
        `pharmacy_refund:${redemption.id}`,
        'Voucher redemption refunded',
        `Redemption ${redemption.code} (${redemption.medicationName}) was refunded by admin: ${cleanReason}`,
        '/principal/voucher',
      );

      return { redemption: updated, notify: true, message: msg };
    }, { timeout: 15000, maxWait: 15000 });

    if (result.notify && result.message) {
      void this.externalNotifications.dispatchExternalChannels(result.redemption.benfekId, 'Voucher refunded', result.message, '/benfek/voucher');
    }
    return this.shapeRedemption(result.redemption);
  }

  async listRedemptions(
    scope: { benfekId?: number; pharmacyUserId?: number },
    query: { page?: unknown; limit?: unknown; status?: string; settlementStatus?: string; q?: string } = {},
  ) {
    const { page, limit, skip } = normalizePage(query);
    const search = query.q?.trim();
    const where: Prisma.VoucherRedemptionWhereInput = {
      ...(scope.benfekId ? { benfekId: scope.benfekId } : {}),
      ...(scope.pharmacyUserId ? { pharmacyUserId: scope.pharmacyUserId } : {}),
      ...(query.status && query.status !== 'all' ? { status: query.status } : {}),
      ...(query.settlementStatus && query.settlementStatus !== 'all' ? { settlementStatus: query.settlementStatus } : {}),
      ...(search
        ? {
            OR: [
              { code: { contains: search } },
              { medicationName: { contains: search } },
              { benfek: { firstName: { contains: search } } },
              { benfek: { lastName: { contains: search } } },
              { benfek: { email: { contains: search } } },
            ],
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      this.prisma.voucherRedemption.count({ where }),
      this.prisma.voucherRedemption.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: {
          benfek: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
          pharmacyUser: { select: { id: true, firstName: true, lastName: true, email: true, currentPlaceOfWork: true, referredPharmacyName: true } },
        },
      }),
    ]);

    return {
      items: rows.map((row) => ({
        ...this.shapeRedemption(row),
        benfek: row.benfek,
        pharmacy: {
          id: row.pharmacyUser.id,
          name: this.displayPharmacyName(row.pharmacyUser),
          email: row.pharmacyUser.email,
        },
      })),
      pagination: buildPagination(total, page, limit),
    };
  }

  private shapeRedemption(row: {
    id: number;
    code: string;
    benfekId: number;
    pharmacyUserId: number;
    orderId: number | null;
    supplementId: number | null;
    medicationName: string;
    itemCategory: string;
    quantity: number;
    totalAmountKobo: number;
    voucherAmountKobo: number;
    remainingPaymentKobo: number;
    remainingPaymentStatus: string;
    remainingPaymentMethod: string | null;
    remainingPaymentRef: string | null;
    remainingPaymentConfirmedAt: Date | null;
    status: string;
    settlementStatus: string;
    settledAt: Date | null;
    settlementRef: string | null;
    createdAt: Date;
  }) {
    return {
      id: row.id,
      code: row.code,
      benfekId: row.benfekId,
      pharmacyUserId: row.pharmacyUserId,
      orderId: row.orderId,
      supplementId: row.supplementId,
      medicationName: row.medicationName,
      itemCategory: row.itemCategory,
      quantity: row.quantity,
      totalAmountKobo: row.totalAmountKobo,
      voucherAmountKobo: row.voucherAmountKobo,
      remainingPaymentKobo: row.remainingPaymentKobo,
      remainingPaymentStatus: row.remainingPaymentStatus,
      remainingPaymentMethod: row.remainingPaymentMethod,
      remainingPaymentRef: row.remainingPaymentRef,
      remainingPaymentConfirmedAt: row.remainingPaymentConfirmedAt?.toISOString() || null,
      status: row.status,
      settlementStatus: row.settlementStatus,
      settledAt: row.settledAt?.toISOString() || null,
      settlementRef: row.settlementRef,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async listPrincipalPurchases(principalId: number, query: { page?: unknown; limit?: unknown; status?: string; q?: string } = {}) {
    const { page, limit, skip } = normalizePage(query);
    const search = query.q?.trim().toLowerCase() || '';
    const statusFilter = query.status?.trim().toLowerCase() || '';

    const [orders, redemptions] = await Promise.all([
      this.prisma.order.findMany({
        where: {
          items: { some: { supplement: { userId: principalId } } },
        },
        orderBy: { createdAt: 'desc' },
        take: 500,
        include: {
          user: { select: { id: true, firstName: true, lastName: true, email: true } },
          payment: { select: { method: true, status: true, amount: true, paidAt: true } },
          items: {
            where: { supplement: { userId: principalId } },
            select: { id: true, quantity: true, price: true, productName: true, supplement: { select: { name: true, category: true } } },
          },
          voucherRedemptions: { select: { id: true, code: true, voucherAmountKobo: true, remainingPaymentKobo: true, status: true, settlementStatus: true } },
        },
      }),
      this.prisma.voucherRedemption.findMany({
        where: { pharmacyUserId: principalId, orderId: null },
        orderBy: { createdAt: 'desc' },
        take: 500,
        include: {
          benfek: { select: { id: true, firstName: true, lastName: true, email: true } },
        },
      }),
    ]);

    const normalizedOrders = orders.map((order) => {
      const redemption = order.voucherRedemptions[0] || null;
      const subtotalKobo = order.items.reduce((sum, item) => sum + Math.round(item.price * 100) * item.quantity, 0);
      const totalItems = order.items.reduce((sum, item) => sum + item.quantity, 0);
      const benfekName = order.user
        ? `${order.user.firstName} ${order.user.lastName}`.trim() || order.user.email
        : 'Walk-in Benfek';
      const methodLabel = redemption && order.payment
        ? `Voucher + ${order.payment.method}`
        : redemption
          ? 'Voucher'
          : order.payment?.method || 'Direct';
      return {
        id: `order-${order.id}`,
        orderId: order.id,
        redemptionId: redemption?.id || null,
        orderNumber: redemption?.code || order.orderNumber,
        benfekName,
        benfekEmail: order.user?.email || null,
        date: order.createdAt.toISOString(),
        amountKobo: subtotalKobo || Math.round(order.total * 100),
        voucherAmountKobo: redemption?.voucherAmountKobo || 0,
        remainingPaymentKobo: redemption?.remainingPaymentKobo || 0,
        paymentMethod: methodLabel,
        status: order.payment?.status === 'success' || order.status === 'paid' || order.status === 'delivered' ? 'Completed' : order.status,
        settlementStatus: redemption?.settlementStatus || null,
        items: totalItems || order.totalQuantity || 1,
        productNames: order.items.map((item) => item.productName || item.supplement.name),
        source: redemption ? 'voucher_redemption' : 'order',
      };
    });

    const standaloneRedemptions = redemptions.map((item) => ({
      id: `redemption-${item.id}`,
      orderId: null,
      redemptionId: item.id,
      orderNumber: item.code,
      benfekName: `${item.benfek.firstName} ${item.benfek.lastName}`.trim() || item.benfek.email,
      benfekEmail: item.benfek.email,
      date: item.createdAt.toISOString(),
      amountKobo: item.totalAmountKobo,
      voucherAmountKobo: item.voucherAmountKobo,
      remainingPaymentKobo: item.remainingPaymentKobo,
      paymentMethod: item.remainingPaymentMethod ? `Voucher + ${item.remainingPaymentMethod}` : 'Voucher (pending balance)',
      status: item.status === 'completed' ? 'Completed' : item.status === 'pending_payment' ? 'Pending Payment' : item.status,
      settlementStatus: item.settlementStatus,
      items: item.quantity,
      productNames: [item.medicationName],
      source: 'voucher_redemption',
    }));

    const combined = [...normalizedOrders, ...standaloneRedemptions]
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
      .filter((row) => {
        if (statusFilter && statusFilter !== 'all' && row.status.toLowerCase() !== statusFilter) return false;
        if (!search) return true;
        return (
          row.orderNumber.toLowerCase().includes(search) ||
          row.benfekName.toLowerCase().includes(search) ||
          row.status.toLowerCase().includes(search) ||
          row.productNames.some((name) => name.toLowerCase().includes(search))
        );
      });

    const total = combined.length;
    const totalRevenueKobo = combined
      .filter((row) => row.status.toLowerCase() === 'completed')
      .reduce((sum, row) => sum + row.amountKobo, 0);

    return {
      items: combined.slice(skip, skip + limit),
      summary: {
        totalPurchases: total,
        totalRevenueKobo,
      },
      pagination: buildPagination(total, page, limit),
    };
  }

  async recordPrincipalPurchase(
    principalId: number,
    input: {
      supplementId: number;
      quantity: number;
      benfekEmail?: string;
      paymentMethod: 'cash' | 'bank_transfer' | 'pos';
      notes?: string;
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const product = await tx.supplement.findUnique({ where: { id: input.supplementId } });
      if (!product || product.userId !== principalId) {
        throw new AppError('Product not found in your pharmacy inventory.', 404, 'NOT_FOUND');
      }
      assertNotExpired(product);
      if (product.stock < input.quantity) {
        throw new AppError('Insufficient stock for this purchase.', 409, 'OUT_OF_STOCK');
      }

      let benfekUserId: number | null = null;
      if (input.benfekEmail?.trim()) {
        const benfek = await tx.user.findUnique({
          where: { email: input.benfekEmail.trim().toLowerCase() },
          select: { id: true, role: true },
        });
        if (!benfek || benfek.role !== 'benfek') {
          throw new AppError('No Benfek account found with that email address.', 404, 'NOT_FOUND');
        }
        benfekUserId = benfek.id;
      }

      if (!(await this.takeStock(tx, product.id, input.quantity))) {
        throw new AppError('Insufficient stock for this purchase.', 409, 'OUT_OF_STOCK');
      }

      const unitPriceKobo = Math.round(product.price * 100);
      const totalKobo = unitPriceKobo * input.quantity;
      const orderNumber = shortCode('PUR');

      const order = await tx.order.create({
        data: {
          orderNumber,
          userId: benfekUserId,
          status: 'paid',
          total: totalKobo / 100,
          totalQuantity: input.quantity,
          notes: input.notes?.trim() || 'In-pharmacy purchase',
          items: {
            create: {
              supplementId: product.id,
              quantity: input.quantity,
              price: unitPriceKobo / 100,
              productName: product.name,
            },
          },
        },
      });

      await tx.payment.create({
        data: {
          userId: benfekUserId,
          orderId: order.id,
          amount: totalKobo / 100,
          method: input.paymentMethod,
          status: 'success',
          currency: 'NGN',
          paidAt: new Date(),
          metadata: JSON.stringify({
            recordedByPrincipalId: principalId,
            channel: 'in_pharmacy',
          }),
        },
      });

      return {
        orderId: order.id,
        orderNumber: order.orderNumber,
        amountKobo: totalKobo,
        quantity: input.quantity,
        productName: product.name,
        paymentMethod: input.paymentMethod,
        status: 'Completed',
        createdAt: order.createdAt.toISOString(),
      };
    }, { timeout: 15000, maxWait: 15000 });
  }
}
