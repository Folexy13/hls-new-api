require('reflect-metadata');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { VoucherService } = require('../src/services/voucher.service');
const { VoucherRedemptionService, isMedicationCategory } = require('../src/services/voucher-redemption.service');

function createHarness() {
  let seq = 1;
  const state = {
    settings: null,
    users: [
      { id: 1, role: 'admin', email: 'admin@hls.ng', firstName: 'Admin', lastName: 'User', phone: '08010000001' },
      { id: 2, role: 'benfek', email: 'benfek@hls.ng', firstName: 'Ada', lastName: 'Obi', phone: '08020000002', preferredPharmacyName: null, preferredPharmacyPhone: null },
      { id: 3, role: 'principal', email: 'pharm@hls.ng', firstName: 'Tunde', lastName: 'Bello', phone: '08030000003', currentPlaceOfWork: 'Green Cross Pharmacy', referredPharmacyName: null },
    ],
    supplements: [
      { id: 10, userId: 3, name: 'Amoxicillin 500mg', category: 'Medication', price: 3500, stock: 12, status: 'in_stock', strength: '500mg', manufacturer: 'Emzor' },
      { id: 11, userId: 3, name: 'Vitamin C 1000mg', category: 'Supplement', price: 2000, stock: 10, status: 'in_stock', strength: '1000mg', manufacturer: 'NatureMade' },
    ],
    tasks: [],
    submissions: [],
    ledger: [],
    registrationClaims: [],
    pharmacyRequests: [],
    pharmacyInvitations: [],
    redemptions: [],
    orders: [],
    payments: [],
    wallets: [],
    notifications: [],
    pushSubscriptions: [],
  };

  const prisma = {
    $transaction: async (fn) => fn(prisma),
    $queryRaw: async (strings, ...values) => {
      const sql = strings.join('?');
      if (sql.includes('FROM User')) return state.users.filter((u) => u.id === values[0]);
      if (sql.includes('FROM VoucherRegistrationClaim')) return state.registrationClaims.filter((c) => c.id === values[0]);
      if (sql.includes('FROM VoucherRedemption')) return state.redemptions.filter((r) => r.id === values[0]);
      return [];
    },
    user: {
      findUnique: async ({ where }) => state.users.find((u) => (where.id ? u.id === where.id : u.email === where.email)) || null,
      findFirst: async ({ where }) => state.users.find((u) => (where.id ? u.id === where.id : where.email ? u.email === where.email : true)) || null,
      findMany: async () => state.users.filter((u) => u.role === 'principal'),
      update: async ({ where, data }) => {
        const user = state.users.find((u) => u.id === where.id);
        Object.assign(user, data);
        return user;
      },
    },
    voucherSetting: {
      findUnique: async () => state.settings,
      upsert: async ({ create, update }) => {
        state.settings = state.settings ? { ...state.settings, ...update } : { ...create };
        return state.settings;
      },
    },
    voucherRegistrationClaim: {
      findUnique: async ({ where }) => state.registrationClaims.find((c) => (where.userId ? c.userId === where.userId : c.id === where.id)) || null,
      create: async ({ data }) => {
        const row = { id: seq++, createdAt: new Date(), reviewedBy: null, reviewedAt: null, rejectReason: null, ...data };
        state.registrationClaims.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = state.registrationClaims.find((c) => c.id === where.id);
        Object.assign(row, data);
        return row;
      },
      count: async ({ where } = {}) => state.registrationClaims.filter((c) => (!where?.status || c.status === where.status)).length,
      findMany: async ({ where } = {}) =>
        state.registrationClaims
          .filter((c) => (!where?.status || c.status === where.status))
          .map((c) => ({ ...c, user: state.users.find((u) => u.id === c.userId) })),
    },
    voucherLedger: {
      aggregate: async ({ where }) => {
        const rows = state.ledger.filter((entry) => {
          if (where.userId && entry.userId !== where.userId) return false;
          if (where.status && entry.status !== where.status) return false;
          if (where.submission?.status) {
            const sub = state.submissions.find((s) => s.id === entry.submissionId);
            if (!sub || sub.status !== where.submission.status) return false;
          }
          return true;
        });
        return { _sum: { amountKobo: rows.reduce((sum, r) => sum + r.amountKobo, 0) } };
      },
      findUnique: async ({ where }) => state.ledger.find((e) => (where.id ? e.id === where.id : e.eventKey === where.eventKey)) || null,
      create: async ({ data }) => {
        if (state.ledger.some((e) => e.eventKey === data.eventKey)) throw Object.assign(new Error('Duplicate'), { code: 'P2002' });
        const row = { id: seq++, createdAt: new Date(), submissionId: null, redemptionId: null, relatedEntryId: null, actorId: null, note: null, ...data };
        state.ledger.push(row);
        return row;
      },
      count: async ({ where } = {}) => state.ledger.filter((e) => (!where?.userId || e.userId === where.userId)).length,
      findMany: async ({ where, skip = 0, take = 50 } = {}) => {
        const filtered = state.ledger.filter((e) => {
          if (where?.userId && e.userId !== where.userId) return false;
          if (where?.entryType && e.entryType !== where.entryType) return false;
          if (where?.relatedEntryId?.in && !where.relatedEntryId.in.includes(e.relatedEntryId)) return false;
          return true;
        });
        return filtered.slice(skip, skip + take).map((e) => ({
          ...e,
          user: state.users.find((u) => u.id === e.userId),
          submission: null,
          redemption: state.redemptions.find((r) => r.id === e.redemptionId) || null,
        }));
      },
    },
    pharmacyRequest: {
      findUnique: async ({ where }) => {
        const row = state.pharmacyRequests.find((r) => r.userId === where.userId);
        if (!row) return null;
        return { ...row, pharmacyUser: state.users.find((u) => u.id === row.pharmacyUserId) || null };
      },
      upsert: async ({ where, create, update }) => {
        const existing = state.pharmacyRequests.find((r) => r.userId === where.userId);
        if (existing) {
          Object.assign(existing, { ...update, version: (existing.version || 1) + 1 });
          return existing;
        }
        const row = { id: seq++, version: 1, acceptedAt: null, approvedById: null, ...create };
        state.pharmacyRequests.push(row);
        return row;
      },
    },
    pharmacyInvitation: {
      findFirst: async ({ where }) => {
        const row = state.pharmacyInvitations.find((inv) => {
          if (where.benfekId && inv.benfekId !== where.benfekId) return false;
          if (where.status && inv.status !== where.status) return false;
          if (where.pharmacyUserId?.not === null && !inv.pharmacyUserId) return false;
          if (typeof where.pharmacyUserId === 'number' && inv.pharmacyUserId !== where.pharmacyUserId) return false;
          return true;
        });
        if (!row) return null;
        return { ...row, pharmacyUser: state.users.find((u) => u.id === row.pharmacyUserId) || null };
      },
      findUnique: async ({ where }) => state.pharmacyInvitations.find((inv) => (where.id ? inv.id === where.id : inv.code === where.code)) || null,
      findMany: async ({ where } = {}) =>
        state.pharmacyInvitations
          .filter((inv) => (!where?.benfekId || inv.benfekId === where.benfekId))
          .map((inv) => ({ ...inv, benfek: state.users.find((u) => u.id === inv.benfekId) })),
      count: async () => state.pharmacyInvitations.length,
      create: async ({ data }) => {
        const row = { id: seq++, createdAt: new Date(), updatedAt: new Date(), linkedAt: null, ...data };
        state.pharmacyInvitations.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = state.pharmacyInvitations.find((inv) => inv.id === where.id);
        Object.assign(row, data);
        return row;
      },
    },
    supplement: {
      findUnique: async ({ where }) => state.supplements.find((s) => s.id === where.id) || null,
      findMany: async ({ where }) => state.supplements.filter((s) => {
        const inDate = (where?.AND || []).every(({ OR }) => OR.some(({ expiryDate }) => (expiryDate === null ? !s.expiryDate : s.expiryDate > expiryDate.gt)));
        return inDate && (!where?.userId || s.userId === where.userId);
      }),
      update: async ({ where, data }) => {
        const item = state.supplements.find((s) => s.id === where.id);
        if (data.stock?.decrement) item.stock -= data.stock.decrement;
        return item;
      },
      updateMany: async ({ where, data }) => {
        const item = state.supplements.find((s) => s.id === where.id && (!where.stock?.gte || s.stock >= where.stock.gte));
        if (item && data.stock?.decrement) {
          item.stock -= data.stock.decrement;
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    voucherRedemption: {
      findUnique: async ({ where }) => state.redemptions.find((r) => (where.id ? r.id === where.id : r.idempotencyKey === where.idempotencyKey)) || null,
      create: async ({ data }) => {
        const row = {
          id: seq++,
          orderId: null,
          remainingPaymentMethod: null,
          remainingPaymentRef: null,
          remainingPaymentConfirmedBy: null,
          remainingPaymentConfirmedAt: null,
          settledAt: null,
          settledBy: null,
          settlementRef: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        state.redemptions.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = state.redemptions.find((r) => r.id === where.id);
        Object.assign(row, data);
        return row;
      },
      count: async () => state.redemptions.length,
      findMany: async ({ where } = {}) =>
        state.redemptions
          .filter((r) => {
            if (where?.pharmacyUserId && r.pharmacyUserId !== where.pharmacyUserId) return false;
            if (where?.orderId === null && r.orderId !== null) return false;
            return true;
          })
          .map((r) => ({
            ...r,
            benfek: state.users.find((u) => u.id === r.benfekId),
            pharmacyUser: state.users.find((u) => u.id === r.pharmacyUserId),
          })),
    },
    order: {
      create: async ({ data }) => {
        const items = data.items?.create ? [{ id: seq++, ...data.items.create, supplement: state.supplements.find((s) => s.id === data.items.create.supplementId) }] : [];
        const row = { id: seq++, orderNumber: data.orderNumber || `ORD-${seq}`, createdAt: new Date(), ...data, items };
        state.orders.push(row);
        return row;
      },
      findMany: async () =>
        state.orders.map((o) => ({
          ...o,
          user: state.users.find((u) => u.id === o.userId) || null,
          payment: state.payments.find((p) => p.orderId === o.id) || null,
          voucherRedemptions: state.redemptions.filter((r) => r.orderId === o.id),
        })),
    },
    payment: {
      create: async ({ data }) => {
        const row = { id: seq++, createdAt: new Date(), ...data };
        state.payments.push(row);
        return row;
      },
    },
    wallet: {
      upsert: async ({ where, create, update }) => {
        const existing = state.wallets.find((w) => w.userId === where.userId);
        if (existing) {
          existing.balance += update.balance.increment;
          return existing;
        }
        const row = { id: seq++, ...create };
        state.wallets.push(row);
        return row;
      },
    },
    principalNotification: {
      upsert: async ({ where, create, update }) => {
        const existing = state.notifications.find((n) => n.userId === where.userId_sourceKey.userId && n.sourceKey === where.userId_sourceKey.sourceKey);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row = { id: seq++, ...create };
        state.notifications.push(row);
        return row;
      },
    },
    voucherPushSubscription: {
      count: async ({ where }) => state.pushSubscriptions.filter((s) => s.userId === where.userId && s.enabled).length,
      upsert: async ({ where, create, update }) => {
        const existing = state.pushSubscriptions.find((s) => s.endpoint === where.endpoint);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row = { id: seq++, ...create };
        state.pushSubscriptions.push(row);
        return row;
      },
      deleteMany: async ({ where }) => {
        state.pushSubscriptions = state.pushSubscriptions.filter((s) => s.userId !== where.userId || (where.endpoint && s.endpoint !== where.endpoint));
      },
    },
  };

  const voucherService = new VoucherService(prisma);
  const redemptionService = new VoucherRedemptionService(prisma, voucherService);
  return { state, voucherService, redemptionService };
}

test('unreferred registration awards NGN 2,000 once only and respects registrationRequiresApproval setting', async () => {
  const { voucherService } = createHarness();

  // Default: immediate approval
  const first = await voucherService.issueRegistrationReward(2);
  assert.equal(first.awarded, true);
  assert.equal(first.status, 'approved');
  assert.equal((await voucherService.summary(2)).approvedKobo, 200000);

  // Repeat call is strictly idempotent (never double-credits)
  const repeat = await voucherService.issueRegistrationReward(2);
  assert.equal(repeat.awarded, false);
  assert.equal((await voucherService.summary(2)).approvedKobo, 200000);

  // Separate harness with approval required
  const approvalHarness = createHarness();
  await approvalHarness.voucherService.updateSettings(1, { registrationRequiresApproval: true });
  const pending = await approvalHarness.voucherService.issueRegistrationReward(2);
  assert.equal(pending.status, 'pending_review');
  assert.deepEqual(await approvalHarness.voucherService.summary(2), { approvedKobo: 0, pendingKobo: 200000, spendingStatus: 'locked' });

  await approvalHarness.voucherService.reviewRegistrationClaim(1, pending.claim.id, true);
  assert.deepEqual(await approvalHarness.voucherService.summary(2), { approvedKobo: 200000, pendingKobo: 0, spendingStatus: 'locked' });
});

test('manual loading respects setting toggle and audited reversals prevent double reversal or negative balance', async () => {
  const { voucherService } = createHarness();

  await assert.rejects(
    voucherService.manualCredit(1, { userId: 2, amountKobo: 50000, reason: 'Support adjustment' }, 'k-1'),
    { statusCode: 409 },
  );

  await voucherService.updateSettings(1, { manualLoadingEnabled: true });
  const credited = await voucherService.manualCredit(1, { userId: 2, amountKobo: 50000, reason: 'Support adjustment' }, 'k-1');
  assert.equal((await voucherService.summary(2)).approvedKobo, 50000);

  const reversal = await voucherService.reverseLedgerEntry(1, credited.id, 'Duplicate credit', 'rev-1');
  assert.equal(reversal.amountKobo, -50000);
  assert.equal((await voucherService.summary(2)).approvedKobo, 0);

  // Repeat reversal is idempotent and does not deduct twice
  await voucherService.reverseLedgerEntry(1, credited.id, 'Duplicate credit', 'rev-1');
  assert.equal((await voucherService.summary(2)).approvedKobo, 0);
});

test('pharmacy linking unlocks medication-only redemption, remaining payment confirmation, settlement, and genuine purchases', async () => {
  const { state, voucherService, redemptionService } = createHarness();
  await voucherService.issueRegistrationReward(2);

  // Locked before pharmacy link
  assert.equal((await voucherService.summary(2)).spendingStatus, 'locked');
  await assert.rejects(
    redemptionService.redeem(2, { supplementId: 10, quantity: 1, voucherAmountKobo: 200000 }, 'red-1'),
    { statusCode: 409 },
  );

  // Invite pharmacy and link via invite code
  const invite = await redemptionService.createPharmacyInvitation(2, {
    pharmacyName: 'Green Cross Pharmacy',
    pharmacyUserId: 3,
  });
  await redemptionService.acceptPharmacyInvitation(3, { code: invite.code });
  assert.equal((await voucherService.summary(2)).spendingStatus, 'eligible');

  // Medication-only rule rejects supplements
  assert.equal(isMedicationCategory('Supplement'), false);
  assert.equal(isMedicationCategory('Medication'), true);
  await assert.rejects(
    redemptionService.redeem(2, { supplementId: 11, quantity: 1, voucherAmountKobo: 100000 }, 'red-supp'),
    { statusCode: 400 },
  );

  // Redeem NGN 2,000 toward NGN 3,500 medication -> NGN 1,500 remaining payment pending
  const redemption = await redemptionService.redeem(2, { supplementId: 10, quantity: 1, voucherAmountKobo: 200000 }, 'red-med-1');
  assert.equal(redemption.status, 'pending_payment');
  assert.equal(redemption.remainingPaymentKobo, 150000);
  assert.equal((await voucherService.summary(2)).approvedKobo, 0);

  // Cannot settle before remaining payment is confirmed
  await assert.rejects(redemptionService.settleRedemption(1, redemption.id), { statusCode: 409 });

  // Pharmacy confirms remaining payment -> creates Order + Payment and completes redemption
  const confirmed = await redemptionService.confirmRemainingPayment(3, 'principal', redemption.id, {
    paymentMethod: 'pos',
    paymentRef: 'POS-991',
  });
  assert.equal(confirmed.status, 'completed');
  assert.equal(confirmed.remainingPaymentStatus, 'confirmed');
  assert.equal(state.orders.length, 1);
  assert.equal(state.payments.length, 1);

  // Admin settles redemption -> credits pharmacy wallet with NGN 2,000 (200000 kobo)
  const settled = await redemptionService.settleRedemption(1, redemption.id, 'BATCH-01');
  assert.equal(settled.settlementStatus, 'settled');
  assert.equal(state.wallets[0].balance, 2000);

  // Refunding a settled redemption is refused
  await assert.rejects(redemptionService.refundRedemption(1, redemption.id, 'Late refund'), { statusCode: 409 });

  // Principal purchases reflect real recorded orders + new counter sale
  await redemptionService.recordPrincipalPurchase(3, {
    supplementId: 10,
    quantity: 1,
    benfekEmail: 'benfek@hls.ng',
    paymentMethod: 'cash',
  });
  const purchases = await redemptionService.listPrincipalPurchases(3);
  assert.equal(purchases.items.length, 2);
});

test('expired medicine cannot be redeemed, handed over or sold, and a waiting voucher can still be refunded', async () => {
  const { state, voucherService, redemptionService } = createHarness();
  await voucherService.issueRegistrationReward(2);
  const invite = await redemptionService.createPharmacyInvitation(2, { pharmacyName: 'Green Cross Pharmacy', pharmacyUserId: 3 });
  await redemptionService.acceptPharmacyInvitation(3, { invitationId: invite.id });
  const drug = state.supplements.find((s) => s.id === 10);
  const refused = { statusCode: 409, message: /Amoxicillin 500mg has expired/ };
  const sale = { supplementId: 10, quantity: 1, paymentMethod: 'cash' };

  // In date: listed and redeemable, then it expires before the remaining payment is confirmed
  drug.expiryDate = new Date(Date.now() + 86400000);
  assert.deepEqual((await redemptionService.redeemableMedications(2, 'amox')).items.map((i) => i.id), [10]);
  const waiting = await redemptionService.redeem(2, { supplementId: 10, quantity: 1, voucherAmountKobo: 100000 }, 'exp-1');
  drug.expiryDate = new Date(Date.now() - 1000);

  assert.deepEqual((await redemptionService.redeemableMedications(2, 'amox')).items, []);
  await assert.rejects(redemptionService.redeem(2, { supplementId: 10, quantity: 1, voucherAmountKobo: 100000 }, 'exp-2'), refused);
  await assert.rejects(redemptionService.recordPrincipalPurchase(3, sale), refused);
  await assert.rejects(redemptionService.confirmRemainingPayment(3, 'principal', waiting.id, { paymentMethod: 'cash' }), { statusCode: 409, message: /refund the voucher/ });
  assert.deepEqual([state.orders.length, state.payments.length, state.redemptions.length, drug.stock], [0, 0, 1, 12]);

  // Repeating the original request still returns the same redemption, and the money can be given back
  assert.equal((await redemptionService.redeem(2, { supplementId: 10, quantity: 1, voucherAmountKobo: 100000 }, 'exp-1')).id, waiting.id);
  await redemptionService.refundRedemption(1, waiting.id, 'Medicine expired');
  assert.equal((await voucherService.summary(2)).approvedKobo, 200000);

  // No expiry date recorded: still sold as before
  drug.expiryDate = null;
  await redemptionService.recordPrincipalPurchase(3, sale);
  assert.equal(state.orders.length, 1);
});

test('remaining payment is refused when stock has run out, and works after restocking', async () => {
  const { state, voucherService, redemptionService } = createHarness();
  await voucherService.issueRegistrationReward(2);
  const invite = await redemptionService.createPharmacyInvitation(2, { pharmacyName: 'Green Cross Pharmacy', pharmacyUserId: 3 });
  await redemptionService.acceptPharmacyInvitation(3, { invitationId: invite.id });
  const drug = state.supplements.find((s) => s.id === 10);
  const waiting = await redemptionService.redeem(2, { supplementId: 10, quantity: 2, voucherAmountKobo: 100000 }, 'stock-1');
  const confirm = () => redemptionService.confirmRemainingPayment(3, 'principal', waiting.id, { paymentMethod: 'cash' });

  drug.stock = 1;
  await assert.rejects(confirm(), { statusCode: 409, message: /Not enough stock of Amoxicillin 500mg/ });
  assert.deepEqual([state.orders.length, state.payments.length, drug.stock, state.redemptions[0].status], [0, 0, 1, 'pending_payment']);

  drug.stock = 2;
  assert.equal((await confirm()).status, 'completed');
  assert.equal(drug.stock, 0);
  assert.equal((await confirm()).status, 'completed'); // repeating it does not take stock again
  assert.equal(drug.stock, 0);
});

test('unsettled redemption refund restores Benfek approved balance in immutable ledger', async () => {
  const { voucherService, redemptionService } = createHarness();
  await voucherService.issueRegistrationReward(2);
  const invite = await redemptionService.createPharmacyInvitation(2, { pharmacyName: 'Green Cross Pharmacy', pharmacyUserId: 3 });
  await redemptionService.acceptPharmacyInvitation(3, { invitationId: invite.id });

  const redemption = await redemptionService.redeem(2, { supplementId: 10, quantity: 1, voucherAmountKobo: 150000 }, 'red-refund');
  assert.equal((await voucherService.summary(2)).approvedKobo, 50000);

  const refunded = await redemptionService.refundRedemption(1, redemption.id, 'Customer cancelled pickup');
  assert.equal(refunded.status, 'refunded');
  assert.equal((await voucherService.summary(2)).approvedKobo, 200000);
});

test('push subscription persistence tracks opt-in status', async () => {
  const { voucherService } = createHarness();
  assert.equal((await voucherService.getPushStatus(2)).subscribed, false);
  await voucherService.savePushSubscription(2, { endpoint: 'browser://hls-user-2', channel: 'browser' });
  assert.equal((await voucherService.getPushStatus(2)).subscribed, true);
  await voucherService.removePushSubscription(2);
  assert.equal((await voucherService.getPushStatus(2)).subscribed, false);
});

test('DEF-0031: sales at the same moment cannot share the last unit', async () => {
  const { state, voucherService, redemptionService } = createHarness();
  const drug = state.supplements.find((s) => s.id === 10);
  drug.stock = 1;
  const sale = () => redemptionService.recordPrincipalPurchase(3, { supplementId: 10, quantity: 1, paymentMethod: 'cash' });
  const results = await Promise.allSettled(Array.from({ length: 6 }, sale));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  for (const r of results.filter((r) => r.status === 'rejected')) assert.equal(r.reason.statusCode, 409);
  assert.deepEqual([drug.stock, state.orders.length, state.payments.length], [0, 1, 1]);

  // The same for a voucher that covers the full price: the unit goes after the first check
  await voucherService.issueRegistrationReward(2);
  const invite = await redemptionService.createPharmacyInvitation(2, { pharmacyName: 'Green Cross Pharmacy', pharmacyUserId: 3 });
  await redemptionService.acceptPharmacyInvitation(3, { invitationId: invite.id });
  Object.assign(drug, { stock: 1, price: 1000 });
  const totals = voucherService.totals.bind(voucherService);
  voucherService.totals = async (...args) => { drug.stock = 0; return totals(...args); };
  await assert.rejects(redemptionService.redeem(2, { supplementId: 10, quantity: 1, voucherAmountKobo: 100000 }, 'last'), { statusCode: 409, code: 'OUT_OF_STOCK' });
  assert.deepEqual([drug.stock, state.orders.length, state.redemptions.length], [0, 1, 0]);
});

test('DEF-0025: a redemption uses only its own database connection', async () => {
  const { voucherService, redemptionService } = createHarness();
  await voucherService.issueRegistrationReward(2);
  const invite = await redemptionService.createPharmacyInvitation(2, { pharmacyName: 'Green Cross Pharmacy', pharmacyUserId: 3 });
  await redemptionService.acceptPharmacyInvitation(3, { invitationId: invite.id });
  const db = redemptionService.prisma;
  // Outside the transaction every table is out of reach, as when the pool is empty
  redemptionService.prisma = new Proxy({}, { get: (_, key) => {
    if (key === '$transaction') return (work) => work(db);
    throw new Error(`Second connection used for ${String(key)}`);
  } });
  assert.equal((await redemptionService.redeem(2, { supplementId: 10, quantity: 1, voucherAmountKobo: 100000 }, 'one')).status, 'pending_payment');
});

test('DEF-0027: an old invitation cannot take a Benfek back from the pharmacy they chose later', async () => {
  const { state, redemptionService } = createHarness();
  state.users.push({ ...state.users.find((u) => u.id === 3), id: 30, email: 'second@hls.ng', phone: '08099999999' });
  const link = async (id) => {
    const invite = await redemptionService.createPharmacyInvitation(2, { pharmacyName: 'Any', pharmacyUserId: id });
    await redemptionService.acceptPharmacyInvitation(id, { invitationId: invite.id });
    return invite;
  };
  const linked = async () => (await redemptionService.resolveLinkedPharmacy(2)).id;
  const first = await link(3);
  assert.equal((await redemptionService.acceptPharmacyInvitation(3, { code: first.code })).status, 'accepted'); // a repeat click is harmless
  await link(30);
  await assert.rejects(redemptionService.acceptPharmacyInvitation(3, { invitationId: first.id }), { statusCode: 409, message: /new invitation/ });
  assert.equal(await linked(), 30);
  await link(3); // a new invitation works
  assert.equal(await linked(), 3);
});

test('DEF-0033: a sale or redemption waits for a free connection instead of failing after 2 seconds', async () => {
  const { voucherService, redemptionService } = createHarness();
  const db = redemptionService.prisma, waits = [], run = db.$transaction;
  db.$transaction = (work, options) => { waits.push(options?.maxWait); return run(work, options); };
  await voucherService.issueRegistrationReward(2); waits.length = 0;
  const invite = await redemptionService.createPharmacyInvitation(2, { pharmacyName: 'Green Cross Pharmacy', pharmacyUserId: 3 });
  await redemptionService.acceptPharmacyInvitation(3, { invitationId: invite.id });
  const { id } = await redemptionService.redeem(2, { supplementId: 10, quantity: 1, voucherAmountKobo: 100000 }, 'w');
  await redemptionService.confirmRemainingPayment(3, 'principal', id, { paymentMethod: 'cash' });
  await redemptionService.recordPrincipalPurchase(3, { supplementId: 10, quantity: 1, paymentMethod: 'cash' });
  assert.deepEqual(waits, [15000, 15000, 15000, 15000, 15000]);
});
