import 'dotenv/config';

export const config = {
  corsAllowedOrigins: process.env.CORS_ALLOWED_ORIGINS
    ? process.env.CORS_ALLOWED_ORIGINS.split(",").map(origin => origin.trim())
    : [],
  jwtSecret: process.env.JWT_SECRET || 'your-secret-key',
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET || 'your-refresh-secret-key',
  jwtExpiry: process.env.JWT_EXPIRY || '1h',
  refreshTokenExpiry: process.env.REFRESH_TOKEN_EXPIRY || '7d',
  frontendBaseUrl: process.env.FRONTEND_BASE_URL || 'http://localhost:7000',
  whatsapp: {
    provider: process.env.WHATSAPP_PROVIDER || 'twilio',
    apiUrl: process.env.WHATSAPP_API_URL || '',
    apiKey: process.env.WHATSAPP_API_KEY || '',
    accountSid: process.env.WHATSAPP_ACCOUNT_SID || '',
    senderPhone: process.env.WHATSAPP_SENDER_PHONE || '',
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || '',
    appSecret: process.env.META_APP_SECRET || '',
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '',
    mediaBucket: process.env.WHATSAPP_MEDIA_BUCKET || '',
    clamscanPath: process.env.WHATSAPP_CLAMSCAN_PATH || 'clamscan',
    ffmpegPath: process.env.WHATSAPP_FFMPEG_PATH || 'ffmpeg',
    ffprobePath: process.env.WHATSAPP_FFPROBE_PATH || 'ffprobe',
    retentionDays: Math.min(3650, Math.max(1, Number(process.env.WHATSAPP_CHAT_RETENTION_DAYS) || 90)),
    benfekTemplateName: process.env.WHATSAPP_BENFEK_TEMPLATE_NAME || '',
    benfekTemplateLanguage: process.env.WHATSAPP_BENFEK_TEMPLATE_LANGUAGE || 'en',
    eventTemplateLanguage: process.env.WHATSAPP_EVENT_TEMPLATE_LANGUAGE || 'en',
    eventTemplates: Object.fromEntries([
      'order_processing', 'order_dispatched', 'order_delivered', 'cart_reminder',
      'profile_incomplete', 'assessment_reminder', 'support_received', 'support_reply',
      'pharmacy_referral', 'pharmacy_accepted',
      'pack_available', 'assessment_completed', 'payment_successful', 'payment_failed', 'invoice',
    ].map(kind => [kind, process.env[`WHATSAPP_TEMPLATE_${kind.toUpperCase()}`] || ''])),
  },
  email: {
    provider: process.env.EMAIL_PROVIDER || '',
    apiUrl: process.env.EMAIL_API_URL || '',
    apiKey: process.env.EMAIL_API_KEY || '',
    from: process.env.EMAIL_FROM || 'admin@hlsnigeria.com',
    user: process.env.EMAIL_USER || '',
    password: process.env.EMAIL_PASSWORD || '',
    adminRecipient: process.env.EMAIL_ADMIN || 'admin@hlsnigeria.com',
  },
  aws: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    region: process.env.AWS_REGION || 'us-east-1',
    s3: {
      bucket: process.env.AWS_S3_BUCKET || 'your-bucket-name'
    }
  },
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
    apiKey: process.env.CLOUDINARY_API_KEY || '',
    apiSecret: process.env.CLOUDINARY_API_SECRET || '',
  },
  paystack: {
    secretKey: process.env.PAYSTACK_SECRET_KEY || 'your-paystack-secret-key',
    publicKey: process.env.PAYSTACK_PUBLIC_KEY || 'your-paystack-public-key'
  }
};
