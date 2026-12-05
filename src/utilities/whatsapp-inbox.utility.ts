import { Prisma, PrismaClient } from '@prisma/client';
import { config } from '../config/config';
import { AppError } from './errors';

export const MEDIA_KINDS = ['image', 'video', 'audio', 'document', 'sticker'];
export const withinWindow = (lastInboundAt: Date | null, now = new Date()) => Boolean(lastInboundAt
  && lastInboundAt.getTime() <= now.getTime() && now.getTime() - lastInboundAt.getTime() < 86400000);

export function graphConfig() {
  let url: URL;
  try { url = new URL(config.whatsapp.apiUrl); } catch { throw new AppError('Configure WHATSAPP_API_URL for Cloud API', 503); }
  const match = url.pathname.match(/^\/(v\d+\.\d+)\/(\d+)\/messages\/?$/);
  if (url.protocol !== 'https:' || url.hostname !== 'graph.facebook.com' || !match || !config.whatsapp.apiKey
    || !['meta', 'whatsappcloudapi', 'whatsapp'].includes(config.whatsapp.provider.toLowerCase()))
    throw new AppError('Valid Meta Cloud API configuration is required', 503);
  if (config.whatsapp.phoneNumberId && config.whatsapp.phoneNumberId !== match[2]) throw new AppError('WhatsApp phone number configuration does not match', 503);
  return { base: `https://graph.facebook.com/${match[1]}`, phoneId: match[2], headers: { Authorization: `Bearer ${config.whatsapp.apiKey}` } };
}

export function safeFilename(name: string) {
  return name.replace(/[/\\\x00-\x1f\x7f]/g, '_').replace(/^\.+/, '').slice(0, 180) || 'attachment';
}

export function providerSha256(value: unknown) {
  if (typeof value !== 'string') return null;
  if (/^[a-f0-9]{64}$/i.test(value)) return value.toLowerCase();
  if (/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length === 32) return bytes.toString('hex');
  }
  return null;
}

// Kept independent of the inbox service so automated notifications do not create a DI cycle.
export async function recordAutomatedMessage(prisma: PrismaClient, payload: any, providerMessageId: string) {
  const phoneId = graphConfig().phoneId;
  const waId = String(payload.to || payload.recipient || '').replace(/^\+/, '');
  if (!waId) return;
  await prisma.$transaction(async tx => {
    const conversation = await tx.whatsAppConversation.upsert({ where: { businessPhoneId_waId: { businessPhoneId: phoneId, waId } },
      update: {}, create: { businessPhoneId: phoneId, waId } });
    await tx.whatsAppMessage.upsert({ where: { providerMessageId }, update: {}, create: {
      conversationId: conversation.id, providerMessageId, direction: 'outbound', kind: payload.type || 'unknown',
      source: 'automation', status: 'accepted', payload: payload as Prisma.InputJsonValue,
      text: payload.text?.body || payload.template?.name || payload[payload.type]?.caption || null,
    } });
    await tx.whatsAppConversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } });
  });
}
