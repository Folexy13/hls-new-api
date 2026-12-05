import axios from 'axios';
import { PrismaClient } from '@prisma/client';
import { inject, injectable } from 'inversify';
import { config } from '../config/config';
import { recordAutomatedMessage } from '../utilities/whatsapp-inbox.utility';

interface NotificationResult {
  success: boolean;
  stubbed?: boolean;
  payload?: any;
  reason?: string;
}

@injectable()
export class NotificationService {
  private readonly frontendBaseUrl: string;
  private readonly whatsappConfigured: boolean;
  private readonly emailConfigured: boolean;
  private readonly whatsappProvider: string;
  private readonly whatsappAccountSid?: string;

  constructor(@inject('PrismaClient') private prisma: PrismaClient) {
    this.frontendBaseUrl = config.frontendBaseUrl || 'http://localhost:7000';
    this.whatsappProvider = (config.whatsapp.provider || 'twilio').toLowerCase();
    this.whatsappAccountSid = config.whatsapp.accountSid;
    this.whatsappConfigured = Boolean(
      config.whatsapp.apiUrl && config.whatsapp.apiKey && config.whatsapp.senderPhone
    );
    this.emailConfigured = Boolean(
      config.email.apiUrl && config.email.apiKey && config.email.from
    );
  }

  private logStub(action: string, payload: any): Promise<NotificationResult> {
    console.log(`\n[NotificationService][STUB] ${action}`);
    console.log(JSON.stringify(payload, null, 2));
    return Promise.resolve({ success: false, stubbed: true, reason: 'Notification provider is not configured', payload });
  }

  private isTwilioProvider(): boolean {
    return this.whatsappProvider === 'twilio';
  }

  private isMetaProvider(): boolean {
    return ['meta', 'whatsappcloudapi', 'whatsapp'].includes(this.whatsappProvider);
  }

  private async sendWhatsAppPayload(payload: any): Promise<NotificationResult> {
    if (!this.whatsappConfigured) {
      return this.logStub('sendWhatsAppPayload', payload);
    }

    try {
      if (this.isTwilioProvider()) {
        const body = new URLSearchParams(payload).toString();
        const auth = {
          username: this.whatsappAccountSid || '',
          password: config.whatsapp.apiKey!,
        };

        const response = await axios.post(config.whatsapp.apiUrl!, body, {
          auth,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        });
        console.log('[NotificationService] WhatsApp sent', {
          provider: this.whatsappProvider,
          to: payload.To,
          message: payload.Body,
        });
        return { success: true, payload: response.data };
      }

      const response = await axios.post(config.whatsapp.apiUrl!, payload, {
        headers: {
          Authorization: `Bearer ${config.whatsapp.apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 15000,
      });
      if (this.isMetaProvider() && !response.data?.messages?.[0]?.id) {
        return { success: false, reason: 'Meta did not return a message identifier' };
      }
      console.log('[NotificationService] WhatsApp sent', {
        provider: this.whatsappProvider,
        to: payload.to,
        messageType: payload.type,
        template: payload.template?.name,
      });
      await this.recordAcceptedWhatsAppMessage(response.data, payload.to);
      try { await recordAutomatedMessage(this.prisma, payload, String(response.data.messages[0].id)); }
      catch { console.error('[WhatsAppInbox] Automated message history could not be saved; provider submission succeeded'); }
      return { success: true, payload: response.data };
    } catch (error: any) {
      console.error('[NotificationService] WhatsApp send failed', error?.message || error);
      return {
        success: false,
        reason: error?.message || 'WhatsApp request failed',
      };
    }
  }

  private async sendEmailPayload(payload: any): Promise<NotificationResult> {
    if (!this.emailConfigured) {
      return this.logStub('sendEmailPayload', payload);
    }

    try {
      const response = await axios.post(config.email.apiUrl!, payload, {
        headers: {
          Authorization: `Bearer ${config.email.apiKey}`,
          'Content-Type': 'application/json',
        },
      });
      console.log('[NotificationService] Email sent', {
        to: payload.to,
        subject: payload.subject,
      });
      return { success: true, payload: response.data };
    } catch (error: any) {
      console.error('[NotificationService] Email send failed', error?.message || error);
      return { success: false, reason: error?.message || 'Email request failed' };
    }
  }

  private formatPhoneForWhatsApp(phone: string) {
    const digits = phone.replace(/\D/g, '');
    if (digits.startsWith('234')) return digits;
    if (digits.startsWith('0')) return `234${digits.slice(1)}`;
    return digits;
  }

  private async recordAcceptedWhatsAppMessage(response: any, recipient?: string): Promise<void> {
    const providerMessageId = response?.messages?.[0]?.id;
    if (!providerMessageId) return;

    try {
      await this.prisma.whatsAppDelivery.upsert({
        where: { providerMessageId: String(providerMessageId) },
        create: {
          providerMessageId: String(providerMessageId),
          recipient: recipient ? String(recipient) : null,
          status: 'accepted',
          eventTimestamp: new Date(),
        },
        update: {
          recipient: recipient ? String(recipient) : undefined,
        },
      });
    } catch (error) {
      // Sending succeeded; delivery webhooks can still create this record later.
      console.error('[NotificationService] Failed to record accepted WhatsApp message', error);
    }
  }

  buildQuizLink(code: string) {
    return `${this.frontendBaseUrl.replace(/\/$/, '')}/quiz?code=${encodeURIComponent(code)}`;
  }

  private buildWhatsAppAddress(phone: string) {
    const cleaned = this.formatPhoneForWhatsApp(phone);
    return `whatsapp:${cleaned}`;
  }

  private async sendWhatsAppAndEmail(options: {
    phone?: string;
    email?: string;
    subject: string;
    html: string;
    text: string;
    whatsappText: string;
    whatsappImageUrl?: string;
    whatsappCaption?: string;
    whatsappEvent?: { kind: string; values: string[] };
  }): Promise<NotificationResult> {
    const results: any[] = [];
    let success = true;

    if (options.phone) {
      const templateName = options.whatsappEvent && config.whatsapp.eventTemplates[options.whatsappEvent.kind];
      const whatsappResult = options.whatsappEvent && !templateName && this.isMetaProvider()
        ? { success: false, reason: `WHATSAPP_TEMPLATE_${options.whatsappEvent.kind.toUpperCase()} is not configured` }
        : templateName && this.isMetaProvider()
        ? await this.sendWhatsAppTemplate(options.phone, templateName, config.whatsapp.eventTemplateLanguage, [{
          type: 'body', parameters: options.whatsappEvent!.values.map(text => ({ type: 'text', text })),
        }])
        : options.whatsappImageUrl
        ? await this.sendWhatsAppImage(options.phone, options.whatsappImageUrl, options.whatsappCaption || options.whatsappText)
        : await this.sendWhatsAppText(options.phone, options.whatsappText);

      results.push({ channel: 'whatsapp', ...whatsappResult });
      if (!whatsappResult.success) success = false;
    }

    if (options.email) {
      const emailResult = await this.sendEmail(options.email, options.subject, options.html, options.text);
      results.push({ channel: 'email', ...emailResult });
      if (!emailResult.success) success = false;
    }

    if (results.length === 0) {
      return this.logStub('sendWhatsAppAndEmail', options);
    }

    return { success, payload: results, reason: results.find(result => !result.success)?.reason };
  }

  async sendWhatsAppText(to: string, message: string): Promise<NotificationResult> {
    if (this.isTwilioProvider()) {
      const payload = {
        From: this.buildWhatsAppAddress(config.whatsapp.senderPhone),
        To: this.buildWhatsAppAddress(to),
        Body: message,
      };
      return this.sendWhatsAppPayload(payload);
    }

    const payload = {
      messaging_product: 'whatsapp',
      to: this.formatPhoneForWhatsApp(to),
      type: 'text',
      text: { body: message },
    };
    return this.sendWhatsAppPayload(payload);
  }

  async sendWhatsAppImage(to: string, imageUrl: string, caption: string): Promise<NotificationResult> {
    if (this.isTwilioProvider()) {
      const payload = {
        From: this.buildWhatsAppAddress(config.whatsapp.senderPhone),
        To: this.buildWhatsAppAddress(to),
        Body: caption,
        MediaUrl: imageUrl,
      };
      return this.sendWhatsAppPayload(payload);
    }

    const payload = {
      messaging_product: 'whatsapp',
      to: this.formatPhoneForWhatsApp(to),
      type: 'image',
      image: {
        link: imageUrl,
        caption,
      },
    };
    return this.sendWhatsAppPayload(payload);
  }

  async sendWhatsAppTemplate(
    to: string,
    templateName: string,
    languageCode: string,
    components: any[],
  ): Promise<NotificationResult> {
    if (!this.isMetaProvider()) {
      return { success: false, reason: 'WhatsApp templates require the Meta Cloud API provider' };
    }

    if (!templateName) {
      return { success: false, reason: 'WhatsApp template name is not configured' };
    }

    return this.sendWhatsAppPayload({
      messaging_product: 'whatsapp',
      to: this.formatPhoneForWhatsApp(to),
      type: 'template',
      template: {
        name: templateName,
        language: { code: languageCode },
        components,
      },
    });
  }

  async sendEmail(
    to: string,
    subject: string,
    html: string,
    text?: string
  ): Promise<NotificationResult> {
    const payload = {
      from: config.email.from,
      to,
      subject,
      html,
      text: text || html.replace(/<[^>]+>/g, ''),
      provider: config.email.provider,
    };
    return this.sendEmailPayload(payload);
  }

  async sendBenfekCodeMessage(options: {
    phone?: string;
    email?: string;
    code: string;
    benfekName?: string;
  }): Promise<NotificationResult> {
    const link = this.buildQuizLink(options.code);
    const text = `Hello ${options.benfekName ?? 'Benfek'}, your HLS benfek code is ${options.code}. Click here to take your quiz now: ${link}`;

    if (options.phone && this.isMetaProvider()) {
      const whatsappResult = await this.sendWhatsAppTemplate(
        options.phone,
        config.whatsapp.benfekTemplateName,
        config.whatsapp.benfekTemplateLanguage,
        [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: options.benfekName?.trim() || 'Benfek' },
            ],
          },
          {
            type: 'button',
            sub_type: 'url',
            index: '0',
            parameters: [
              { type: 'text', text: options.code },
            ],
          },
        ],
      );

      if (!options.email) return whatsappResult;

      const emailResult = await this.sendEmail(
        options.email,
        'Your HLS Benfek Code',
        `<p>${text}</p>`,
        text,
      );
      return {
        success: whatsappResult.success && emailResult.success,
        payload: [
          { channel: 'whatsapp', ...whatsappResult },
          { channel: 'email', ...emailResult },
        ],
      };
    }

    if (options.phone && !options.email) {
      return this.sendWhatsAppText(options.phone, text);
    }

    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'Your HLS Benfek Code',
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }

  async sendPackAvailableMessage(options: {
    phone?: string;
    email?: string;
    packName: string;
    code: string;
  }): Promise<NotificationResult> {
    const link = `${this.frontendBaseUrl.replace(/\/$/, '')}/benfek/dashboard`;
    const text = `Good news! Your nutrient pack "${options.packName}" is now available. View it here: ${link}`;

    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'Nutrient Pack Available',
      whatsappEvent: { kind: 'pack_available', values: [options.packName, link] },
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }

  async notifyPreferredVendorAcceptance(user: any): Promise<NotificationResult> {
    if (!user || user.role !== 'benfek') {
      return { success: true, reason: 'Not a benfek user' };
    }

    if (!user.pharmacyAccepted || !user.preferredPharmacyName) {
      return { success: true, reason: 'No preferred vendor acceptance data' };
    }

    const text = `Your favorite pharmacy ${user.preferredPharmacyName} has been accepted as your HLS preferred vendor. Visit your dashboard to continue.`;

    return this.sendWhatsAppAndEmail({
      phone: user.phone,
      email: user.email,
      subject: 'Preferred Pharmacy Accepted',
      whatsappEvent: { kind: 'pharmacy_accepted', values: [user.preferredPharmacyName] },
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }

  async notifyPharmacyReferral(options: {
    pharmacyPhone?: string;
    pharmacyEmail?: string;
    benfekName: string;
    benfekPhone?: string;
    benfekEmail?: string;
  }): Promise<NotificationResult> {
    const text = `A benfek referral has been created for you. Benfek: ${options.benfekName}${options.benfekPhone ? `, Phone: ${options.benfekPhone}` : ''}${options.benfekEmail ? `, Email: ${options.benfekEmail}` : ''}. Please review the referral in your HLS dashboard.`;

    return this.sendWhatsAppAndEmail({
      phone: options.pharmacyPhone,
      email: options.pharmacyEmail,
      subject: 'New Benfek Referral',
      whatsappEvent: { kind: 'pharmacy_referral', values: [options.benfekName] },
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }

  async sendInvoiceLink(options: { phone?: string; invoiceUrl: string }): Promise<NotificationResult> {
    const message = `Your HLS invoice is ready. Sign in to review it: ${options.invoiceUrl}`;
    return this.sendWhatsAppAndEmail({ phone: options.phone, subject: 'Your HLS Invoice', html: '', text: message,
      whatsappText: message, whatsappEvent: { kind: 'invoice', values: [options.invoiceUrl] } });
  }

  async sendInvoiceImage(options: {
    phone?: string;
    email?: string;
    imageUrl: string;
    caption: string;
  }): Promise<NotificationResult> {
    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'Your HLS Invoice',
      whatsappEvent: { kind: 'invoice', values: [options.imageUrl] },
      html: `<p>${options.caption}</p><img src="${options.imageUrl}" alt="Invoice" />`,
      text: options.caption,
      whatsappText: options.caption,
      whatsappImageUrl: options.imageUrl,
      whatsappCaption: options.caption,
    });
  }

  async sendAssessmentCompletedMessage(options: {
    phone?: string;
    email?: string;
    benfekName?: string;
  }): Promise<NotificationResult> {
    const text = `Hi ${options.benfekName ?? 'Benfek'}, your HLS assessment has been submitted successfully. Your health information is now ready for review, and you will be notified when your nutrient pack is available.`;

    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'HLS Assessment Completed',
      whatsappEvent: { kind: 'assessment_completed', values: [options.benfekName || 'Benfek'] },
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }

  async sendPaymentSuccessfulMessage(options: {
    phone?: string;
    email?: string;
    orderNumber: string;
    amount: number;
  }): Promise<NotificationResult> {
    const text = `Payment confirmed. Your HLS order #${options.orderNumber} for NGN ${options.amount} was successful. We’ll notify you as your pack moves to processing and delivery.`;

    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'HLS Payment Successful',
      whatsappEvent: { kind: 'payment_successful', values: [options.orderNumber, String(options.amount)] },
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }

  async sendPaymentFailedMessage(options: {
    phone?: string;
    email?: string;
    orderNumber: string;
  }): Promise<NotificationResult> {
    const text = `Your HLS payment for order #${options.orderNumber} was not completed. Please return to your cart and try again, or contact support if you were debited.`;

    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'HLS Payment Failed',
      whatsappEvent: { kind: 'payment_failed', values: [options.orderNumber] },
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }

  async sendOrderProcessingMessage(options: {
    phone?: string;
    email?: string;
    orderNumber: string;
  }): Promise<NotificationResult> {
    const text = `Your HLS order #${options.orderNumber} is now being processed. We’ll update you once it is ready for dispatch.`;

    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'HLS Order Processing',
      whatsappEvent: { kind: 'order_processing', values: [options.orderNumber] },
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }

  async sendOrderDispatchedMessage(options: {
    phone?: string;
    email?: string;
    orderNumber: string;
    deliveryAddress: string;
  }): Promise<NotificationResult> {
    const text = `Your HLS order #${options.orderNumber} is on the way. Delivery address: ${options.deliveryAddress}. Please keep your phone available for the delivery contact.`;

    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'HLS Order Dispatched',
      whatsappEvent: { kind: 'order_dispatched', values: [options.orderNumber, options.deliveryAddress] },
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }

  async sendOrderDeliveredMessage(options: {
    phone?: string;
    email?: string;
    orderNumber: string;
  }): Promise<NotificationResult> {
    const text = `Your HLS order #${options.orderNumber} has been marked as delivered. We hope your pack supports your health journey. Contact support if anything is missing or damaged.`;

    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'HLS Order Delivered',
      whatsappEvent: { kind: 'order_delivered', values: [options.orderNumber] },
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }

  async sendCartReminderMessage(options: {
    phone?: string;
    email?: string;
    itemCount: number;
  }): Promise<NotificationResult> {
    const cartLink = `${this.frontendBaseUrl.replace(/\/$/, '')}/cart`;
    const text = `You still have ${options.itemCount} item(s) waiting in your HLS cart. Complete checkout when you’re ready: ${cartLink}`;

    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'HLS Cart Reminder',
      whatsappEvent: { kind: 'cart_reminder', values: [String(options.itemCount)] },
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }

  async sendProfileIncompleteMessage(options: {
    phone?: string;
    email?: string;
    missingFields: string;
  }): Promise<NotificationResult> {
    const profileLink = `${this.frontendBaseUrl.replace(/\/$/, '')}/benfek/my-profile`;
    const text = `Your HLS profile needs a quick update: ${options.missingFields}. Please complete it so we can process your packs smoothly: ${profileLink}`;

    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'HLS Profile Incomplete',
      whatsappEvent: { kind: 'profile_incomplete', values: [options.missingFields] },
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }

  private supportLink(role?: string) {
    const path = role === 'principal' ? '/principal/support' : role === 'wholesaler' ? '/wholesaler/support' : '/support';
    return `${this.frontendBaseUrl.replace(/\/$/, '')}${path}?tab=history`;
  }

  async sendSupportTicketReceivedMessage(options: {
    phone?: string;
    email?: string;
    subject: string;
    role?: string;
  }): Promise<NotificationResult> {
    const link = this.supportLink(options.role);
    const text = `We’ve received your support request: "${options.subject}". HLS support will review it and get back to you.`;

    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'HLS Support Request Received',
      whatsappEvent: { kind: 'support_received', values: [options.subject, link] },
      html: `<p>${text}</p><p>${link}</p>`,
      text: `${text} View your request: ${link}`,
      whatsappText: `${text} View your request: ${link}`,
    });
  }

  async sendSupportReplyMessage(options: {
    phone?: string;
    email?: string;
    subject: string;
    role?: string;
  }): Promise<NotificationResult> {
    const supportLink = this.supportLink(options.role);
    const text = `You have a new HLS support update: "${options.subject}". Please check your support inbox: ${supportLink}`;

    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'HLS Support Update',
      whatsappEvent: { kind: 'support_reply', values: [options.subject, supportLink] },
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }

  async sendAssessmentReminderMessage(options: {
    phone?: string;
    email?: string;
    benfekName?: string;
    code: string;
    registered?: boolean;
  }): Promise<NotificationResult> {
    const link = options.registered ? `${this.frontendBaseUrl.replace(/\/$/, '')}/benfek/my-profile` : this.buildQuizLink(options.code);
    const text = `Hi ${options.benfekName ?? 'Benfek'}, your HLS assessment is still pending. ${options.registered ? 'Complete it here' : `Use your code ${options.code} to complete it here`}: ${link}`;

    return this.sendWhatsAppAndEmail({
      phone: options.phone,
      email: options.email,
      subject: 'HLS Assessment Reminder',
      whatsappEvent: { kind: 'assessment_reminder', values: [options.benfekName || 'Benfek', options.code, link] },
      html: `<p>${text}</p>`,
      text,
      whatsappText: text,
    });
  }
}
