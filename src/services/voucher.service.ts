import { createHash } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { AppError } from '../utilities/errors';

type DB = Prisma.TransactionClient;
const transactionOptions = { maxWait: 20000, timeout: 20000 };
const conflict = (message: string) => new AppError(message, 409, 'VOUCHER_CONFLICT');
export const VOUCHER_SUBMITTED_MESSAGE = 'Your voucher update will be done as soon as we confirm.';

export class VoucherService {
  constructor(private readonly prisma: PrismaClient) {}

  async authorize(userId: number, role: 'benfek' | 'admin') {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (user?.role !== role) throw new AppError('You cannot access this voucher resource.', 403, 'FORBIDDEN');
  }

  private async totals(db: DB, userId: number) {
    const approved = await db.voucherLedger.aggregate({ where: { userId, status: 'approved' }, _sum: { amountKobo: true } });
    // Ledger rows are immutable. Pending events count only while their submission is in review.
    const pending = await db.voucherLedger.aggregate({ where: { userId, status: 'pending',
      submission: { status: 'pending_review' } }, _sum: { amountKobo: true } });
    return { approvedKobo: approved._sum.amountKobo || 0, pendingKobo: pending._sum.amountKobo || 0,
      spendingStatus: 'locked' as const };
  }

  async summary(userId: number) {
    return this.prisma.$transaction(tx => this.totals(tx, userId), { ...transactionOptions, isolationLevel: 'RepeatableRead' });
  }

  private taskView(task: Prisma.VoucherTaskGetPayload<object>, taken: number,
    submission?: { status: string; rejectReason: string | null; handle: string | null } | null) {
    const expired = task.endsAt.getTime() <= Date.now();
    return { id: task.id, platform: task.platform, title: task.title, rewardKobo: task.rewardKobo,
      endsAt: task.endsAt, placesLeft: Math.max(0, task.participantLimit - taken), isOpen: task.isOpen,
      status: submission && ['pending_review', 'approved'].includes(submission.status) ? submission.status
        : expired ? 'expired' : submission?.status || 'available',
      rejectReason: submission?.rejectReason || undefined, handle: submission?.handle || undefined };
  }

  async tasks(userId: number) {
    return this.prisma.$transaction(async tx => {
      const tasks = await tx.voucherTask.findMany({ orderBy: { id: 'desc' }, take: 200 });
      const ids = tasks.map(task => task.id);
      if (!ids.length) return { items: [] };
      const counts = await tx.voucherSubmission.groupBy({ by: ['taskId'],
        where: { taskId: { in: ids }, status: { in: ['approved', 'pending_review'] } }, _count: { _all: true } });
      const submissions = await tx.voucherSubmission.findMany({ where: { userId, taskId: { in: ids } },
        orderBy: { id: 'desc' }, distinct: ['taskId'], select: { taskId: true, status: true, rejectReason: true, handle: true } });
      return { items: tasks.map(task => this.taskView(task, counts.find(count => count.taskId === task.id)?._count._all || 0,
        submissions.find(submission => submission.taskId === task.id))) };
    }, { ...transactionOptions, isolationLevel: 'RepeatableRead' });
  }

  async task(userId: number, id: number) {
    return this.prisma.$transaction(async tx => {
      const task = await tx.voucherTask.findUnique({ where: { id } });
      if (!task) throw new AppError('Voucher task not found.', 404, 'NOT_FOUND');
      const taken = await tx.voucherSubmission.count({ where: { taskId: id, status: { in: ['pending_review', 'approved'] } } });
      const submission = await tx.voucherSubmission.findFirst({ where: { taskId: id, userId }, orderBy: { id: 'desc' } });
      return this.taskView(task, taken, submission);
    }, { ...transactionOptions, isolationLevel: 'RepeatableRead' });
  }

  private async lockTask(tx: DB, id: number) {
    await tx.$queryRaw`SELECT id FROM VoucherTask WHERE id = ${id} FOR UPDATE`;
    const task = await tx.voucherTask.findUnique({ where: { id } });
    if (!task) throw new AppError('Voucher task not found.', 404, 'NOT_FOUND');
    return task;
  }

  private assertOpen(task: { isOpen: boolean; endsAt: Date }) {
    if (!task.isOpen || task.endsAt.getTime() <= Date.now()) throw conflict('This voucher task has ended.');
  }

  private async assertCapacity(tx: DB, task: { id: number; participantLimit: number }) {
    const taken = await tx.voucherSubmission.count({ where: { taskId: task.id, status: { in: ['pending_review', 'approved'] } } });
    if (taken >= task.participantLimit) throw conflict('This voucher task is fully claimed.');
  }

  async open(userId: number, id: number) {
    return this.prisma.$transaction(async tx => {
      const task = await this.lockTask(tx, id);
      this.assertOpen(task);
      const previous = await tx.voucherSubmission.findFirst({ where: { taskId: id, userId, activeSlot: 1 } });
      if (previous && previous.status !== 'opened') throw conflict('This task has already been submitted.');
      await this.assertCapacity(tx, task);
      if (!previous) await tx.voucherSubmission.create({ data: { taskId: id, userId, rewardKobo: task.rewardKobo } });
      return { destinationUrl: task.destinationUrl };
    }, transactionOptions);
  }

  private async notice(tx: DB, userId: number, sourceKey: string, title: string, message: string) {
    await tx.principalNotification.upsert({ where: { userId_sourceKey: { userId, sourceKey } }, update: {}, create: {
      userId, sourceKey, type: 'voucher', title, message, href: '/benfek/voucher', fingerprint: sourceKey,
    } });
  }

  async submit(userId: number, id: number, handle: string, key: string) {
    const submitKey = createHash('sha256').update(`${userId}:${key}`).digest('hex');
    return this.prisma.$transaction(async tx => {
      const task = await this.lockTask(tx, id);
      const prior = await tx.voucherSubmission.findUnique({ where: { submitKey } });
      if (prior) {
        if (prior.userId !== userId || prior.taskId !== id || prior.handle !== handle) throw conflict('This request key was already used for a different submission.');
        return { id: prior.id, status: prior.status };
      }
      this.assertOpen(task);
      const submission = await tx.voucherSubmission.findFirst({ where: { taskId: id, userId, activeSlot: 1 } });
      if (!submission || submission.status !== 'opened') throw conflict('Open the task before submitting, or check whether you already submitted it.');
      await this.assertCapacity(tx, task);
      const saved = await tx.voucherSubmission.update({ where: { id: submission.id }, data: {
        handle, submitKey, status: 'pending_review', confirmedAt: new Date(),
      } });
      await tx.voucherLedger.create({ data: { userId, submissionId: saved.id, entryType: 'task_submitted',
        eventKey: `submission:${saved.id}:pending`, status: 'pending', amountKobo: saved.rewardKobo } });
      await this.notice(tx, userId, `voucher_submitted:${saved.id}`, `${task.platform} task submitted`, VOUCHER_SUBMITTED_MESSAGE);
      return { id: saved.id, status: saved.status };
    }, transactionOptions);
  }

  async adminTasks() {
    const items = await this.prisma.voucherTask.findMany({
      orderBy: { id: 'desc' }, take: 200,
      include: { _count: { select: {
        submissions: { where: { status: { in: ['approved', 'pending_review'] } } },
      } } },
    });
    return { items };
  }

  async saveTask(adminId: number, data: { platform: string; title: string; destinationUrl: string;
    endsAt: Date; participantLimit: number; isOpen: boolean }, id?: number) {
    if (!id) return this.prisma.voucherTask.create({ data: { ...data, createdBy: adminId } });
    return this.prisma.$transaction(async tx => {
      await this.lockTask(tx, id);
      const taken = await tx.voucherSubmission.count({ where: { taskId: id, status: { in: ['approved', 'pending_review'] } } });
      if (data.participantLimit < taken) throw conflict('The participant limit cannot be lower than places already taken.');
      const existing = await tx.voucherSubmission.count({ where: { taskId: id } });
      const current = await tx.voucherTask.findUniqueOrThrow({ where: { id } });
      if (existing && (current.platform !== data.platform || current.destinationUrl !== data.destinationUrl))
        throw conflict('Create a new task to change the platform or destination after participation has started.');
      return tx.voucherTask.update({ where: { id }, data });
    }, transactionOptions);
  }

  async submissions() {
    return { items: await this.prisma.voucherSubmission.findMany({ where: { status: 'pending_review' },
      orderBy: { confirmedAt: 'asc' }, take: 200, include: { task: true,
        user: { select: { id: true, firstName: true, lastName: true, phone: true } } } }) };
  }

  async review(adminId: number, id: number, approved: boolean, reason?: string) {
    const existing = await this.prisma.voucherSubmission.findUnique({ where: { id } });
    if (!existing) throw new AppError('Submission not found.', 404, 'NOT_FOUND');
    return this.prisma.$transaction(async tx => {
      const task = await this.lockTask(tx, existing.taskId);
      const submission = await tx.voucherSubmission.findUniqueOrThrow({ where: { id } });
      const status = approved ? 'approved' : 'rejected';
      if (submission.status === status) return { id, status };
      if (submission.status !== 'pending_review') throw conflict('This submission is not awaiting review.');
      if (approved) {
        // The pending submission already holds its place. Only approved seats count here.
        const count = await tx.voucherSubmission.count({ where: { taskId: task.id, status: 'approved' } });
        if (count >= task.participantLimit) throw conflict('This voucher task is fully claimed.');
        await tx.voucherLedger.create({ data: { userId: submission.userId, submissionId: id,
          eventKey: `submission:${id}:approved`, entryType: 'task_reward', status: 'approved', amountKobo: submission.rewardKobo } });
      }
      await tx.voucherSubmission.update({ where: { id }, data: { status, activeSlot: approved ? 1 : null,
        reviewedBy: adminId, reviewedAt: new Date(), rejectReason: approved ? null : reason } });
      const balance = await this.totals(tx, submission.userId);
      await this.notice(tx, submission.userId, `voucher_${status}:${id}`,
        approved ? 'NGN 1,000 added to your voucher' : `${task.platform} task not approved`,
        approved ? `Your ${task.platform} task was approved. Balance: NGN ${(balance.approvedKobo / 100).toLocaleString('en-NG')}.` : reason!);
      return { id, status };
    }, transactionOptions);
  }
}
