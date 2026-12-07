import { Prisma, PrismaClient } from '@prisma/client';
import { config } from '../config/config';
import { AppError } from './errors';

export const MEDIA_KINDS = ['image', 'video', 'audio', 'document', 'sticker'];
export const WHATSAPP_CONFIGURATION_ERRORS: Record<string, string> = {
  WHATSAPP_API_URL_INVALID: 'WhatsApp messaging is unavailable. Configure WHATSAPP_API_URL on this backend with a valid Meta messages endpoint.',
  WHATSAPP_API_KEY_MISSING: 'WhatsApp messaging is unavailable. Configure WHATSAPP_API_KEY on this backend.',
  WHATSAPP_PROVIDER_INVALID: 'WhatsApp messaging is unavailable. Set WHATSAPP_PROVIDER to meta on this backend.',
  WHATSAPP_PHONE_ID_MISMATCH: 'WhatsApp messaging is unavailable. WHATSAPP_PHONE_NUMBER_ID must match the phone ID in WHATSAPP_API_URL on this backend.',
  WHATSAPP_WABA_ID_MISSING: 'WhatsApp templates are unavailable. Configure WHATSAPP_BUSINESS_ACCOUNT_ID on this backend.',
};
export const withinWindow = (lastInboundAt: Date | null, now = new Date()) => Boolean(lastInboundAt
  && lastInboundAt.getTime() <= now.getTime() && now.getTime() - lastInboundAt.getTime() < 86400000);

export function graphConfig() {
  let url: URL;
  try { url = new URL(config.whatsapp.apiUrl); } catch { throw new AppError('Configure WHATSAPP_API_URL for Cloud API', 503, 'WHATSAPP_API_URL_INVALID'); }
  const match = url.pathname.match(/^\/(v\d+\.\d+)\/(\d+)\/messages\/?$/);
  if (url.protocol !== 'https:' || url.hostname !== 'graph.facebook.com' || !match || url.username || url.password
    || (url.port && url.port !== '443') || url.search || url.hash)
    throw new AppError('Valid Meta Cloud API configuration is required', 503, 'WHATSAPP_API_URL_INVALID');
  if (!config.whatsapp.apiKey) throw new AppError('Configure WHATSAPP_API_KEY for Cloud API', 503, 'WHATSAPP_API_KEY_MISSING');
  if (!['meta', 'whatsappcloudapi', 'whatsapp'].includes(config.whatsapp.provider.toLowerCase()))
    throw new AppError('Valid Meta Cloud API provider is required', 503, 'WHATSAPP_PROVIDER_INVALID');
  if (config.whatsapp.phoneNumberId && config.whatsapp.phoneNumberId !== match[2]) throw new AppError('WhatsApp phone number configuration does not match', 503, 'WHATSAPP_PHONE_ID_MISMATCH');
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
