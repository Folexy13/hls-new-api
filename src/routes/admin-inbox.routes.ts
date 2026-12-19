import { Router, Request, Response, NextFunction } from 'express';
import { Container } from 'inversify';
import multer from 'multer';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { rm } from 'fs/promises';
import { z, ZodError } from 'zod';
import { AuthGuard } from '../middlewares/auth.guard';
import { AuthenticatedRequest } from '../types/auth.types';
import { ResponseUtil } from '../utilities/response.utility';
import { AppError } from '../utilities/errors';
import { AdminDiagnosticError, respondAdminDiagnostic } from '../utilities/admin-diagnostics.utility';
import { graphConfig, WHATSAPP_CONFIGURATION_ERRORS } from '../utilities/whatsapp-inbox.utility';
import { logError } from '../utilities/safe-logger.utility';
import { WhatsAppInboxService } from '../services/whatsapp-inbox.service';
import { config } from '../config/config';

export function createAdminInboxRoutes(container: Container) {
  const router = Router(), inbox = container.get(WhatsAppInboxService);
  const id = (value: unknown) => z.coerce.number().int().positive().parse(value);
  const actor = (req: Request) => (req as AuthenticatedRequest).user.id;
  const run = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer');
    try { await fn(req, res); } catch (error) {
      if (error instanceof ZodError) return ResponseUtil.error(res, 'Invalid inbox request', 400);
      if (error instanceof AdminDiagnosticError) return respondAdminDiagnostic(res, error, 'attachment_upload');
      if (error instanceof AppError && Object.prototype.hasOwnProperty.call(WHATSAPP_CONFIGURATION_ERRORS, error.code)) {
        logError('Admin inbox configuration invalid', error);
        return res.status(503).json({ success: false, message: WHATSAPP_CONFIGURATION_ERRORS[error.code], error: { code: error.code } });
      }
      next(error);
    }
  };
  router.use(container.get(AuthGuard).verify());
  router.use(async (req, _res, next) => { try { await inbox.authorize(actor(req)); next(); } catch (error) { next(error); } });
  router.get('/access', run(async (_req, res) => ResponseUtil.success(res, { allowed: true, storageConfigured: Boolean(config.whatsapp.mediaBucket) })));
  router.get('/admins', run(async (_req, res) => ResponseUtil.success(res, { items: await inbox.prisma.user.findMany({ where: { role: 'admin' },
    select: { id: true, firstName: true, lastName: true }, orderBy: { id: 'asc' }, take: 100 }) })));
  router.get('/templates', run(async (_req, res) => ResponseUtil.success(res, { items: await inbox.templates() })));
  router.get('/conversations', run(async (req, res) => {
    const query = z.object({ q: z.string().trim().max(191).default(''), status: z.enum(['open', 'resolved', 'all']).default('open'),
      assignedToId: z.union([z.literal('unassigned'), z.coerce.number().int().positive()]).optional(), page: z.coerce.number().int().min(1).max(10000).default(1) }).parse(req.query);
    return ResponseUtil.success(res, await inbox.list(query.q, query.status, query.assignedToId === 'unassigned' ? null : query.assignedToId, query.page));
  }));
  router.post('/conversations', run(async (req, res) => {
    const data = z.object({ phone: z.string().regex(/^\+?[1-9]\d{7,14}$/), customerName: z.string().trim().min(1).max(191).optional(), consentConfirmed: z.literal(true) }).strict().parse(req.body);
    const waId = data.phone.replace(/^\+/, ''), businessPhoneId = graphConfig().phoneId;
    const conversation = await inbox.prisma.whatsAppConversation.upsert({ where: { businessPhoneId_waId: { businessPhoneId, waId } }, update: {},
      create: { businessPhoneId, waId, customerName: data.customerName } });
    await inbox.audit(actor(req), 'outbound_contact_consent_confirmed', conversation.id);
    return ResponseUtil.success(res, { conversation }, 'Conversation opened', 201);
  }));
  router.get('/conversations/:id/messages', run(async (req, res) => {
    const query = z.object({ before: z.coerce.number().int().positive().optional(), after: z.coerce.number().int().positive().optional() }).parse(req.query);
    if (query.before && query.after) throw new AppError('Choose one pagination direction', 400);
    return ResponseUtil.success(res, await inbox.history(actor(req), id(req.params.id), query.before, query.after));
  }));
  router.post('/conversations/:id/read', run(async (req, res) => {
    const data = z.object({ upToId: z.number().int().positive() }).strict().parse(req.body);
    await inbox.markRead(actor(req), id(req.params.id), data.upToId); return ResponseUtil.success(res, {});
  }));
  router.patch('/conversations/:id', run(async (req, res) => {
    const data = z.object({ version: z.number().int().positive(), status: z.enum(['open', 'resolved']).optional(), assignedToId: z.number().int().positive().nullable().optional() }).strict()
      .refine(value => value.status !== undefined || value.assignedToId !== undefined).parse(req.body);
    await inbox.update(actor(req), id(req.params.id), data); return ResponseUtil.success(res, {}, 'Conversation updated');
  }));
  router.post('/conversations/:id/messages', run(async (req, res) => {
    const message = await inbox.enqueue(actor(req), id(req.params.id), req.body);
    return ResponseUtil.success(res, { message }, 'Message queued', 202);
  }));
  router.post('/messages/:id/retry', run(async (req, res) => {
    const { confirmDuplicateRisk } = z.object({ confirmDuplicateRisk: z.boolean().default(false) }).strict().parse(req.body);
    const message = await inbox.prisma.whatsAppMessage.findUnique({ where: { id: id(req.params.id) }, include: { attachments: true } });
    if (!message || message.source !== 'admin') throw new AppError('Message not found', 404);
    await inbox.conversation(message.conversationId);
    if (!['failed', 'uncertain'].includes(message.status) || message.providerMessageId) throw new AppError('This message cannot be retried', 409);
    if (message.status === 'uncertain' && !confirmDuplicateRisk) throw new AppError('Confirm the risk of sending a duplicate before retrying', 409);
    await inbox.payload({ ...message, senderId: actor(req) }, message.attachments[0]);
    await inbox.prisma.$transaction(async tx => {
      const changed = await tx.whatsAppMessage.updateMany({ where: { id: message.id, status: message.status, providerMessageId: null },
        data: { status: 'queued', attemptCount: 0, nextAttemptAt: new Date(), requestStartedAt: null, error: null, senderId: actor(req) } });
      if (!changed.count) throw new AppError('Message changed; refresh and retry', 409);
      await tx.whatsAppAudit.create({ data: { actorId: actor(req), conversationId: message.conversationId, action: 'manual_retry', entityId: String(message.id) } });
    });
    return ResponseUtil.success(res, {}, 'Message requeued', 202);
  }));
  const upload = multer({ storage: multer.diskStorage({ destination: tmpdir(), filename: (_req, _file, callback) => callback(null, `hls-wa-upload-${randomUUID()}`) }),
    limits: { fileSize: 100 * 1024 * 1024, files: 1, fields: 2, fieldSize: 100 } }).single('file');
  router.post('/conversations/:id/attachments', (req, res, next) => upload(req, res, error => next(error ? new AppError('Attachment upload rejected; maximum file size is 100MB', 413) : undefined)), run(async (req, res) => {
    if (!req.file) throw new AppError('Choose an attachment', 400);
    try { return ResponseUtil.success(res, { attachment: await inbox.upload(actor(req), id(req.params.id), req.file, req.body) }, 'Attachment queued for processing', 202); }
    finally { await rm(req.file.path, { force: true }); }
  }));
  router.get('/attachments/:id', run(async (req, res) => ResponseUtil.success(res, { attachment: await inbox.attachment(actor(req), z.string().uuid().parse(req.params.id)) })));
  router.get('/attachments/:id/access', run(async (req, res) => ResponseUtil.success(res, await inbox.attachment(actor(req), z.string().uuid().parse(req.params.id), true))));
  router.post('/attachments/:id/retry', run(async (req, res) => {
    const attachmentId = z.string().uuid().parse(req.params.id);
    await inbox.attachment(actor(req), attachmentId);
    const changed = await inbox.prisma.whatsAppAttachment.updateMany({ where: { id: attachmentId, status: 'failed' },
      data: { status: 'pending', nextAttemptAt: new Date(), attemptCount: 0, error: null } });
    if (!changed.count) throw new AppError('Only failed processing jobs can be retried', 409);
    await inbox.audit(actor(req), 'attachment_retry', undefined, attachmentId); return ResponseUtil.success(res, {}, 'Attachment processing requeued');
  }));
  return router;
}
