import { inject, injectable } from 'inversify';
import { Prisma, PrismaClient, WhatsAppAttachment } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { stat } from 'fs/promises';
import { ReplySchema, InboxReply, UploadSchema } from '../DTOs/whatsapp-inbox.dto';
import { AppError } from '../utilities/errors';
import { AdminDiagnosticError } from '../utilities/admin-diagnostics.utility';
import { graphConfig, MEDIA_KINDS, providerSha256, safeFilename, withinWindow } from '../utilities/whatsapp-inbox.utility';
import { getPhoneSearchVariants } from '../utilities/contact-normalizer.utility';
import { WhatsAppCloudService } from './whatsapp-cloud.service';
import { WhatsAppMediaService } from './whatsapp-media.service';

const attachmentSelect = { id: true, kind: true, filename: true, mimeType: true, byteSize: true, status: true, error: true, voice: true };
const variables = (text = '') => [...new Set(Array.from(text.matchAll(/\{\{([a-zA-Z0-9_]+)\}\}/g), match => match[1]))];

@injectable()
export class WhatsAppInboxService {
  constructor(@inject('PrismaClient') public prisma: PrismaClient,
    @inject(WhatsAppCloudService) public cloud: WhatsAppCloudService,
    @inject(WhatsAppMediaService) public media: WhatsAppMediaService) {}

  async authorize(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true } });
    if (user?.role !== 'admin') throw new AppError('Admin access required', 403);
  }

  async audit(actorId: number, action: string, conversationId?: number, entityId?: string) {
    if (action === 'history_read' && await this.prisma.whatsAppAudit.findFirst({ where: {
      actorId, action, conversationId, createdAt: { gte: new Date(Date.now() - 5 * 60000) },
    }, select: { id: true } })) return;
    await this.prisma.whatsAppAudit.create({ data: { actorId, action, conversationId, entityId } });
  }

  async conversation(id: number) {
    const conversation = await this.prisma.whatsAppConversation.findUnique({ where: { id } });
    if (!conversation || conversation.businessPhoneId !== graphConfig().phoneId) throw new AppError('Conversation not found', 404);
    return conversation;
  }

  async list(search: string, status: string, assignedToId: number | null | undefined, page: number) {
    const where: Prisma.WhatsAppConversationWhereInput = { businessPhoneId: graphConfig().phoneId,
      ...(status !== 'all' ? { status } : {}), ...(assignedToId !== undefined ? { assignedToId } : {}),
      ...(search ? { OR: [{ customerName: { contains: search } }, { waId: { contains: search } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.whatsAppConversation.findMany({ where, skip: (page - 1) * 30, take: 30,
        orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }], include: {
          assignedTo: { select: { id: true, firstName: true, lastName: true } },
          user: { select: { id: true, firstName: true, lastName: true, role: true } },
          messages: { orderBy: { id: 'desc' }, take: 1, select: { kind: true, text: true, direction: true, source: true } },
        } }),
      this.prisma.whatsAppConversation.count({ where }),
    ]);
    return { items: await Promise.all(items.map(async item => ({ ...item, windowOpen: withinWindow(item.lastInboundAt),
      unreadCount: await this.prisma.whatsAppMessage.count({ where: { conversationId: item.id, direction: 'inbound', id: { gt: item.lastReadMessageId } } }),
    }))), total, page, hasMore: page * 30 < total };
  }

  async history(actorId: number, id: number, before?: number, after?: number) {
    const conversation = await this.conversation(id);
    const rows = await this.prisma.whatsAppMessage.findMany({ where: { conversationId: id,
      ...(before ? { id: { lt: before } } : after ? { id: { gt: after } } : {}),
    }, orderBy: { id: after ? 'asc' : 'desc' }, take: 50,
    include: { attachments: { select: attachmentSelect }, sender: { select: { firstName: true, lastName: true } } } });
    const deliveries = await this.prisma.whatsAppDelivery.findMany({ where: { providerMessageId: { in: rows.flatMap(row => row.providerMessageId ? [row.providerMessageId] : []) } },
      select: { providerMessageId: true, status: true, errorCode: true, errorMessage: true, sentAt: true, deliveredAt: true, readAt: true, playedAt: true } });
    const byId = new Map(deliveries.map(item => [item.providerMessageId, item]));
    await this.audit(actorId, 'history_read', id);
    const messages = rows.map(({ requestHash, claimToken, ...row }) => ({ ...row, delivery: row.providerMessageId ? byId.get(row.providerMessageId) || null : null }));
    return { conversation: { ...conversation, windowOpen: withinWindow(conversation.lastInboundAt) },
      items: after ? messages : messages.reverse(), hasMore: rows.length === 50 };
  }

  async markRead(actorId: number, id: number, upToId: number) {
    await this.conversation(id);
    const target = await this.prisma.whatsAppMessage.findFirst({ where: { id: upToId, conversationId: id }, select: { id: true } });
    if (!target) throw new AppError('Message not found', 404);
    await this.prisma.whatsAppConversation.updateMany({ where: { id, lastReadMessageId: { lt: upToId } }, data: { lastReadMessageId: upToId } });
  }

  async update(actorId: number, id: number, input: { version: number; status?: string; assignedToId?: number | null }) {
    await this.conversation(id);
    if (input.assignedToId) await this.authorize(input.assignedToId);
    return this.prisma.$transaction(async tx => {
      const { version, ...data } = input;
      const changed = await tx.whatsAppConversation.updateMany({ where: { id, version }, data: { ...data, version: { increment: 1 } } });
      if (!changed.count) throw new AppError('Conversation changed; refresh and retry', 409);
      await tx.whatsAppAudit.create({ data: { actorId, action: data.status ? `conversation_${data.status}` : 'assignment_changed', conversationId: id,
        entityId: data.assignedToId?.toString() } });
    });
  }

  async templates() {
    const templates = await this.cloud.templates();
    return templates.map(template => {
      const header = template.components?.find((part: any) => part.type === 'HEADER');
      const body = template.components?.find((part: any) => part.type === 'BODY');
      const buttons = template.components?.find((part: any) => part.type === 'BUTTONS')?.buttons || [];
      const supported = (!header || ['TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT'].includes(header.format))
        && buttons.every((button: any) => ['URL', 'PHONE_NUMBER', 'QUICK_REPLY'].includes(button.type));
      return { name: template.name, language: template.language, category: template.category, parameterFormat: template.parameter_format,
        body: body?.text || '', bodyVariables: variables(body?.text), headerVariables: header?.format === 'TEXT' ? variables(header.text) : [],
        headerFormat: header?.format, headerText: header?.text || '',
        buttons: buttons.flatMap((button: any, index: number) => button.type === 'URL' && variables(button.url).length ? [{ index, text: button.text, url: button.url }] : []),
        supported };
    });
  }

  async templatePayload(data: NonNullable<InboxReply['template']>, attachment?: any) {
    const available = await this.templates();
    const template = available.find(item => item.name === data.name && item.language === data.language && item.supported);
    if (!template) throw new AppError('This template is not currently approved or supported', 400);
    if (data.bodyValues.length !== template.bodyVariables.length || data.headerValues.length !== template.headerVariables.length)
      throw new AppError('Template variable count does not match the approved template', 400);
    const components: any[] = [];
    const params = (names: string[], values: string[]) => names.map((name, index) => ({ type: 'text', text: values[index],
      ...(template.parameterFormat === 'NAMED' ? { parameter_name: name } : {}) }));
    if (template.bodyVariables.length) components.push({ type: 'body', parameters: params(template.bodyVariables, data.bodyValues) });
    if (template.headerVariables.length) components.push({ type: 'header', parameters: params(template.headerVariables, data.headerValues) });
    const mediaKind = template.headerFormat?.toLowerCase();
    if (mediaKind && MEDIA_KINDS.includes(mediaKind)) {
      if (!attachment || attachment.kind !== mediaKind) throw new AppError(`This template requires a ${mediaKind} attachment`, 400);
      components.push({ type: 'header', parameters: [{ type: mediaKind, [mediaKind]: { id: attachment.mediaId || 'pending',
        ...(mediaKind === 'document' ? { filename: attachment.filename } : {}) } }] });
    } else if (attachment) throw new AppError('This template does not accept an attachment', 400);
    if (Object.keys(data.buttonValues).length !== template.buttons.length) throw new AppError('Provide the approved template button values', 400);
    for (const button of template.buttons) {
      const value = data.buttonValues[String(button.index)];
      if (!value?.trim()) throw new AppError('Template button value is required', 400);
      components.push({ type: 'button', sub_type: 'url', index: String(button.index), parameters: [{ type: 'text', text: value }] });
    }
    return { name: data.name, language: { code: data.language }, components };
  }

  async enqueue(actorId: number, id: number, input: unknown) {
    const data = ReplySchema.parse(input);
    const hash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
    const existing = await this.prisma.whatsAppMessage.findUnique({ where: { requestId: data.requestId } });
    if (existing) {
      if (existing.senderId !== actorId || existing.conversationId !== id || existing.requestHash !== hash) throw new AppError('Request identifier already used', 409);
      return existing;
    }
    const conversation = await this.conversation(id);
    if (conversation.status === 'resolved') throw new AppError('Reopen this conversation before replying', 409);
    if (data.kind !== 'template' && !withinWindow(conversation.lastInboundAt)) throw new AppError('The 24-hour reply window has closed. Choose an approved template.', 409);
    let attachment: WhatsAppAttachment | null | undefined;
    if (data.attachmentId) {
      attachment = await this.prisma.whatsAppAttachment.findUnique({ where: { id: data.attachmentId } });
      if (!attachment || attachment.conversationId !== id || attachment.uploadedById !== actorId || attachment.status !== 'ready' || attachment.messageId)
        throw new AppError('Attachment is not ready or does not belong to this draft', 400);
      if (data.kind !== 'template' && attachment.kind !== data.kind) throw new AppError('Attachment type mismatch', 400);
    }
    if (data.template) await this.templatePayload(data.template, attachment);
    let replyToProviderId: string | undefined;
    if (data.replyToId) {
      const reply = await this.prisma.whatsAppMessage.findFirst({ where: { id: data.replyToId, conversationId: id } });
      if (!reply?.providerMessageId) throw new AppError('Reply target is unavailable', 400);
      replyToProviderId = reply.providerMessageId;
    }
    return this.prisma.$transaction(async tx => {
      const message = await tx.whatsAppMessage.create({ data: { conversationId: id, requestId: data.requestId, requestHash: hash,
        direction: 'outbound', kind: data.kind, text: data.text, senderId: actorId, payload: data as Prisma.InputJsonValue, replyToProviderId } });
      if (attachment) {
        const linked = await tx.whatsAppAttachment.updateMany({ where: { id: attachment.id, messageId: null, status: 'ready', uploadedById: actorId }, data: { messageId: message.id } });
        if (!linked.count) throw new AppError('Attachment is already in use', 409);
      }
      await tx.whatsAppConversation.update({ where: { id }, data: { lastMessageAt: new Date() } });
      await tx.whatsAppAudit.create({ data: { actorId, action: 'reply_queued', conversationId: id, entityId: String(message.id) } });
      return message;
    });
  }

  async upload(actorId: number, id: number, file: Express.Multer.File, fields: unknown) {
    await this.conversation(id);
    const input = UploadSchema.parse(fields);
    if (input.recording === 'true' && input.kind !== 'audio') throw new AppError('Recording must be audio', 400);
    const count = await this.prisma.whatsAppAttachment.count({ where: { uploadedById: actorId,
      status: { in: ['quarantined', 'processing', 'pending'] }, createdAt: { gte: new Date(Date.now() - 3600000) } } });
    if (count >= 20) throw new AppError('Too many pending uploads; wait for processing', 429);
    const attachmentId = randomUUID(), key = `whatsapp/pending/${attachmentId}`;
    let storageKey: string;
    try { storageKey = await this.media.put(key, file.path, file.mimetype, file.originalname); }
    catch (error) { throw new AdminDiagnosticError(error, 'storage_upload'); }
    try {
      return await this.prisma.$transaction(async tx => {
      const result = await tx.whatsAppAttachment.create({ data: {
        id: attachmentId, conversationId: id, uploadedById: actorId, kind: input.kind,
        filename: safeFilename(file.originalname), mimeType: file.mimetype, byteSize: (await stat(file.path)).size,
        voice: input.recording === 'true', recording: input.recording === 'true', storageKey, status: 'pending',
      }, select: attachmentSelect });
      await tx.whatsAppAudit.create({ data: { actorId, action: 'attachment_uploaded', conversationId: id, entityId: attachmentId } });
      return result;
      });
    } catch (error) {
      await this.media.remove(storageKey).catch(() => undefined);
      throw new AdminDiagnosticError(error, 'attachment_record');
    }
  }

  async attachment(actorId: number, id: string, access = false) {
    const item = await this.prisma.whatsAppAttachment.findUnique({ where: { id }, include: { message: { select: { direction: true } } } });
    if (!item) throw new AppError('Attachment not found', 404);
    await this.conversation(item.conversationId);
    if (!item.messageId && item.uploadedById !== actorId) throw new AppError('Attachment not found', 404);
    if (!access) return Object.fromEntries(Object.keys(attachmentSelect).map(key => [key, (item as any)[key]]));
    if (item.status !== 'ready' || !item.storageKey) throw new AppError('Attachment is not available for download', 409);
    await this.audit(actorId, 'attachment_access', item.conversationId, id);
    return { url: await this.media.access(item.storageKey, item.filename, item.mimeType, item.kind !== 'document'), expiresIn: 60 };
  }

  async ingest(value: any) {
    const phoneId = String(value?.metadata?.phone_number_id || '');
    if (phoneId !== graphConfig().phoneId) return 0;
    let count = 0;
    for (const incoming of value.messages || []) {
      const sender = incoming?.from || incoming?.user_id;
      if (!incoming?.id || !sender || typeof incoming.type !== 'string') continue;
      const waId = String(sender).replace(/^\+/, '');
      if (waId.length > 191) continue;
      const contact = (value.contacts || []).find((item: any) => item.wa_id === sender || item.user_id === sender);
      const occurredAt = new Date(Math.min(Date.now(), Number(incoming.timestamp) * 1000 || Date.now()));
      const users = /^\d+$/.test(waId) ? await this.prisma.user.findMany({ where: { OR: [
        { phone: { in: getPhoneSearchVariants(waId) } }, { whatsappNumber: { in: getPhoneSearchVariants(waId) } },
      ] }, select: { id: true }, take: 2 }) : [];
      await this.prisma.$transaction(async tx => {
        const conversation = await tx.whatsAppConversation.upsert({ where: { businessPhoneId_waId: { businessPhoneId: phoneId, waId } }, update: {},
          create: { businessPhoneId: phoneId, waId, customerName: String(contact?.profile?.name || waId).slice(0, 191), userId: users.length === 1 ? users[0].id : null } });
        const existing = await tx.whatsAppMessage.findUnique({ where: { providerMessageId: String(incoming.id) } });
        if (existing) return;
        const kind = incoming.type;
        const media = MEDIA_KINDS.includes(kind) ? incoming[kind] : null;
        const text = incoming.text?.body || media?.caption || incoming.button?.text
          || incoming.interactive?.button_reply?.title || incoming.interactive?.list_reply?.title
          || incoming.reaction?.emoji || (['location', 'contacts'].includes(kind) ? null : `Received ${kind} message`);
        const message = await tx.whatsAppMessage.create({ data: { conversationId: conversation.id,
          providerMessageId: String(incoming.id), direction: 'inbound', kind, text: text ? String(text).slice(0, 12000) : null,
          payload: incoming as Prisma.InputJsonValue, replyToProviderId: incoming.context?.id || incoming.reaction?.message_id || null,
          status: 'received', source: 'customer', occurredAt } });
        if (media?.id) await tx.whatsAppAttachment.create({ data: {
          id: randomUUID(), conversationId: conversation.id, messageId: message.id, kind, mediaId: String(media.id),
          filename: safeFilename(media.filename || `${kind}-attachment`), mimeType: String(media.mime_type || 'application/octet-stream').slice(0, 191),
          voice: Boolean(media.voice), sha256: providerSha256(media.sha256),
        } });
        if (['text', ...MEDIA_KINDS, 'contacts', 'location', 'button', 'interactive', 'order'].includes(kind))
          await tx.whatsAppConversation.updateMany({ where: { id: conversation.id, OR: [{ lastInboundAt: null }, { lastInboundAt: { lte: occurredAt } }] },
            data: { lastInboundAt: occurredAt, status: 'open', version: { increment: 1 }, ...(users.length === 1 ? { userId: users[0].id } : {}) } });
        if ((users.length === 1 && conversation.userId !== users[0].id) || contact?.profile?.name)
          await tx.whatsAppConversation.update({ where: { id: conversation.id }, data: {
            ...(users.length === 1 ? { userId: users[0].id } : {}),
            ...(contact?.profile?.name ? { customerName: String(contact.profile.name).slice(0, 191) } : {}),
          } });
        await tx.whatsAppConversation.updateMany({ where: { id: conversation.id, lastMessageAt: { lt: occurredAt } }, data: { lastMessageAt: occurredAt } });
      });
      count++;
    }
    return count;
  }

  async payload(message: any, attachment?: any) {
    const data = message.payload as InboxReply;
    const conversation = await this.conversation(message.conversationId);
    if (message.senderId) await this.authorize(message.senderId);
    if (conversation.status !== 'open') throw new AppError('Conversation was resolved before sending', 409);
    if (message.kind !== 'template' && !withinWindow(conversation.lastInboundAt)) throw new AppError('Reply window closed before sending; use a template', 409);
    const payload: any = { messaging_product: 'whatsapp', recipient_type: 'individual', type: message.kind,
      ...(/^\d+$/.test(conversation.waId) ? { to: conversation.waId } : { recipient: conversation.waId }) };
    if (message.replyToProviderId) payload.context = { message_id: message.replyToProviderId };
    if (message.kind === 'template') payload.template = await this.templatePayload(data.template!, attachment);
    else if (message.kind === 'text') payload.text = { body: data.text };
    else if (message.kind === 'location') payload.location = data.location;
    else if (message.kind === 'contacts') payload.contacts = data.contacts;
    else {
      if (!attachment?.mediaId || attachment.status !== 'ready') throw new AppError('Attachment is not ready', 409);
      payload[message.kind] = { id: attachment.mediaId,
        ...(['image', 'video', 'document'].includes(message.kind) && data.text ? { caption: data.text } : {}),
        ...(message.kind === 'document' ? { filename: attachment.filename } : {}),
        ...(message.kind === 'audio' && attachment.voice ? { voice: true } : {}),
      };
    }
    return payload;
  }
}
