import { logError, logWarning } from '../utilities/safe-logger.utility';
import { inject, injectable } from 'inversify';
import { Response } from 'express';
import { Prisma, PrismaClient } from '@prisma/client';
import crypto from 'crypto';
import { PaystackService } from '../services/paystack.service';
import { CartService } from '../services/cart.service';
import { PaystackRepository } from '../repositories/paystack.repository';
import { OrderRepository } from '../repositories/order.repository';
import { SupplementRepository } from '../repositories/supplement.repository';
import { AuthenticatedRequest } from '../types/auth.types';
import { NotificationService } from '../services/notification.service';
import { NotificationWorkflowService } from '../services/notification-workflow.service';
import { BaseController } from './base.controller';
import { Container } from 'inversify';
import {
  PaystackInitializeSchema,
  PaystackInitializeDTO,
  PaystackPackCheckoutDTO,
  PaystackPackCheckoutSchema,
} from '../DTOs/paystack.dto';
import { computePrincipalCredit } from '../utilities/principal-credit.utility';
import { ResponseUtil } from '../utilities/response.utility';
import { config } from '../config/config';
 
import { EmailService } from '../services/email.service';
import { isExpired } from '../utilities/product-availability.utility';

@injectable()
export class PaystackController extends BaseController {
  constructor(
    container: Container,
    @inject('PrismaClient') private prisma: PrismaClient,
    @inject(CartService) private cartService: CartService,
    @inject(PaystackRepository) private paystackRepository: PaystackRepository,
    @inject(OrderRepository) private orderRepository: OrderRepository,
    @inject(SupplementRepository) private supplementRepository: SupplementRepository,
    @inject(NotificationService) private notificationService: NotificationService,
    @inject(EmailService) private emailService: EmailService,
    @inject(NotificationWorkflowService) private notificationWorkflows: NotificationWorkflowService,
  ) {
    super(container);
  }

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

  private isValidPaystackSignature(req: any) {
    const signature = String(req.headers['x-paystack-signature'] || '');

    if (!signature || !req.rawBody || !config.paystack.secretKey) {
      return false;
    }

    const expected = crypto
      .createHmac('sha512', config.paystack.secretKey)
      .update(req.rawBody)
      .digest('hex');
    const signatureBuffer = Buffer.from(signature, 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');

    return signatureBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(signatureBuffer, expectedBuffer);
  }

  private async recordPrincipalCreditForPack(params: {
    orderId: number;
    paymentId: number;
    paymentReference: string;
    packDbId?: number;
    packId: string;
    packName: string;
    quizCode: string;
  }, db: Prisma.TransactionClient = this.prisma): Promise<{
    principalId: number;
    benfekName: string | null;
    principalShare: number;
    amount: number;
    supplement: string;
  } | null> {
    const quizCodeRecord = await db.quizCode.findUnique({
      where: { code: params.quizCode },
      select: { createdBy: true, benfekName: true },
    });

    if (!quizCodeRecord?.createdBy) {
      return null;
    }

    const existingCredit = await db.principalCredit.findFirst({
      where: {
        paymentId: params.paymentId,
        quizCode: params.quizCode,
        packId: params.packId,
      },
      select: { id: true },
    });

    if (existingCredit) {
      return null;
    }

    const wallet = await db.wallet.upsert({
      where: { userId: quizCodeRecord.createdBy },
      update: {},
      create: {
        userId: quizCodeRecord.createdBy,
        balance: 0,
      },
      select: { id: true, balance: true },
    });

    const packRows = await db.$queryRawUnsafe<any[]>(
      `SELECT rpi.id,
              rpi.quantity,
              rpi.selectedWholesalerName,
              rpi.selectedWholesalerPrice,
              rpi.dispatchedWithoutWholesaler,
              rpi.effectiveMarkupFactor,
              s.name AS supplementName,
              s.price AS sellingPrice
       FROM ResearcherPackItem rpi
       INNER JOIN ResearcherPack rp ON rp.id = rpi.packId
       INNER JOIN Supplement s ON s.id = rpi.supplementId
       WHERE rp.packId = ? AND rp.quizCode = ?
       ORDER BY rpi.id ASC`,
      params.packId,
      params.quizCode
    );

    if (!Array.isArray(packRows) || packRows.length === 0) {
      return null;
    }

    const supplementSummaries = packRows.map((row) => {
      const qty = Number(row.quantity || 1);
      const sellingPrice = Number(row.sellingPrice || 0);
      const amount = sellingPrice * qty;
      const hasSelectedWholesaler =
        row.selectedWholesalerName && Number.isFinite(Number(row.selectedWholesalerPrice)) && Number(row.selectedWholesalerPrice) > 0;
      const markupFactor = Number(row.effectiveMarkupFactor || 1.3) || 1.3;
      const costPrice = hasSelectedWholesaler
        ? Number(row.selectedWholesalerPrice || 0) * qty
        : amount / markupFactor;
      const credit = computePrincipalCredit(amount, costPrice);

      return {
        line: `${String(row.supplementName || 'Supplement')} x${qty}`,
        amount,
        costPrice,
        markupFactor,
        selectedWholesalerName: row.selectedWholesalerName || null,
        dispatchedWithoutWholesaler: Boolean(row.dispatchedWithoutWholesaler),
        ...credit,
      };
    });

    const aggregate = supplementSummaries.reduce(
      (acc, item) => {
        acc.amount += item.amount;
        acc.costPrice += item.costPrice;
        acc.tax += item.tax;
        acc.serviceCharge += item.serviceCharge;
        acc.hlsCommission += item.hlsCommission;
        acc.principalShare += item.principalShare;
        return acc;
      },
      { amount: 0, costPrice: 0, tax: 0, serviceCharge: 0, hlsCommission: 0, principalShare: 0 }
    );

    await db.wallet.update({
      where: { id: wallet.id },
      data: { balance: { increment: aggregate.principalShare } },
    });

    await db.$executeRawUnsafe(
      `INSERT INTO PrincipalCredit
      (principalId, walletId, quizCode, packDbId, packId, packName, benfekName, orderId, paymentId, paymentReference, supplement, amount, costPrice, markupFactor, taxAmount, serviceChargeAmount, hlsCommissionAmount, principalShare, status, details, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unresolved', ?, NOW(), NOW())`,
      quizCodeRecord.createdBy,
      wallet.id,
      params.quizCode,
      params.packDbId || null,
      params.packId,
      params.packName,
      quizCodeRecord.benfekName,
      params.orderId,
      params.paymentId,
      params.paymentReference,
      supplementSummaries.map((item) => item.line).join(', '),
      aggregate.amount,
      aggregate.costPrice,
      1.3,
      aggregate.tax,
      aggregate.serviceCharge,
      aggregate.hlsCommission,
      aggregate.principalShare,
      JSON.stringify({
        packName: params.packName,
        packId: params.packId,
        packDbId: params.packDbId || null,
        benfekName: quizCodeRecord.benfekName,
        items: supplementSummaries,
      })
    );

    return {
      principalId: quizCodeRecord.createdBy,
      benfekName: quizCodeRecord.benfekName,
      principalShare: aggregate.principalShare,
      amount: aggregate.amount,
      supplement: supplementSummaries.map((item) => item.line).join(', '),
    };
  }

  /** Lists products that cannot be sold, read fresh so a cart or pack filled earlier is caught. */
  private async findUnsellable(items: Array<{ supplementId: number; quantity: number }>) {
    const wanted = new Map<number, number>();
    for (const item of items) {
      wanted.set(item.supplementId, (wanted.get(item.supplementId) || 0) + Number(item.quantity || 1));
    }
    const products = await this.prisma.supplement.findMany({
      where: { id: { in: [...wanted.keys()] } },
      select: { id: true, name: true, expiryDate: true, stock: true },
    });
    const expired = products.filter((product) => isExpired(product.expiryDate));
    const short = products.filter((product) => !expired.includes(product) && product.stock < wanted.get(product.id)!);
    return {
      expired: expired.map((product) => product.name).join(', '),
      short: short.map((product) => `${product.name} (${Math.max(0, product.stock)} left, ${wanted.get(product.id)} requested)`).join(', '),
    };
  }

  private async settlePaystackCharge(paystackData: Record<string, any>, reference: string, verifiedByUserId?: number) {
    const initial = await this.paystackRepository.getPaymentByTransaction(reference);
    if (!initial?.orderId || !initial.userId) {
      throw new Error('Payment details are incomplete. Please start checkout again.');
    }
    const paymentUserId = initial.userId;
    if (verifiedByUserId && paymentUserId !== verifiedByUserId) {
      const error = new Error('This payment reference does not belong to your account.');
      (error as any).statusCode = 403;
      throw error;
    }
    return this.prisma.$transaction(async tx => {
      // Both verification and the signed webhook serialize on the same order.
      await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id = ${initial.orderId} FOR UPDATE`;
      const existingPayment = await tx.payment.findUnique({ where: { orderId: initial.orderId } });
      const order = await tx.order.findUnique({ where: { id: initial.orderId }, include: { items: true } });
      if (!order || order.userId !== paymentUserId || !existingPayment || existingPayment.userId !== paymentUserId
        || existingPayment.paystackReference !== reference) {
        throw Object.assign(new Error('Payment order or reference no longer matches this account.'), { statusCode: 409 });
      }
      let storedMetadata: Record<string, any> = {};
      try { storedMetadata = JSON.parse(existingPayment.metadata || '{}') || {}; } catch { /* Legacy metadata may be empty. */ }
      const incomingMetadata = paystackData.metadata && typeof paystackData.metadata === 'object' ? paystackData.metadata : {};
      const metadata = { ...incomingMetadata, ...storedMetadata, orderNumber: order.orderNumber };
      if ((paystackData.reference && paystackData.reference !== reference)
        || (incomingMetadata.orderId && Number(incomingMetadata.orderId) !== order.id)
        || (incomingMetadata.userId && Number(incomingMetadata.userId) !== order.userId)) {
        throw Object.assign(new Error('Verified payment details do not match the order.'), { statusCode: 409 });
      }
      const result = {
        orderId: order.id, orderNumber: order.orderNumber, amount: existingPayment.amount,
        status: existingPayment.status, channel: existingPayment.paystackChannel,
        checkoutType: metadata.checkoutType || 'cart', packId: metadata.packId || null, packName: metadata.packName || null,
        paystackReference: reference, paystackTransactionId: existingPayment.paystackTransactionId,
        alreadyProcessed: true, gateway_response: paystackData.gateway_response,
      };
      let principalCredit: Awaited<ReturnType<PaystackController['recordPrincipalCreditForPack']>> = null;
      const context = { result, metadata, paymentUserId, principalCredit };
      if (!['pending', 'failed'].includes(existingPayment.status)) return context;
      // A pending/ongoing verification is not evidence of failure.
      if (!['success', 'failed', 'abandoned'].includes(paystackData.status)) {
        result.status = paystackData.status || 'pending';
        return context;
      }
      if (paystackData.status !== 'success' && existingPayment.status === 'failed') return context;
      const success = paystackData.status === 'success';
      const amount = Number(paystackData.amount);
      if (success && (!Number.isSafeInteger(amount) || amount !== Math.round(order.total * 100)
        || paystackData.currency !== existingPayment.currency)) {
        throw Object.assign(new Error('Verified payment amount or currency does not match the order.'), { statusCode: 409 });
      }
      const payment = await tx.payment.update({ where: { id: existingPayment.id }, data: {
        status: success ? 'success' : 'failed',
        amount: success ? amount / 100 : existingPayment.amount,
        paystackTransactionId: paystackData.id ? String(paystackData.id) : undefined,
        paystackChannel: paystackData.channel,
        paidAt: success ? (paystackData.paid_at ? new Date(paystackData.paid_at) : new Date()) : undefined,
        metadata: JSON.stringify({ ...metadata, verify: paystackData, paystackReference: reference,
          paystackTransactionId: paystackData.id ? String(paystackData.id) : null }),
      } });
      await tx.order.update({ where: { id: order.id }, data: { status: success ? 'paid' : 'failed' } });
      if (success) {
        // Packs are supplied from the same stock as the shop
        for (const item of order.items) {
          const taken = await tx.supplement.updateMany({ where: { id: item.supplementId, stock: { gte: item.quantity } }, data: { stock: { decrement: item.quantity } } });
          if (!taken.count) {
            // The customer has already paid, so keep the order; stock stops at zero and the shortage is logged.
            await tx.supplement.updateMany({ where: { id: item.supplementId, stock: { gt: 0 } }, data: { stock: 0 } });
            logWarning('Paid order is short of stock', { orderId: order.id, supplementId: item.supplementId, quantity: item.quantity });
          }
        }
        if (metadata.checkoutType !== 'pack') {
          const cart = await tx.cart.findFirst({ where: { userId: paymentUserId } });
          if (cart) await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
        }
        if (metadata.checkoutType === 'pack' && metadata.packId && metadata.packName && metadata.quizCode) {
          principalCredit = await this.recordPrincipalCreditForPack({
            orderId: order.id, paymentId: payment.id, paymentReference: reference,
            packDbId: Number(metadata.packDbId) || undefined, packId: String(metadata.packId),
            packName: String(metadata.packName), quizCode: String(metadata.quizCode),
          }, tx);
        }
      }
      const kind = success ? 'payment_successful' : 'payment_failed';
      await this.notificationWorkflows.enqueue(`${kind}:${payment.id}:${reference}`, kind,
        { paymentId: payment.id, reference, orderNumber: order.orderNumber, amount: payment.amount }, paymentUserId, undefined, tx);
      Object.assign(result, { status: payment.status, amount: payment.amount, channel: payment.paystackChannel,
        paystackTransactionId: payment.paystackTransactionId, alreadyProcessed: false });
      return { ...context, principalCredit };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15000 });
  }

  private async processPaystackCharge(paystackData: Record<string, any>, reference: string, verifiedByUserId?: number) {
    const { result, metadata, paymentUserId, principalCredit } = await this.settlePaystackCharge(paystackData, reference, verifiedByUserId);
    if (result.alreadyProcessed) return result;
    const orderId = result.orderId;
    // External delivery happens after commit; notification failures cannot undo settlement.
    try {
      if (result.status === 'success') {
        const user = await this.prisma.user.findUnique({ where: { id: paymentUserId } });
        if (user) {
          await this.notificationService.sendPaymentSuccessfulMessage({
            email: user.email,
            orderNumber: metadata.orderNumber || String(orderId),
            amount: Number(paystackData.amount || 0) / 100,
          });

          const isPack = metadata.checkoutType === 'pack';
          let principal: { firstName: string | null; lastName: string | null; email: string; phone: string | null } | null = null;
          if (isPack && principalCredit?.principalId) {
            principal = await this.prisma.user.findUnique({
              where: { id: principalCredit.principalId },
              select: { firstName: true, lastName: true, email: true, phone: true },
            });
          }

          if (isPack && principal?.email) {
            await this.emailService.notifyRecipient(
              principal.email,
              'Your Benfek Paid for a Nutrient Pack',
              'Benfek pack payment details',
              [
                { label: 'Benfek', value: principalCredit?.benfekName || `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email },
                { label: 'Benfek Email', value: user.email },
                { label: 'Pack Name', value: metadata.packName || 'N/A' },
                { label: 'Pack ID', value: metadata.packId || 'N/A' },
                { label: 'Quiz Code', value: metadata.quizCode || 'N/A' },
                { label: 'Order ID', value: String(orderId) },
                { label: 'Payment Reference', value: reference },
                { label: 'Amount Paid', value: `NGN ${Number(paystackData.amount || 0) / 100}` },
                { label: 'Principal Share', value: principalCredit ? `NGN ${principalCredit.principalShare}` : 'N/A' },
                { label: 'Supplements', value: principalCredit?.supplement || 'N/A' },
              ]
            ).catch((error: unknown) => logError('Background operation failed', error));
          }

          await this.emailService.notifyAdmin(
            isPack ? 'New Pack Purchase' : 'New Pharmacy Purchase',
            isPack ? 'Purchases with pack details in my nutrient pack section' : 'Purchase of item from pharmacy',
            [
              { label: 'User', value: `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email },
              { label: 'Email', value: user.email },
              { label: 'Order ID', value: String(orderId) },
              { label: 'Amount', value: `NGN ${Number(paystackData.amount || 0) / 100}` },
              { label: 'Type', value: isPack ? 'Nutrient Pack' : 'Pharmacy Item' },
              { label: 'Pack ID', value: metadata.packId || 'N/A' },
              { label: 'Pack Name', value: metadata.packName || 'N/A' },
              { label: 'Quiz Code', value: metadata.quizCode || 'N/A' },
              { label: 'Principal', value: principal ? `${principal.firstName || ''} ${principal.lastName || ''}`.trim() || principal.email : 'N/A' },
              { label: 'Principal Email', value: principal?.email || 'N/A' },
              { label: 'Principal Share', value: principalCredit ? `NGN ${principalCredit.principalShare}` : 'N/A' },
            ]
          ).catch((error: unknown) => logError('Background operation failed', error));
        }

      } else {
        const user = await this.prisma.user.findUnique({ where: { id: paymentUserId } });
        if (user) {
          await this.notificationService.sendPaymentFailedMessage({
            email: user.email,
            orderNumber: metadata.orderNumber || String(orderId),
          });
        }
      }
    } catch (error) {
      logError("[Payment] Post-settlement notification failed", error instanceof Error ? error.message : 'Unknown error');
    }
    return result;
  }

  /**
   * @swagger
   * /paystack/initialize:
   *   post:
   *     summary: Initialize Paystack transaction
   *     tags: [Cart, Paystack]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/PaystackInitializeRequest'
   *     responses:
   *       200:
   *         description: Paystack transaction initialized
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 status:
   *                   type: boolean
   *                 message:
   *                   type: string
   *                 data:
   *                   type: object
   *                   properties:
   *                     authorization_url:
   *                       type: string
   *                     access_code:
   *                       type: string
   *                     reference:
   *                       type: string
   */
  initializeCheckout = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data: PaystackInitializeDTO = PaystackInitializeSchema.parse(req.body);
      const result = await PaystackService.initializeTransaction(data);
      return res.status(200).json(result);
    } catch (error: any) {
      return ResponseUtil.error(res, 'Please check your payment details and try again.', 400, error);
    }
  };

  /**
   * @swagger
   * /paystack/checkout:
   *   post:
   *     summary: Checkout from cart and initialize Paystack
   *     tags: [Cart, Paystack]
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               shippingAddress:
   *                 type: string
   *               notes:
   *                 type: string
   *     responses:
   *       200:
   *         description: Paystack checkout initialized
   */
  checkoutFromCart = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.user.id;
      const email = req.user.email;
      const { shippingAddress, notes, callbackUrl } = req.body;

      if (!userId || !email) {
        return res.status(401).json({ message: 'Unauthorized' });
      }

      const cart = await this.cartService.getCart(userId);
      if (!cart || cart.items.length === 0) {
        return res.status(400).json({ message: 'Cart is empty.' });
      }

      const { expired, short } = await this.findUnsellable(cart.items);
      if (expired) {
        return ResponseUtil.error(res, `Expired and no longer for sale: ${expired}. Remove from your cart to continue.`, 409);
      }
      if (short) {
        return ResponseUtil.error(res, `Not enough stock: ${short}. Reduce the quantity or remove from your cart to continue.`, 409);
      }

      const total = await this.cartService.getCartTotal(cart);
      const order = await this.orderRepository.createOrderFromCart(
        userId,
        cart.items,
        total,
        shippingAddress
      );

      const metadata = {
        checkoutType: 'cart',
        orderId: order.id,
        orderNumber: (order as any).orderNumber,
        cartId: cart.id,
        userId,
        notes: notes || null,
      };

      const result = await PaystackService.initializeTransaction({ 
        email, 
        amount: Math.round(total * 100), // Convert to kobo
        metadata,
        callbackUrl,
      });

      await this.paystackRepository.upsertPaymentByOrderId({
        userId,
        orderId: order.id,
        amount: total,
        method: 'paystack',
        status: 'pending',
        paystackReference: result?.data?.reference,
        currency: 'NGN',
        metadata: JSON.stringify({
          ...metadata,
          checkoutInitializedAt: new Date().toISOString(),
          paystackReference: result?.data?.reference || null,
        }),
      });

      return res.status(200).json({
        ...result,
        orderId: order.id,
        orderNumber: (order as any).orderNumber,
      });
    } catch (error: any) {
      logError("Checkout error:", error);
      return ResponseUtil.error(res, 'Unable to start checkout right now. Please try again shortly.', 500, error);
    }
  };

  checkoutPack = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.user.id;
      const email = req.user.email;

      if (!userId || !email) {
        return res.status(401).json({ message: 'Unauthorized' });
      }

      const data: PaystackPackCheckoutDTO = PaystackPackCheckoutSchema.parse(req.body);

      const quizCodes = await this.prisma.quizCode.findMany({
        where: { usedBy: userId, isUsed: true },
        select: { code: true },
      });

      if (!quizCodes.length) {
        return res.status(404).json({ message: 'No active benfek quiz code found for this account.' });
      }

      const pack = await this.prisma.researcherPack.findFirst({
        where: {
          packId: data.packId,
          quizCode: { in: quizCodes.map((item) => item.code) },
          status: 'dispatched',
        },
        include: {
          items: {
            include: {
              supplement: {
                select: {
                  id: true,
                  name: true,
                  price: true,
                },
              },
            },
          },
        },
        orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
      });

      if (!pack || pack.items.length === 0) {
        return res.status(404).json({ message: 'Dispatched pack not found or has no payable supplements.' });
      }

      const { expired, short } = await this.findUnsellable(pack.items);
      if (expired) {
        return ResponseUtil.error(res, `This pack cannot be paid for because it has expired products: ${expired}. Please contact support for an updated pack.`, 409);
      }
      if (short) {
        return ResponseUtil.error(res, `This pack cannot be paid for because there is not enough stock: ${short}. Please contact support for an updated pack.`, 409);
      }

      const total = pack.items.reduce(
        (sum, item) => sum + Number(item.supplement.price) * Number(item.quantity || 1),
        0
      );
      const totalQuantity = pack.items.reduce((sum, item) => sum + Number(item.quantity || 1), 0);
      const packSnapshotFingerprint = this.buildPackFingerprint(pack.items);

      const order = await this.orderRepository.create({
        userId,
        total,
        totalQuantity,
        status: 'pending',
        shippingAddress: data.shippingAddress,
        notes: `Pack checkout for ${pack.packName}`,
      });

      await Promise.all(
        pack.items.map((item) =>
          this.orderRepository.addOrderItem({
            orderId: order.id,
            supplementId: item.supplementId,
            quantity: item.quantity,
            price: item.supplement.price,
            productName: item.supplement.name,
          })
        )
      );

      const metadata = {
        checkoutType: 'pack',
        packDbId: pack.id,
        packId: pack.packId,
        packName: pack.packName,
        packSnapshotFingerprint,
        quizCode: pack.quizCode,
        userId,
        orderId: order.id,
        orderNumber: (order as any).orderNumber,
        shippingAddress: data.shippingAddress,
      };

      const result = await PaystackService.initializeTransaction({
        email,
        amount: Math.round(total * 100),
        metadata,
        callbackUrl: data.callbackUrl,
      });

      await this.paystackRepository.upsertPaymentByOrderId({
        userId,
        orderId: order.id,
        amount: total,
        method: 'paystack',
        status: 'pending',
        paystackReference: result?.data?.reference,
        currency: 'NGN',
        metadata: JSON.stringify({
          ...metadata,
          checkoutInitializedAt: new Date().toISOString(),
          paystackReference: result?.data?.reference || null,
        }),
      });

      return res.status(200).json({
        ...result,
        orderId: order.id,
        orderNumber: (order as any).orderNumber,
        packId: pack.packId,
        packName: pack.packName,
      });
    } catch (error: any) {
      logError("Pack checkout error:", error);
      return ResponseUtil.error(res, 'Unable to start pack checkout right now. Please try again shortly.', 500, error);
    }
  };

  /**
   * @swagger
   * /paystack/verify/{reference}:
   *   get:
   *     summary: Verify Paystack transaction and complete order
   *     tags: [Cart, Paystack]
   *     parameters:
   *       - name: reference
   *         in: path
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Payment verified and order completed
   */
  verifyCheckout = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { reference } = req.params;
      if (!reference) {
        return res.status(400).json({ message: 'Reference is required.' });
      }

      {
        // Every checkout stores its reference first, so an unknown one never needs a Paystack call.
        if (!(await this.paystackRepository.getPaymentByTransaction(reference as string))) {
          return ResponseUtil.error(res, 'Payment not found', 404);
        }

        const result = await PaystackService.verifyTransaction(reference as string);
        const data = await this.processPaystackCharge(result.data, reference as string, req.user.id);
        if (data.status === 'success') {
          return res.status(200).json({
            status: true,
            message: 'Payment verified successfully',
            data,
          });
        }

        return res.status(400).json({
          status: false,
          message: 'Payment verification failed',
          data,
        });
      }

    } catch (error: any) {
      logError("Verification error:", error);
      return ResponseUtil.error(res, error?.message || 'Unable to verify payment right now. Please try again shortly.', error?.statusCode || 500, error);
    }
  };

  handleWebhook = async (req: any, res: any) => {
    try {
      if (!this.isValidPaystackSignature(req)) {
        return res.status(400).send('Invalid signature');
      }

      const event = req.body;
      if (!event) {
        return res.status(400).send('No body');
      }



      if (event.event === 'charge.success') {
        const reference = event.data?.reference;
        if (reference) {
          await this.processPaystackCharge(event.data, String(reference));
        }
      } else if (event.event === 'transfer.success') {
        const transferCode = event.data?.transfer_code;
        const reference = event.data?.reference;

        if (!transferCode && !reference) {
          return res.status(200).send('OK');
        }

        const withdrawal = await this.prisma.withdrawal.findFirst({
          where: {
            OR: [
              ...(reference ? [{ transferReference: reference }] : []),
              ...(transferCode ? [{ transferReference: transferCode }] : [])
            ]
          }
        });

        if (withdrawal && withdrawal.status === 'processing') {
          await this.prisma.withdrawal.update({
            where: { id: withdrawal.id },
            data: { status: 'success' }
          });
        }
      } else if (event.event === 'transfer.failed' || event.event === 'transfer.reversed') {
        const transferCode = event.data?.transfer_code;
        const reference = event.data?.reference;

        if (!transferCode && !reference) {
          return res.status(200).send('OK');
        }

        const withdrawal = await this.prisma.withdrawal.findFirst({
          where: {
            OR: [
              ...(reference ? [{ transferReference: reference }] : []),
              ...(transferCode ? [{ transferReference: transferCode }] : [])
            ]
          }
        });

        if (withdrawal && withdrawal.status === 'processing') {
          await this.prisma.withdrawal.update({
            where: { id: withdrawal.id },
            data: { status: 'failed' }
          });
          
          if (withdrawal.walletId) {
            await this.prisma.wallet.update({
              where: { id: withdrawal.walletId },
              data: {
                balance: { increment: withdrawal.amount }
              }
            });
          }
        }
      }

      return res.status(200).send('OK');
    } catch (error) {
      logError("Paystack webhook error:", error);
      return res.status(500).send('Internal Server Error');
    }
  };
}
