import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../utilities/errors';
import { SYSTEM_PRINCIPAL_EMAIL } from '../utilities/benfek-link.utility';

const DAY = 86400000;
export const lagosToday = () => new Date(Date.now() + 3600000).toISOString().slice(0, 10);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
});
export const growthRange = z.object({ start: day, end: day }).strict().superRefine((value, ctx) => {
  const days = (Date.parse(value.end) - Date.parse(value.start)) / DAY;
  if (days < 0 || days > 365 || value.end > lagosToday()) ctx.addIssue({ code: 'custom', message: 'Choose up to 366 days, ending no later than today.' });
});
export const socialSnapshotInput = z.object({ platform: z.enum(['Instagram', 'Facebook', 'TikTok', 'YouTube']),
  observedOn: day.refine(value => value <= lagosToday()), followers: z.number().int().min(0).max(2147483647) }).strict();
type Count = number | bigint | string | null;
const number = (value: Count) => {
  const result = Number(value || 0);
  if (!Number.isSafeInteger(result)) throw new AppError('This metric exceeds the supported numeric range.', 500);
  return result;
};
type RoleRow = { role: string; total: Count; added: Count; previous: Count };
type DayRow = { day: string; role: string; count: Count };
type PaidRow = { day: string; count: Count; kobo: Count };
type VoucherRow = { claims: Count; previousClaims: Count; credits: Count; redeemed: Count; movement: Count };
type ProductRow = { status: string; count: Count };
type CohortRow = { registered: Count; assessed: Count; connected: Count; purchased: Count };

export class GrowthService {
  constructor(private readonly prisma: PrismaClient) {}
  async authorize(id: number) {
    const user = await this.prisma.user.findUnique({ where: { id }, select: { role: true } });
    if (user?.role !== 'admin') throw new AppError('Administrator access is required.', 403, 'FORBIDDEN');
  }

  async snapshot(actorId: number, data: z.infer<typeof socialSnapshotInput>) {
    // Historical snapshots are immutable: record another date rather than silently rewriting growth.
    try {
      return await this.prisma.socialAudienceSnapshot.create({ data: {
        ...data, observedOn: new Date(`${data.observedOn}T00:00:00Z`), recordedBy: actorId,
      }, select: { platform: true, observedOn: true, followers: true } });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') throw new AppError('A snapshot already exists for this platform and date.', 409, 'CONFLICT');
      throw error;
    }
  }

  async overview(input: z.infer<typeof growthRange>) {
    const { start: startDay, end: endDay } = growthRange.parse(input);
    const start = new Date(`${startDay}T00:00:00+01:00`);
    const end = new Date(new Date(`${endDay}T00:00:00+01:00`).getTime() + DAY);
    const days = Math.round((end.getTime() - start.getTime()) / DAY);
    const previousStart = new Date(start.getTime() - days * DAY);
    const generatedAt = new Date();
    return this.prisma.$transaction(async tx => {
      const roles = await tx.$queryRaw<RoleRow[]>`
        SELECT role, COUNT(*) total, SUM(createdAt >= ${start}) added,
          SUM(createdAt >= ${previousStart} AND createdAt < ${start}) previous
        FROM User WHERE createdAt < ${end} AND email <> ${SYSTEM_PRINCIPAL_EMAIL} GROUP BY role`;
      const registrations = await tx.$queryRaw<DayRow[]>`
        SELECT DATE_FORMAT(DATE_ADD(createdAt, INTERVAL 1 HOUR), '%Y-%m-%d') day, role, COUNT(*) count
        FROM User WHERE createdAt >= ${start} AND createdAt < ${end} AND email <> ${SYSTEM_PRINCIPAL_EMAIL}
        GROUP BY day, role ORDER BY day`;
      const paid = await tx.$queryRaw<PaidRow[]>`
        SELECT DATE_FORMAT(DATE_ADD(COALESCE(paidAt, createdAt), INTERVAL 1 HOUR), '%Y-%m-%d') day,
          COUNT(*) count, SUM(CAST(ROUND(amount * 100) AS SIGNED)) kobo
        FROM Payment WHERE status = 'success' AND currency = 'NGN'
          AND COALESCE(paidAt, createdAt) >= ${previousStart} AND COALESCE(paidAt, createdAt) < ${end}
        GROUP BY day ORDER BY day`;
      const vouchers = await tx.$queryRaw<VoucherRow[]>`
        SELECT COUNT(DISTINCT CASE WHEN createdAt >= ${start} AND amountKobo > 0 AND entryType IN ('task_reward', 'registration_reward', 'manual_credit') THEN userId END) claims,
          COUNT(DISTINCT CASE WHEN createdAt < ${start} AND amountKobo > 0 AND entryType IN ('task_reward', 'registration_reward', 'manual_credit') THEN userId END) previousClaims,
          COALESCE(SUM(CASE WHEN createdAt >= ${start} AND amountKobo > 0 AND entryType IN ('task_reward', 'registration_reward', 'manual_credit') THEN amountKobo ELSE 0 END), 0) credits,
          COALESCE(SUM(CASE WHEN createdAt >= ${start} AND entryType IN ('redemption', 'refund') THEN -amountKobo ELSE 0 END), 0) redeemed,
          COALESCE(SUM(CASE WHEN createdAt >= ${start} THEN amountKobo ELSE 0 END), 0) movement
        FROM VoucherLedger WHERE status = 'approved' AND createdAt >= ${previousStart} AND createdAt < ${end}`;
      const pending = await tx.voucherSubmission.count({ where: { status: 'pending_review', confirmedAt: { gte: start, lt: end } } });
      const approvedFollows = await tx.voucherSubmission.count({ where: { status: 'approved', reviewedAt: { gte: start, lt: end } } });
      const products = await tx.$queryRaw<ProductRow[]>`SELECT status, COUNT(*) count FROM Supplement GROUP BY status`;
      const cohort = await tx.$queryRaw<CohortRow[]>`
        SELECT COUNT(*) registered,
          SUM(EXISTS(SELECT 1 FROM QuizCode q WHERE q.usedBy = u.id AND q.preferenceBudget IS NOT NULL AND q.createdAt < ${end})
            OR EXISTS(SELECT 1 FROM NutrientType n WHERE n.userId = u.id AND n.preferenceId IS NOT NULL AND n.createdAt < ${end})) assessed,
          SUM(EXISTS(SELECT 1 FROM PharmacyRequest p WHERE p.userId = u.id AND p.status = 'accepted' AND p.acceptedAt < ${end})) connected,
          SUM(EXISTS(SELECT 1 FROM Payment p WHERE p.userId = u.id AND p.status = 'success' AND p.currency = 'NGN'
            AND COALESCE(p.paidAt,p.createdAt) >= u.createdAt AND COALESCE(p.paidAt,p.createdAt) < ${end})) purchased
        FROM User u WHERE u.role = 'benfek' AND u.createdAt >= ${start} AND u.createdAt < ${end}`;
      const snapshots = await tx.socialAudienceSnapshot.findMany({
        where: { observedOn: { lte: new Date(`${endDay}T00:00:00Z`) } },
        orderBy: { observedOn: 'desc' },
        select: { platform: true, observedOn: true, followers: true },
      });
      const roleCount = (role: string) => {
        const row = roles.find(row => row.role === role);
        return { total: number(row?.total || 0), added: number(row?.added || 0), previous: number(row?.previous || 0) };
      };
      const sumPaid = (previous: boolean, field: 'count' | 'kobo') => paid
        .filter(row => previous ? row.day < startDay : row.day >= startDay).reduce((sum, row) => sum + number(row[field]), 0);
      const benfeks = roleCount('benfek'), principals = roleCount('principal');
      let benfekTotal = benfeks.total - benfeks.added, principalTotal = principals.total - principals.added;
      const growth = Array.from({ length: days }, (_, index) => {
        const day = new Date(Date.parse(startDay) + index * DAY).toISOString().slice(0, 10);
        const added = (role: string) => number(registrations.find(row => row.day === day && row.role === role)?.count || 0);
        const newBenfeks = added('benfek'), newPrincipals = added('principal');
        benfekTotal += newBenfeks; principalTotal += newPrincipals;
        return { day, newBenfeks, newPrincipals, benfeks: benfekTotal, principals: principalTotal };
      });
      const social = ['Instagram', 'Facebook', 'TikTok', 'YouTube'].map(platform => {
        const latest = snapshots.find(row => row.platform === platform);
        const baseline = snapshots.find(row => row.platform === platform && row.observedOn.toISOString().slice(0, 10) < startDay);
        return { platform, followers: latest?.followers ?? null,
          observedOn: latest?.observedOn.toISOString().slice(0, 10) ?? null,
          change: latest && baseline && latest.observedOn.toISOString().slice(0, 10) >= startDay
            ? latest.followers - baseline.followers : null, source: 'Manual snapshot' };
      });
      const activated = cohort[0];
      return {
        generatedAt: generatedAt.toISOString(), range: { start: startDay, end: endDay, timezone: 'Africa/Lagos', days,
          previousStart: new Date(previousStart.getTime() + 3600000).toISOString().slice(0, 10) },
        totals: { benfeks, principals, roles: roles.map(row => ({ role: row.role, ...roleCount(row.role) })),
          activeProducts: products.filter(row => ['in_stock', 'active', 'available'].includes(row.status.toLowerCase())).reduce((sum, row) => sum + number(row.count), 0),
          uploadedProducts: products.reduce((sum, row) => sum + number(row.count), 0),
          productStatuses: products.map(row => ({ status: row.status, count: number(row.count) })) },
        activity: { paidOrders: sumPaid(false, 'count'), previousPaidOrders: sumPaid(true, 'count'), grossSalesKobo: sumPaid(false, 'kobo'),
          previousGrossSalesKobo: sumPaid(true, 'kobo'), vouchersClaimed: number(vouchers[0].claims), previousVouchersClaimed: number(vouchers[0].previousClaims) },
        growth, social,
        activation: { registered: number(activated.registered), assessed: number(activated.assessed), connected: number(activated.connected), purchased: number(activated.purchased) },
        voucher: { approvedKobo: number(vouchers[0].credits), netMovementKobo: number(vouchers[0].movement),
          redeemedKobo: Math.max(0, number(vouchers[0].redeemed)),
          pending, approvedFollows, redemptionAvailable: true },
        definitions: [
          'Account totals reflect current roles and accounts registered through the period end; deleted accounts and historical role changes are not reconstructed.',
          'Products are current stored product records, not distinct medicines or historical inventory. Active statuses: in_stock, active, available.',
          'Gross sales count successful NGN payments by paid date, falling back to creation date; they are not HLS revenue. Refunded payments are excluded.',
          'Vouchers claimed means unique users receiving approved task, registration or manual credits during the period, not voucher redemptions.',
          'Activation milestones are independent counts in the new-Benfek cohort, measured through the period end using current saved state. They are not a strict funnel.',
          'Pharmacy connected requires an accepted pharmacy request, not a typed pharmacy name. Missing historical completion timestamps limit retrospective activation accuracy.',
          'Follower changes compare the last snapshot before the period with the latest snapshot through its end. Missing snapshots are unavailable, not zero.',
          'Redeemed voucher amount measures medication voucher redemptions minus voucher refunds during the period (in kobo). Net movement is approved ledger activity, not the closing voucher balance.',
        ],
      };
    }, { isolationLevel: 'RepeatableRead', timeout: 30000, maxWait: 20000 });
  }
}

export function growthCsv(data: Awaited<ReturnType<GrowthService['overview']>>) {
  const rows: Array<Array<string | number | null>> = [
    ['HLS growth report', data.range.start, data.range.end, 'Africa/Lagos'], ['Metric', 'Value'],
    ['Total Benfeks', data.totals.benfeks.total], ['New Benfeks', data.totals.benfeks.added],
    ['Total principals', data.totals.principals.total], ['New principals', data.totals.principals.added],
    ['Previous period start', data.range.previousStart], ['Previous new Benfeks', data.totals.benfeks.previous],
    ['Previous new principals', data.totals.principals.previous], ['Previous paid orders', data.activity.previousPaidOrders],
    ['Previous gross sales (kobo)', data.activity.previousGrossSalesKobo], ['Previous vouchers claimed', data.activity.previousVouchersClaimed],
    ['Active products (current)', data.totals.activeProducts], ['Uploaded products (current)', data.totals.uploadedProducts],
    ['Paid orders', data.activity.paidOrders], ['Gross sales (kobo; not HLS revenue)', data.activity.grossSalesKobo],
    ['Vouchers claimed (unique users)', data.activity.vouchersClaimed], ['Approved voucher credits (kobo)', data.voucher.approvedKobo],
    ['Redeemed voucher amount (kobo)', data.voucher.redemptionAvailable ? data.voucher.redeemedKobo : null], ['Net voucher movement (kobo)', data.voucher.netMovementKobo], ['Awaiting review', data.voucher.pending],
    ['Cohort registered', data.activation.registered], ['Cohort assessed', data.activation.assessed], ['Cohort pharmacy connected', data.activation.connected], ['Cohort purchased', data.activation.purchased],
    [], ['Day', 'New Benfeks', 'Total Benfeks', 'New principals', 'Total principals'],
    ...data.growth.map(row => [row.day, row.newBenfeks, row.benfeks, row.newPrincipals, row.principals]),
    [], ['Platform', 'Followers', 'Change', 'Snapshot date'], ...data.social.map(row => [row.platform, row.followers, row.change, row.observedOn]),
    [], ['Definitions'], ...data.definitions.map(text => [text]),
  ];
  return rows.map(row => row.map(value => `"${String(value ?? 'Unavailable').replace(/"/g, '""')}"`).join(',')).join('\r\n');
}
