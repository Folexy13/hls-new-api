import { inject, injectable } from 'inversify';
import { randomUUID } from 'crypto';
import { config } from '../config/config';
import { AppError } from '../utilities/errors';
import { RejectedMedia } from './whatsapp-media.service';
import { WhatsAppInboxService } from './whatsapp-inbox.service';
import { adminDiagnostic } from '../utilities/admin-diagnostics.utility';

@injectable()
export class WhatsAppInboxWorker {
  private runningMedia = false;
  private runningMessages = false;
  constructor(@inject(WhatsAppInboxService) private inbox: WhatsAppInboxService) {}

  async processAttachments(limit = 5) {
    if (this.runningMedia) return;
    this.runningMedia = true;
    try { await this.attachmentBatch(limit); } finally { this.runningMedia = false; }
  }

  private async attachmentBatch(limit: number) {
    const { prisma, media, cloud } = this.inbox;
    const now = new Date(), stale = new Date(Date.now() - 10 * 60000);
    // Recover only antivirus-blocked files. Format/integrity rejections stay rejected.
    await prisma.whatsAppAttachment.updateMany({ where: {
      status: { in: ['failed', 'rejected'] },
      error: { in: ['Attachment failed the malware scan', 'Malware scanner unavailable; attachment remains quarantined'] },
      OR: [{ storageKey: { not: null } }, { mediaId: { not: null } }],
    }, data: { status: 'pending', attemptCount: 0, nextAttemptAt: now, error: null, lockedAt: null, claimToken: null } });
    // Continue accepting the legacy status so already uploaded files are not stranded.
    const eligible = { OR: [{ status: { in: ['pending', 'quarantined'] }, nextAttemptAt: { lte: now } }, { status: 'processing', lockedAt: { lt: stale } }] };
    const rows = await prisma.whatsAppAttachment.findMany({ where: { ...eligible, attemptCount: { lt: 3 } }, orderBy: { createdAt: 'asc' }, take: limit });
    for (const row of rows) {
      const claimToken = randomUUID();
      const claim = await prisma.whatsAppAttachment.updateMany({ where: { id: row.id, ...eligible, attemptCount: { lt: 3 } },
        data: { status: 'processing', lockedAt: now, claimToken, attemptCount: { increment: 1 } } });
      if (!claim.count) continue;
      const owned = { id: row.id, claimToken, status: 'processing' };
      let stage = 'temporary_storage';
      let temp: Awaited<ReturnType<typeof media.temp>> | undefined;
      try {
        temp = await media.temp();
        if (row.storageKey) { stage = 'storage_download'; await media.fetch(row.storageKey, temp.path); }
        else if (row.mediaId) {
          stage = 'meta_download';
          const response = await cloud.download(row.mediaId);
          stage = 'temporary_write';
          await media.toFile(response.data, temp.path);
        } else throw new RejectedMedia('No attachment source available');
        stage = 'media_validation';
        const validated = await media.validate(temp.path, row.kind, row.mimeType, row.filename, row.recording);
        if (row.sha256 && !row.recording && row.sha256 !== validated.sha256) throw new RejectedMedia('Attachment integrity verification failed');
        const key = `whatsapp/validated/${row.id}`;
        stage = 'storage_upload';
        const storageKey = await media.put(key, validated.path, validated.mimeType);
        stage = 'attachment_record';
        const saved = await prisma.whatsAppAttachment.updateMany({ where: owned, data: {
          status: 'ready', storageKey, filename: validated.filename, mimeType: validated.mimeType,
          byteSize: validated.byteSize, sha256: validated.sha256, error: null, claimToken: null, lockedAt: null,
        } });
        if (saved.count && row.storageKey && row.storageKey !== storageKey) await media.remove(row.storageKey);
      } catch (error) {
        await prisma.whatsAppAttachment.updateMany({ where: owned, data: { status: error instanceof RejectedMedia ? 'rejected' : row.attemptCount + 1 >= 3 ? 'failed' : 'pending',
          error: `${error instanceof AppError ? error.message : 'Attachment processing failed.'} Diagnostic: ${JSON.stringify(adminDiagnostic(error, stage))}`,
          nextAttemptAt: new Date(Date.now() + 60000 * 2 ** row.attemptCount), lockedAt: null, claimToken: null,
        } });
      } finally { await temp?.cleanup(); }
    }
    await prisma.whatsAppAttachment.updateMany({ where: { status: 'processing', attemptCount: { gte: 3 }, lockedAt: { lt: stale } },
      data: { status: 'failed', error: 'Attachment processing lease expired', lockedAt: null, claimToken: null } });
  }

  async processMessages(limit = 20) {
    if (this.runningMessages) return;
    this.runningMessages = true;
    try { await this.messageBatch(limit); } finally { this.runningMessages = false; }
  }

  private async messageBatch(limit: number) {
    const { prisma, cloud, media } = this.inbox;
    const now = new Date(), stale = new Date(Date.now() - 10 * 60000);
    // Once a send may have started, a crashed worker must not automatically repeat it.
    await prisma.whatsAppMessage.updateMany({ where: { status: 'processing', lockedAt: { lt: stale }, requestStartedAt: { not: null } },
      data: { status: 'uncertain', error: 'Worker stopped after sending may have started. Confirm in WhatsApp before retrying.', lockedAt: null, claimToken: null } });
    await prisma.whatsAppMessage.updateMany({ where: { status: 'processing', lockedAt: { lt: stale }, requestStartedAt: null },
      data: { status: 'queued', lockedAt: null, claimToken: null } });
    const rows = await prisma.whatsAppMessage.findMany({ where: { status: 'queued', nextAttemptAt: { lte: now }, attemptCount: { lt: 3 } },
      orderBy: { id: 'asc' }, take: limit, include: { attachments: true } });
    for (const row of rows) {
      const claimToken = randomUUID();
      const claim = await prisma.whatsAppMessage.updateMany({ where: { id: row.id, status: 'queued', attemptCount: { lt: 3 } },
        data: { status: 'processing', lockedAt: now, claimToken, attemptCount: { increment: 1 } } });
      if (!claim.count) continue;
      const owned = { id: row.id, status: 'processing', claimToken };
      let sending = false;
      let confirmedProviderId: string | undefined;
      try {
        const earlier = await prisma.whatsAppMessage.findFirst({ where: { conversationId: row.conversationId,
          direction: 'outbound', id: { lt: row.id }, status: { in: ['queued', 'processing'] } }, select: { id: true } });
        if (earlier) {
          await prisma.whatsAppMessage.updateMany({ where: owned, data: { status: 'queued', attemptCount: row.attemptCount,
            nextAttemptAt: new Date(Date.now() + 15000), lockedAt: null, claimToken: null } });
          continue;
        }
        let attachment = row.attachments[0];
        if (attachment) {
          if (attachment.status !== 'ready' || !attachment.storageKey) throw new AppError('Attachment is no longer available', 409);
          if (!attachment.mediaId) {
            const temp = await media.temp();
            try {
              await media.fetch(attachment.storageKey, temp.path);
              const mediaId = await cloud.upload(temp.path, attachment.filename, attachment.mimeType);
              attachment = await prisma.whatsAppAttachment.update({ where: { id: attachment.id }, data: { mediaId } });
            } finally { await temp.cleanup(); }
          }
        }
        const payload = await this.inbox.payload(row, attachment);
        const started = await prisma.whatsAppMessage.updateMany({ where: owned, data: { requestStartedAt: new Date() } });
        if (!started.count) continue;
        sending = true;
        const providerMessageId = await cloud.send(payload);
        confirmedProviderId = providerMessageId;
        await prisma.whatsAppMessage.updateMany({ where: owned, data: { status: 'accepted', providerMessageId, error: null, claimToken: null, lockedAt: null } });
        await prisma.whatsAppDelivery.upsert({ where: { providerMessageId }, update: {},
          create: { providerMessageId, recipient: payload.to || payload.recipient, status: 'accepted' } });
      } catch (error: any) {
        if (confirmedProviderId) {
          await prisma.whatsAppMessage.updateMany({ where: owned, data: { status: 'accepted', providerMessageId: confirmedProviderId,
            error: null, lockedAt: null, claimToken: null } });
          continue;
        }
        const httpStatus = error?.response?.status;
        const ambiguous = sending && (!httpStatus || httpStatus >= 500);
        const retryable = !ambiguous && (!(error instanceof AppError) || error.statusCode >= 500) && (!httpStatus || httpStatus === 429 || httpStatus >= 500);
        const providerError = error?.response?.data?.error;
        const description = ambiguous ? 'Provider acceptance is uncertain. Check delivery before manually retrying.'
          : error instanceof AppError ? error.message : providerError?.code ? `Meta error ${providerError.code}: ${String(providerError.error_data?.details || providerError.message || 'Message rejected').slice(0, 600)}`
          : 'Message submission failed; check provider and media configuration';
        await prisma.whatsAppMessage.updateMany({ where: owned, data: {
          status: ambiguous ? 'uncertain' : retryable && row.attemptCount + 1 < 3 ? 'queued' : 'failed', error: description,
          nextAttemptAt: new Date(Date.now() + 60000 * 2 ** row.attemptCount),
          requestStartedAt: ambiguous ? undefined : null, lockedAt: null, claimToken: null,
        } });
      }
    }
    await prisma.whatsAppMessage.updateMany({ where: { status: 'queued', attemptCount: { gte: 3 } }, data: { status: 'failed', error: 'Maximum submission attempts reached' } });
  }

  async retention() {
    const { prisma, media } = this.inbox;
    const cutoff = new Date(Date.now() - config.whatsapp.retentionDays * 86400000);
    const files = await prisma.whatsAppAttachment.findMany({ where: { status: { not: 'expired' }, OR: [
      { createdAt: { lt: cutoff } }, { messageId: null, createdAt: { lt: new Date(Date.now() - 86400000) } },
    ] }, take: 50 });
    for (const file of files) {
      if (file.storageKey) await media.remove(file.storageKey);
      await prisma.whatsAppAttachment.update({ where: { id: file.id }, data: { status: 'expired', storageKey: null, mediaId: null, filename: 'Expired attachment', sha256: null, error: null } });
    }
    const messages = await prisma.whatsAppMessage.findMany({ where: { createdAt: { lt: cutoff }, status: { not: 'expired' } }, take: 100, select: { id: true } });
    if (messages.length) await prisma.whatsAppMessage.updateMany({ where: { id: { in: messages.map(message => message.id) } },
      data: { text: null, payload: {}, status: 'expired', error: null, requestHash: null } });
    await prisma.whatsAppConversation.deleteMany({ where: { lastMessageAt: { lt: cutoff }, attachments: { none: { storageKey: { not: null } } }, messages: { none: { createdAt: { gte: cutoff } } } } });
    await prisma.whatsAppAudit.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 180 * 86400000) } } });
  }
}
