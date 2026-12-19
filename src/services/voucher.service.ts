import { createHash } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { AppError } from '../utilities/errors';
import { VoucherNotificationService } from './voucher-notification.service';

export const VOUCHER_SUBMITTED_MESSAGE = 'Your voucher update will be done as soon as we confirm.';
export const VOUCHER_APPROVED_MESSAGE = '₦1,000 has been added to your voucher.';
export const VOUCHER_REJECTED_MESSAGE = 'Your task submission could not be confirmed.';
export const VOUCHER_REGISTRATION_APPROVED_MESSAGE = '₦2,000 welcome voucher has been added to your account.';
export const VOUCHER_REGISTRATION_PENDING_MESSAGE = 'Your ₦2,000 welcome voucher is awaiting review.';

export const DEFAULT_VOUCHER_SETTINGS = {
  registrationRewardEnabled: true,
  registrationRewardKobo: 200000,
  registrationRequiresApproval: false,
  manualLoadingEnabled: false,
  pendingCountsTowardCapacity: true,
};

export type VoucherSettingsData = typeof DEFAULT_VOUCHER_SETTINGS;

export type PaginationMeta = {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
};

const REWARD = 100000;
const STATUSES = ['opened', 'pending_review', 'approved'] as const;

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export function normalizePage(query: { page?: unknown; limit?: unknown } = {}) {
  const page = Math.max(1, Number.parseInt(String(query.page ?? 1), 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(String(query.limit ?? 20), 10) || 20));
  return { page, limit, skip: (page - 1) * limit };
}

export function buildPagination(total: number, page: number, limit: number): PaginationMeta {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return {
    total,
    page,
    limit,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  };
}

export const formatNaira = (kobo: number) =>
  new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 0 }).format(kobo / 100);

export class VoucherService {
  private readonly externalNotifications: VoucherNotificationService;

  constructor(private readonly prisma: PrismaClient) {
    this.externalNotifications = new VoucherNotificationService(prisma);
  }

  async authorize(userId: number, role: 'benfek' | 'admin' | 'principal' | Array<'benfek' | 'admin' | 'principal'>) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    const actual = String(user?.role || '').toLowerCase();
    const allowed = Array.isArray(role) ? role : [role];
    const normalizedAllowed = allowed.flatMap((item) => (item === 'principal' ? ['principal', 'pharmacy'] : [item]));
    if (!normalizedAllowed.includes(actual)) {
      throw new AppError('You do not have access to this voucher action.', 403, 'FORBIDDEN');
    }
    return actual;
  }

  async getSettings(db: Db = this.prisma): Promise<VoucherSettingsData> {
    if (!('voucherSetting' in db) || !db.voucherSetting?.findUnique) {
      return { ...DEFAULT_VOUCHER_SETTINGS };
    }
    const row = await db.voucherSetting.findUnique({ where: { id: 1 } });
    if (!row) return { ...DEFAULT_VOUCHER_SETTINGS };
    return {
      registrationRewardEnabled: row.registrationRewardEnabled,
      registrationRewardKobo: row.registrationRewardKobo,
      registrationRequiresApproval: row.registrationRequiresApproval,
      manualLoadingEnabled: row.manualLoadingEnabled,
      pendingCountsTowardCapacity: row.pendingCountsTowardCapacity,
    };
  }

  async updateSettings(
    adminId: number,
    patch: Partial<{
      registrationRewardEnabled: boolean;
      registrationRewardKobo: number;
      registrationRequiresApproval: boolean;
      manualLoadingEnabled: boolean;
      pendingCountsTowardCapacity: boolean;
    }>,
  ): Promise<VoucherSettingsData> {
    const current = await this.getSettings();
    const next = {
      registrationRewardEnabled: patch.registrationRewardEnabled ?? current.registrationRewardEnabled,
      registrationRewardKobo: patch.registrationRewardKobo ?? current.registrationRewardKobo,
      registrationRequiresApproval: patch.registrationRequiresApproval ?? current.registrationRequiresApproval,
      manualLoadingEnabled: patch.manualLoadingEnabled ?? current.manualLoadingEnabled,
      pendingCountsTowardCapacity: patch.pendingCountsTowardCapacity ?? current.pendingCountsTowardCapacity,
    };
    await this.prisma.voucherSetting.upsert({
      where: { id: 1 },
      create: { id: 1, ...next, updatedBy: adminId },
      update: { ...next, updatedBy: adminId },
    });
    return next;
  }

  private async hasQualifyingPharmacy(userId: number, db: Db = this.prisma): Promise<boolean> {
    const request = await db.pharmacyRequest?.findUnique?.({
      where: { userId },
      select: { status: true, pharmacyUserId: true },
    });
    if (request?.status === 'accepted' && request.pharmacyUserId) return true;
    const invitation = await db.pharmacyInvitation?.findFirst?.({
      where: { benfekId: userId, status: 'accepted', pharmacyUserId: { not: null } },
      select: { id: true },
    });
    return Boolean(invitation);
  }

  async totals(userId: number, db: Db = this.prisma) {
    const [approved, pendingSubmissions, pendingRegistration] = await Promise.all([
      db.voucherLedger.aggregate({ where: { userId, status: 'approved' }, _sum: { amountKobo: true } }),
      db.voucherLedger.aggregate({
        where: { userId, status: 'pending', submission: { status: 'pending_review' } },
        _sum: { amountKobo: true },
      }),
      db.voucherRegistrationClaim?.findUnique
        ? db.voucherRegistrationClaim.findUnique({
            where: { userId },
            select: { status: true, rewardKobo: true },
          })
        : Promise.resolve(null),
    ]);
    const registrationPendingKobo = pendingRegistration?.status === 'pending_review' ? pendingRegistration.rewardKobo : 0;
    return {
      approvedKobo: approved._sum.amountKobo || 0,
      pendingKobo: (pendingSubmissions._sum.amountKobo || 0) + registrationPendingKobo,
    };
  }

  async summary(userId: number) {
    const [balance, hasPharmacy] = await Promise.all([
      this.totals(userId),
      this.hasQualifyingPharmacy(userId),
    ]);
    return {
      ...balance,
      spendingStatus: (balance.approvedKobo > 0 && hasPharmacy ? 'eligible' : 'locked') as 'eligible' | 'locked',
    };
  }

  private async reservedCount(tx: Db, taskId: number, settings?: VoucherSettingsData) {
    const config = settings || (await this.getSettings(tx));
    const statuses = config.pendingCountsTowardCapacity ? ['pending_review', 'approved'] : ['approved'];
    return tx.voucherSubmission.count({ where: { taskId, status: { in: statuses } } });
  }

  private async reservedMap(taskIds: number[], settings?: VoucherSettingsData) {
    if (!taskIds.length) return new Map<number, number>();
    const config = settings || (await this.getSettings());
    const statuses = config.pendingCountsTowardCapacity ? ['pending_review', 'approved'] : ['approved'];
    const rows = await this.prisma.voucherSubmission.groupBy({
      by: ['taskId'],
      where: { taskId: { in: taskIds }, status: { in: statuses } },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.taskId, row._count._all]));
  }

  private shape(
    task: { id: number; platform: string; title: string; rewardKobo: number; endsAt: Date; participantLimit: number; isOpen: boolean },
    used: number,
    submission?: { status: string; rejectReason: string | null; handle: string | null },
  ) {
    const expired = !task.isOpen || task.endsAt.getTime() <= Date.now();
    const status = submission ? submission.status : expired ? 'expired' : 'available';
    return {
      id: task.id,
      platform: task.platform,
      title: task.title,
      rewardKobo: task.rewardKobo,
      endsAt: task.endsAt.toISOString(),
      placesLeft: Math.max(0, task.participantLimit - used),
      isOpen: task.isOpen && !expired,
      status,
      rejectReason: submission?.status === 'rejected' ? submission.rejectReason || undefined : undefined,
      handle: submission?.handle || undefined,
    };
  }

  async tasks(
    userId: number,
    query: { page?: unknown; limit?: unknown; platform?: string; status?: string; q?: string } = {},
  ) {
    const settings = await this.getSettings();
    const { page, limit, skip } = normalizePage(query);
    const search = query.q?.trim();
    const where: Prisma.VoucherTaskWhereInput = {
      ...(query.platform ? { platform: query.platform } : {}),
      ...(search ? { OR: [{ title: { contains: search } }, { platform: { contains: search } }] } : {}),
    };

    const allTasks = await this.prisma.voucherTask.findMany({ where, orderBy: [{ endsAt: 'asc' }, { id: 'desc' }] });
    const ids = allTasks.map((task) => task.id);
    const [used, submissions] = await Promise.all([
      this.reservedMap(ids, settings),
      ids.length
        ? this.prisma.voucherSubmission.findMany({
            where: { userId, taskId: { in: ids } },
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
    ]);

    const shaped = allTasks.map((task) => {
      const own = submissions.filter((row) => row.taskId === task.id);
      const current = own.find((row) => STATUSES.includes(row.status as (typeof STATUSES)[number])) || own[0];
      return this.shape(task, used.get(task.id) || 0, current);
    });

    const filtered = query.status ? shaped.filter((item) => item.status === query.status) : shaped;
    const total = filtered.length;
    const items = filtered.slice(skip, skip + limit);
    return { items, pagination: buildPagination(total, page, limit) };
  }

  async task(userId: number, taskId: number) {
    const task = await this.prisma.voucherTask.findUnique({ where: { id: taskId } });
    if (!task) throw new AppError('Voucher task not found.', 404, 'NOT_FOUND');
    const settings = await this.getSettings();
    const [used, own] = await Promise.all([
      this.reservedCount(this.prisma, taskId, settings),
      this.prisma.voucherSubmission.findMany({ where: { userId, taskId }, orderBy: { createdAt: 'desc' } }),
    ]);
    const current = own.find((row) => STATUSES.includes(row.status as (typeof STATUSES)[number])) || own[0];
    return this.shape(task, used, current);
  }

  private async assertCapacity(tx: Tx, taskId: number, settings?: VoucherSettingsData) {
    const [task] = await tx.$queryRaw<Array<{ id: number; endsAt: Date; participantLimit: number; isOpen: number | boolean; rewardKobo: number; destinationUrl: string }>>`
      SELECT id, endsAt, participantLimit, isOpen, rewardKobo, destinationUrl FROM VoucherTask WHERE id = ${taskId} FOR UPDATE`;
    if (!task) throw new AppError('Voucher task not found.', 404, 'NOT_FOUND');
    if (!task.isOpen || new Date(task.endsAt).getTime() <= Date.now()) {
      throw new AppError('This task has ended.', 409, 'TASK_EXPIRED');
    }
    const used = await this.reservedCount(tx, taskId, settings);
    if (used >= task.participantLimit) throw new AppError('This task is full.', 409, 'TASK_FULL');
    return task;
  }

  async open(userId: number, taskId: number) {
    const settings = await this.getSettings();
    return this.prisma.$transaction(async (tx) => {
      const task = await this.assertCapacity(tx, taskId, settings);
      const existing = await tx.voucherSubmission.findUnique({ where: { taskId_userId_activeSlot: { taskId, userId, activeSlot: 1 } } });
      if (existing && existing.status !== 'opened') {
        throw new AppError('You have already submitted this task.', 409, 'ALREADY_SUBMITTED');
      }
      if (!existing) {
        await tx.voucherSubmission.create({ data: { taskId, userId, activeSlot: 1, status: 'opened', rewardKobo: task.rewardKobo } });
      }
      return { destinationUrl: task.destinationUrl };
    }, { timeout: 15000 });
  }

  async notice(tx: Tx, userId: number, sourceKey: string, title: string, message: string, href = '/benfek/voucher') {
    await tx.principalNotification.upsert({
      where: { userId_sourceKey: { userId, sourceKey } },
      create: { userId, type: 'voucher', sourceKey, title, message, href, fingerprint: hash(message) },
      update: { title, message, href, fingerprint: hash(message), isRead: false, isDeleted: false },
    });
  }

  private dispatchPushAsync(userId: number, title: string, message: string, href = '/benfek/voucher') {
    void this.externalNotifications.dispatchExternalChannels(userId, title, message, href);
  }

  async submit(userId: number, taskId: number, handle: string, key: string) {
    const clean = handle.trim();
    const submitKey = hash(`${userId}:${taskId}:${key}`);
    const settings = await this.getSettings();
    const result = await this.prisma.$transaction(async (tx) => {
      const replay = await tx.voucherSubmission.findUnique({ where: { submitKey } });
      if (replay) {
        if (replay.handle !== clean) throw new AppError('Use a new submission request for a different username.', 409, 'IDEMPOTENCY_CONFLICT');
        return { submission: replay, isNew: false };
      }
      const task = await this.assertCapacity(tx, taskId, settings);
      const opened = await tx.voucherSubmission.findUnique({ where: { taskId_userId_activeSlot: { taskId, userId, activeSlot: 1 } } });
      if (!opened) throw new AppError('Open the social channel before confirming this task.', 409, 'OPEN_REQUIRED');
      if (opened.status !== 'opened') throw new AppError('You have already submitted this task.', 409, 'ALREADY_SUBMITTED');
      const updated = await tx.voucherSubmission.update({
        where: { id: opened.id },
        data: { status: 'pending_review', handle: clean, submitKey, confirmedAt: new Date() },
      });
      await tx.voucherLedger.create({
        data: {
          userId,
          submissionId: updated.id,
          eventKey: `submission:${updated.id}:pending`,
          entryType: 'task_submitted',
          status: 'pending',
          amountKobo: task.rewardKobo,
          note: `Task submission (${clean}) awaiting review`,
        },
      });
      await this.notice(tx, userId, `voucher_submitted:${updated.id}`, 'Voucher submission received', VOUCHER_SUBMITTED_MESSAGE);
      return { submission: updated, isNew: true };
    }, { timeout: 15000 });

    if (result.isNew) {
      this.dispatchPushAsync(userId, 'Voucher submission received', VOUCHER_SUBMITTED_MESSAGE);
    }
    return result.submission;
  }

  async adminTasks(query: { page?: unknown; limit?: unknown; platform?: string; isOpen?: string; q?: string } = {}) {
    const settings = await this.getSettings();
    const { page, limit, skip } = normalizePage(query);
    const search = query.q?.trim();
    const where: Prisma.VoucherTaskWhereInput = {
      ...(query.platform ? { platform: query.platform } : {}),
      ...(query.isOpen === 'true' ? { isOpen: true } : query.isOpen === 'false' ? { isOpen: false } : {}),
      ...(search ? { OR: [{ title: { contains: search } }, { platform: { contains: search } }] } : {}),
    };
    const [total, tasks] = await Promise.all([
      this.prisma.voucherTask.count({ where }),
      this.prisma.voucherTask.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: limit }),
    ]);
    const used = await this.reservedMap(tasks.map((task) => task.id), settings);
    const items = tasks.map((task) => ({
      ...task,
      endsAt: task.endsAt.toISOString(),
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
      reserved: used.get(task.id) || 0,
      placesLeft: Math.max(0, task.participantLimit - (used.get(task.id) || 0)),
    }));
    return { items, pagination: buildPagination(total, page, limit) };
  }

  async saveTask(
    adminId: number,
    data: { platform: string; title: string; destinationUrl: string; endsAt: Date; participantLimit: number; isOpen?: boolean },
    id?: number,
  ) {
    if (!id) {
      return this.prisma.voucherTask.create({
        data: { ...data, rewardKobo: REWARD, isOpen: data.isOpen ?? true, createdBy: adminId },
      });
    }
    const settings = await this.getSettings();
    return this.prisma.$transaction(async (tx) => {
      const [task] = await tx.$queryRaw<Array<{ id: number }>>`SELECT id FROM VoucherTask WHERE id = ${id} FOR UPDATE`;
      if (!task) throw new AppError('Voucher task not found.', 404, 'NOT_FOUND');
      const used = await this.reservedCount(tx, id, settings);
      if (data.participantLimit < used) throw new AppError('Participant limit cannot be lower than existing submissions.', 409, 'LIMIT_TOO_LOW');
      return tx.voucherTask.update({
        where: { id },
        data: { ...data, rewardKobo: REWARD, ...(data.isOpen === undefined ? {} : { isOpen: data.isOpen }) },
      });
    }, { timeout: 15000 });
  }

  async submissions(query: { page?: unknown; limit?: unknown; status?: string; platform?: string; q?: string } = {}) {
    const { page, limit, skip } = normalizePage(query);
    const status = query.status || 'pending_review';
    const search = query.q?.trim();
    const where: Prisma.VoucherSubmissionWhereInput = {
      ...(status === 'all' ? {} : { status }),
      ...(query.platform ? { task: { platform: query.platform } } : {}),
      ...(search
        ? {
            OR: [
              { handle: { contains: search } },
              { task: { title: { contains: search } } },
              { user: { firstName: { contains: search } } },
              { user: { lastName: { contains: search } } },
              { user: { email: { contains: search } } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      this.prisma.voucherSubmission.count({ where }),
      this.prisma.voucherSubmission.findMany({
        where,
        orderBy: [{ confirmedAt: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
        include: {
          task: { select: { id: true, title: true, platform: true } },
          user: { select: { id: true, firstName: true, lastName: true, email: true } },
        },
      }),
    ]);
    return { items, pagination: buildPagination(total, page, limit) };
  }

  async review(adminId: number, submissionId: number, approve: boolean, reason?: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ id: number; userId: number; status: string; rewardKobo: number }>>`
        SELECT id, userId, status, rewardKobo FROM VoucherSubmission WHERE id = ${submissionId} FOR UPDATE`;
      if (!row) throw new AppError('Submission not found.', 404, 'NOT_FOUND');
      if (row.status === 'approved') {
        if (approve) return { status: 'approved', userId: row.userId, notify: false };
        throw new AppError('This submission has already been approved.', 409, 'ALREADY_REVIEWED');
      }
      if (row.status === 'rejected') {
        if (!approve) return { status: 'rejected', userId: row.userId, notify: false };
        throw new AppError('This submission has already been rejected.', 409, 'ALREADY_REVIEWED');
      }
      if (row.status !== 'pending_review') throw new AppError('Submission is not awaiting review.', 409, 'INVALID_STATE');
      if (approve) {
        await tx.voucherSubmission.update({
          where: { id: row.id },
          data: { status: 'approved', reviewedBy: adminId, reviewedAt: new Date() },
        });
        await tx.voucherLedger.create({
          data: {
            userId: row.userId,
            submissionId: row.id,
            eventKey: `submission:${row.id}:approved`,
            entryType: 'task_reward',
            status: 'approved',
            amountKobo: row.rewardKobo,
            actorId: adminId,
            note: 'Approved social task reward',
          },
        });
        await this.notice(tx, row.userId, `voucher_approved:${row.id}`, 'Voucher approved', VOUCHER_APPROVED_MESSAGE);
        return { status: 'approved', userId: row.userId, notify: true };
      }
      const message = reason?.trim() || VOUCHER_REJECTED_MESSAGE;
      await tx.voucherSubmission.update({
        where: { id: row.id },
        data: { status: 'rejected', activeSlot: null, reviewedBy: adminId, reviewedAt: new Date(), rejectReason: message },
      });
      await this.notice(tx, row.userId, `voucher_rejected:${row.id}`, 'Voucher submission rejected', message);
      return { status: 'rejected', userId: row.userId, notify: true, message };
    }, { timeout: 15000 });

    if (result.notify) {
      if (result.status === 'approved') {
        this.dispatchPushAsync(result.userId, 'Voucher approved', VOUCHER_APPROVED_MESSAGE);
      } else {
        this.dispatchPushAsync(result.userId, 'Voucher submission rejected', result.message || VOUCHER_REJECTED_MESSAGE);
      }
    }
    return { status: result.status };
  }

  /**
   * Awards the once-only NGN 2,000 welcome voucher to newly registered unreferred Benfeks.
   * Existing accounts are not backfilled; uniqueness is enforced by VoucherRegistrationClaim.userId
   * and VoucherLedger.eventKey.
   */
  async issueRegistrationReward(userId: number) {
    const settings = await this.getSettings();
    if (!settings.registrationRewardEnabled || settings.registrationRewardKobo <= 0) {
      return { awarded: false, reason: 'disabled' as const };
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.voucherRegistrationClaim.findUnique({ where: { userId } });
      if (existing) return { awarded: false, status: existing.status, claim: existing, isNew: false };

      const status = settings.registrationRequiresApproval ? 'pending_review' : 'approved';
      const rewardKobo = settings.registrationRewardKobo;
      const claim = await tx.voucherRegistrationClaim.create({
        data: {
          userId,
          status,
          rewardKobo,
          reviewedAt: status === 'approved' ? new Date() : null,
        },
      });

      if (status === 'approved') {
        await tx.voucherLedger.create({
          data: {
            userId,
            eventKey: `registration:${userId}:approved`,
            entryType: 'registration_reward',
            status: 'approved',
            amountKobo: rewardKobo,
            note: 'Welcome voucher for unreferred registration',
          },
        });
        const msg = `${formatNaira(rewardKobo)} welcome voucher has been added to your account.`;
        await this.notice(tx, userId, `voucher_registration_approved:${userId}`, 'Welcome voucher added', msg);
        return { awarded: true, status, claim, isNew: true, title: 'Welcome voucher added', message: msg };
      }

      await tx.voucherLedger.create({
        data: {
          userId,
          eventKey: `registration:${userId}:pending`,
          entryType: 'registration_reward',
          status: 'pending',
          amountKobo: rewardKobo,
          note: 'Welcome voucher for unreferred registration (awaiting review)',
        },
      });
      const msg = `Your ${formatNaira(rewardKobo)} welcome voucher is awaiting review.`;
      await this.notice(tx, userId, `voucher_registration_pending:${userId}`, 'Welcome voucher pending', msg);
      return { awarded: true, status, claim, isNew: true, title: 'Welcome voucher pending', message: msg };
    }, { timeout: 15000 });

    if (result.isNew && result.title && result.message) {
      this.dispatchPushAsync(userId, result.title, result.message);
    }
    return { awarded: result.awarded, status: result.status, claim: result.claim };
  }

  async registrationClaims(query: { page?: unknown; limit?: unknown; status?: string; q?: string } = {}) {
    const { page, limit, skip } = normalizePage(query);
    const status = query.status || 'pending_review';
    const search = query.q?.trim();
    const where: Prisma.VoucherRegistrationClaimWhereInput = {
      ...(status === 'all' ? {} : { status }),
      ...(search
        ? {
            user: {
              OR: [
                { firstName: { contains: search } },
                { lastName: { contains: search } },
                { email: { contains: search } },
              ],
            },
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      this.prisma.voucherRegistrationClaim.count({ where }),
      this.prisma.voucherRegistrationClaim.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        skip,
        take: limit,
        include: { user: { select: { id: true, firstName: true, lastName: true, email: true, createdAt: true } } },
      }),
    ]);
    return { items, pagination: buildPagination(total, page, limit) };
  }

  async reviewRegistrationClaim(adminId: number, claimId: number, approve: boolean, reason?: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ id: number; userId: number; status: string; rewardKobo: number }>>`
        SELECT id, userId, status, rewardKobo FROM VoucherRegistrationClaim WHERE id = ${claimId} FOR UPDATE`;
      if (!row) throw new AppError('Registration voucher claim not found.', 404, 'NOT_FOUND');
      if (row.status === 'approved') {
        if (approve) return { status: 'approved', userId: row.userId, notify: false };
        throw new AppError('This registration reward has already been approved.', 409, 'ALREADY_REVIEWED');
      }
      if (row.status === 'rejected') {
        if (!approve) return { status: 'rejected', userId: row.userId, notify: false };
        throw new AppError('This registration reward has already been rejected.', 409, 'ALREADY_REVIEWED');
      }
      if (approve) {
        await tx.voucherRegistrationClaim.update({
          where: { id: row.id },
          data: { status: 'approved', reviewedBy: adminId, reviewedAt: new Date() },
        });
        await tx.voucherLedger.create({
          data: {
            userId: row.userId,
            eventKey: `registration:${row.userId}:approved`,
            entryType: 'registration_reward',
            status: 'approved',
            amountKobo: row.rewardKobo,
            actorId: adminId,
            note: 'Approved welcome voucher for unreferred registration',
          },
        });
        const msg = `${formatNaira(row.rewardKobo)} welcome voucher has been added to your account.`;
        await this.notice(tx, row.userId, `voucher_registration_approved:${row.userId}`, 'Welcome voucher approved', msg);
        return { status: 'approved', userId: row.userId, notify: true, title: 'Welcome voucher approved', message: msg };
      }
      const message = reason?.trim() || 'Your welcome voucher could not be approved.';
      await tx.voucherRegistrationClaim.update({
        where: { id: row.id },
        data: { status: 'rejected', reviewedBy: adminId, reviewedAt: new Date(), rejectReason: message },
      });
      await this.notice(tx, row.userId, `voucher_registration_rejected:${row.userId}`, 'Welcome voucher rejected', message);
      return { status: 'rejected', userId: row.userId, notify: true, title: 'Welcome voucher rejected', message };
    }, { timeout: 15000 });

    if (result.notify && result.title && result.message) {
      this.dispatchPushAsync(result.userId, result.title, result.message);
    }
    return { status: result.status };
  }

  async history(userId: number, query: { page?: unknown; limit?: unknown; entryType?: string } = {}) {
    const { page, limit, skip } = normalizePage(query);
    const where: Prisma.VoucherLedgerWhereInput = {
      userId,
      ...(query.entryType && query.entryType !== 'all' ? { entryType: query.entryType } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.voucherLedger.count({ where }),
      this.prisma.voucherLedger.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: limit,
        include: {
          submission: { select: { id: true, status: true, handle: true, task: { select: { title: true, platform: true } } } },
          redemption: { select: { id: true, code: true, medicationName: true, status: true } },
        },
      }),
    ]);
    const items = rows.map((row) => ({
      id: row.id,
      entryType: row.entryType,
      status: row.status,
      amountKobo: row.amountKobo,
      note: row.note || null,
      createdAt: row.createdAt.toISOString(),
      submission: row.submission || null,
      redemption: row.redemption || null,
    }));
    return { items, pagination: buildPagination(total, page, limit) };
  }

  async adminLedger(query: { page?: unknown; limit?: unknown; entryType?: string; userId?: unknown; q?: string } = {}) {
    const { page, limit, skip } = normalizePage(query);
    const parsedUserId = query.userId ? Number.parseInt(String(query.userId), 10) : NaN;
    const search = query.q?.trim();
    const where: Prisma.VoucherLedgerWhereInput = {
      ...(Number.isInteger(parsedUserId) && parsedUserId > 0 ? { userId: parsedUserId } : {}),
      ...(query.entryType && query.entryType !== 'all' ? { entryType: query.entryType } : {}),
      ...(search
        ? {
            OR: [
              { note: { contains: search } },
              { eventKey: { contains: search } },
              { user: { firstName: { contains: search } } },
              { user: { lastName: { contains: search } } },
              { user: { email: { contains: search } } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.voucherLedger.count({ where }),
      this.prisma.voucherLedger.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: limit,
        include: {
          user: { select: { id: true, firstName: true, lastName: true, email: true } },
          submission: { select: { id: true, handle: true, task: { select: { title: true, platform: true } } } },
          redemption: { select: { id: true, code: true, medicationName: true, status: true } },
        },
      }),
    ]);
    const ids = rows.map((row) => row.id);
    const reversals = ids.length
      ? await this.prisma.voucherLedger.findMany({
          where: { relatedEntryId: { in: ids }, entryType: 'reversal' },
          select: { relatedEntryId: true },
        })
      : [];
    const reversedSet = new Set(reversals.map((row) => row.relatedEntryId));
    const reversibleTypes = new Set(['task_reward', 'registration_reward', 'manual_credit']);

    const items = rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      user: row.user,
      entryType: row.entryType,
      status: row.status,
      amountKobo: row.amountKobo,
      note: row.note || null,
      actorId: row.actorId,
      relatedEntryId: row.relatedEntryId,
      createdAt: row.createdAt.toISOString(),
      submission: row.submission || null,
      redemption: row.redemption || null,
      isReversed: reversedSet.has(row.id),
      canReverse: row.status === 'approved' && row.amountKobo > 0 && reversibleTypes.has(row.entryType) && !reversedSet.has(row.id),
    }));
    return { items, pagination: buildPagination(total, page, limit) };
  }

  async reverseLedgerEntry(adminId: number, entryId: number, reason: string, idempotencyKey: string) {
    const cleanReason = reason.trim();
    if (!cleanReason) throw new AppError('A reason is required to reverse a voucher credit.', 400, 'VALIDATION_ERROR');
    const eventKey = `reversal:${entryId}`;

    const result = await this.prisma.$transaction(async (tx) => {
      const target = await tx.voucherLedger.findUnique({ where: { id: entryId } });
      if (!target) throw new AppError('Ledger entry not found.', 404, 'NOT_FOUND');

      await tx.$queryRaw`SELECT id FROM User WHERE id = ${target.userId} FOR UPDATE`;

      const existingReversal = await tx.voucherLedger.findUnique({ where: { eventKey } });
      if (existingReversal) {
        if (existingReversal.note === `${cleanReason}` || idempotencyKey) {
          return { entry: existingReversal, userId: target.userId, isNew: false };
        }
        throw new AppError('This ledger entry has already been reversed.', 409, 'ALREADY_REVERSED');
      }

      if (target.status !== 'approved' || target.amountKobo <= 0) {
        throw new AppError('Only approved credit entries can be reversed.', 409, 'NOT_REVERSIBLE');
      }
      if (!['task_reward', 'registration_reward', 'manual_credit'].includes(target.entryType)) {
        throw new AppError('This ledger entry type cannot be reversed directly.', 409, 'NOT_REVERSIBLE');
      }

      const balance = await this.totals(target.userId, tx);
      if (balance.approvedKobo < target.amountKobo) {
        throw new AppError('Insufficient remaining voucher balance to reverse this credit.', 409, 'INSUFFICIENT_BALANCE');
      }

      const reversal = await tx.voucherLedger.create({
        data: {
          userId: target.userId,
          submissionId: target.submissionId,
          relatedEntryId: target.id,
          actorId: adminId,
          eventKey,
          entryType: 'reversal',
          status: 'approved',
          amountKobo: -target.amountKobo,
          note: cleanReason,
        },
      });

      const msg = `${formatNaira(target.amountKobo)} voucher credit was reversed: ${cleanReason}`;
      await this.notice(tx, target.userId, `voucher_reversal:${reversal.id}`, 'Voucher adjustment', msg);
      return { entry: reversal, userId: target.userId, isNew: true, message: msg };
    }, { timeout: 15000 });

    if (result.isNew && result.message) {
      this.dispatchPushAsync(result.userId, 'Voucher adjustment', result.message);
    }
    return result.entry;
  }

  async manualCredit(
    adminId: number,
    input: { userId?: number; email?: string; amountKobo: number; reason: string },
    idempotencyKey: string,
  ) {
    const settings = await this.getSettings();
    if (!settings.manualLoadingEnabled) {
      throw new AppError('Manual voucher loading is currently disabled in voucher settings.', 409, 'MANUAL_LOADING_DISABLED');
    }
    const cleanReason = input.reason.trim();
    const eventKey = `manual:${hash(`${adminId}:${idempotencyKey}`)}`;

    const result = await this.prisma.$transaction(async (tx) => {
      const replay = await tx.voucherLedger.findUnique({ where: { eventKey } });
      if (replay) return { entry: replay, userId: replay.userId, isNew: false };

      const user = input.userId
        ? await tx.user.findUnique({ where: { id: input.userId }, select: { id: true, role: true } })
        : input.email
          ? await tx.user.findUnique({ where: { email: input.email.trim().toLowerCase() }, select: { id: true, role: true } })
          : null;
      if (!user) throw new AppError('Benfek account not found.', 404, 'NOT_FOUND');
      if (user.role !== 'benfek') throw new AppError('Manual voucher credits can only be loaded onto Benfek accounts.', 400, 'INVALID_ROLE');

      const entry = await tx.voucherLedger.create({
        data: {
          userId: user.id,
          actorId: adminId,
          eventKey,
          entryType: 'manual_credit',
          status: 'approved',
          amountKobo: input.amountKobo,
          note: cleanReason,
        },
      });
      const msg = `${formatNaira(input.amountKobo)} has been added to your voucher (${cleanReason}).`;
      await this.notice(tx, user.id, `voucher_manual_credit:${entry.id}`, 'Voucher credited', msg);
      return { entry, userId: user.id, isNew: true, message: msg };
    }, { timeout: 15000 });

    if (result.isNew && result.message) {
      this.dispatchPushAsync(result.userId, 'Voucher credited', result.message);
    }
    return result.entry;
  }

  async getPushStatus(userId: number) {
    const config = this.externalNotifications.getPushConfig();
    const activeCount = await this.prisma.voucherPushSubscription.count({ where: { userId, enabled: true } });
    return { ...config, subscribed: activeCount > 0 };
  }

  async savePushSubscription(userId: number, data: { endpoint: string; p256dh?: string; auth?: string; channel?: string }) {
    const sub = await this.prisma.voucherPushSubscription.upsert({
      where: { endpoint: data.endpoint },
      create: {
        userId,
        endpoint: data.endpoint,
        p256dh: data.p256dh || null,
        auth: data.auth || null,
        channel: data.channel || 'web_push',
        enabled: true,
      },
      update: {
        userId,
        p256dh: data.p256dh || null,
        auth: data.auth || null,
        channel: data.channel || 'web_push',
        enabled: true,
      },
    });
    return { id: sub.id, enabled: sub.enabled, channel: sub.channel };
  }

  async removePushSubscription(userId: number, endpoint?: string) {
    if (endpoint) {
      await this.prisma.voucherPushSubscription.deleteMany({ where: { userId, endpoint } });
    } else {
      await this.prisma.voucherPushSubscription.deleteMany({ where: { userId } });
    }
    return { removed: true };
  }
}
