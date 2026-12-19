import { Response } from 'express';
import { AppError } from './errors';
import { ResponseUtil } from './response.utility';
import { config } from '../config/config';

const hints: Record<string, string> = {
  CLOUDINARY_NOT_CONFIGURED: 'Configure the Cloudinary cloud name, API key, and API secret on this backend.',
  CLOUDINARY_AUTH_REJECTED: 'Cloudinary rejected the backend credentials or access to the asset.',
  CLOUDINARY_UPLOAD_REJECTED: 'Check the Cloudinary account upload limits and the requested asset settings.',
  CLOUDINARY_INVALID_CLOUD_NAME: 'The backend cloud name is not recognised. Use the product environment cloud name, not the account display name.',
  CLOUDINARY_INVALID_API_KEY: 'Cloudinary does not recognise the backend API key. Check that it belongs to the configured cloud name.',
  CLOUDINARY_INVALID_SIGNATURE: 'Check the matching backend API secret and remove accidental quotes or whitespace from the credentials.',
  CLOUDINARY_TIMESTAMP_REJECTED: 'Check the backend clock and the request timestamp.',
  CLOUDINARY_FILE_TOO_LARGE: 'The file exceeds this Cloudinary account upload-size limit. Try a smaller file or review the account limits.',
  CLOUDINARY_QUOTA_EXCEEDED: 'The Cloudinary account has reached a storage or usage limit.',
  CLOUDINARY_PRESET_REJECTED: 'Check the Cloudinary upload preset configured as the account default for raw assets.',
  CLOUDINARY_ACCESS_TYPE_BLOCKED: 'The Cloudinary account rejected authenticated asset uploads. Check the account upload policy.',
  CLOUDINARY_FORMAT_BLOCKED: 'Cloudinary rejected the file format. Check account or default-preset restrictions, including raw binary uploads.',
  CLOUDINARY_PUBLIC_ID_REJECTED: 'Cloudinary rejected the generated attachment identifier. Check identifier and folder restrictions.',
  CLOUDINARY_FILE_MISSING: 'Cloudinary did not receive a readable, nonempty source file from the backend.',
  CLOUDINARY_ACCOUNT_DISABLED: 'The Cloudinary account is disabled or suspended. Check its status.',
  STORAGE_BUCKET_MISSING: 'Configure AWS_S3_BUCKET on this backend.',
  VOICE_CONVERSION_UNAVAILABLE: 'Check the bundled FFmpeg executable and the input recording.',
  CODEC_VALIDATION_UNAVAILABLE: 'Check the bundled FFprobe executable and the input media.',
  MEDIA_REJECTED: 'The attachment failed file format, size, codec, or integrity validation.',
  AccessDenied: 'Check the backend identity and bucket permissions for this operation.',
  InvalidAccessKeyId: 'Check the AWS access key configured on this backend.',
  SignatureDoesNotMatch: 'Check AWS credentials, region, and signing configuration.',
  CredentialsProviderError: 'AWS credentials could not be loaded by this backend.',
  NoSuchBucket: 'The configured attachment bucket does not exist in the selected account or region.',
  NoSuchKey: 'The source attachment is no longer present in storage.',
  PermanentRedirect: 'Check that AWS_REGION matches the attachment bucket region.',
  AuthorizationHeaderMalformed: 'Check the AWS region and signing configuration.',
  ExpiredToken: 'The backend AWS credentials have expired.',
  ENOENT: 'A required file or media executable was not found on the backend.',
  EACCES: 'The backend cannot access a required file or execute a media program.',
  ENOSPC: 'The backend has insufficient temporary disk space.',
  ECONNRESET: 'The upstream connection was reset; retry and check backend connectivity.',
  ETIMEDOUT: 'An upstream operation timed out.',
  ENOTFOUND: 'The backend could not resolve an upstream hostname.',
  ERR_MODULE_NOT_FOUND: 'A runtime media dependency is missing from the deployed backend.',
  ERR_PACKAGE_PATH_NOT_EXPORTED: 'A deployed media dependency could not be imported.',
  ERR_DLOPEN_FAILED: 'A native runtime dependency could not be loaded on this backend.',
  P2021: 'A required database table is missing. Check production migration status.',
  P2022: 'A required database column is missing. Check production migration status.',
  P2010: 'An analytics query failed. Check database schema and SQL compatibility.',
  P1001: 'The backend could not connect to the database.',
  P2024: 'The database connection pool timed out.',
};

function cloudinaryReason(error: any): string | undefined {
  if (!Number.isInteger(error?.http_code)) return undefined;
  // Inspect provider text only for classification. Never return its interpolated keys, signatures, or paths.
  const message = typeof error.message === 'string' ? error.message : '';
  const reasons: Array<[RegExp, string]> = [
    [/invalid\s+cloud[_\s-]*name|unknown\s+cloud[_\s-]*name|cloud[_\s-]*name.*(?:not found|does not exist)/i, 'CLOUDINARY_INVALID_CLOUD_NAME'],
    [/(?:unknown|invalid|missing)\s+api[_\s-]*key|must supply api[_\s-]*key/i, 'CLOUDINARY_INVALID_API_KEY'],
    [/invalid\s+signature|signature.*(?:does not match|mismatch)|must supply api[_\s-]*secret/i, 'CLOUDINARY_INVALID_SIGNATURE'],
    [/stale request|timestamp.*(?:invalid|expired|old|future)|(?:invalid|expired) timestamp/i, 'CLOUDINARY_TIMESTAMP_REJECTED'],
    [/file size too large|file.*exceeds.*(?:size|limit)|maximum file size/i, 'CLOUDINARY_FILE_TOO_LARGE'],
    [/quota|(?:storage|usage|credits).*limit.*(?:exceeded|reached)/i, 'CLOUDINARY_QUOTA_EXCEEDED'],
    [/upload[_\s-]*preset/i, 'CLOUDINARY_PRESET_REJECTED'],
    [/(?:authenticated|delivery type).*(?:not allowed|not supported|disabled|invalid)|(?:invalid|unsupported).*delivery type/i, 'CLOUDINARY_ACCESS_TYPE_BLOCKED'],
    [/(?:unsupported|invalid|not allowed).*?(?:file type|file format|resource type)|(?:file type|file format|resource type).*?(?:unsupported|invalid|not allowed)|allowed_formats/i, 'CLOUDINARY_FORMAT_BLOCKED'],
    [/public[_\s-]*id.*(?:invalid|not allowed|too long)|invalid.*public[_\s-]*id/i, 'CLOUDINARY_PUBLIC_ID_REJECTED'],
    [/empty file|must supply file|missing.*file|file.*(?:not found|does not exist)|unsupported source url/i, 'CLOUDINARY_FILE_MISSING'],
    [/account.*(?:disabled|suspended)/i, 'CLOUDINARY_ACCOUNT_DISABLED'],
  ];
  return reasons.find(([pattern]) => pattern.test(message))?.[1];
}

function redactedCloudinaryMessage(error: any): string | undefined {
  if (!Number.isInteger(error?.http_code) || typeof error.message !== 'string') return undefined;
  let message = error.message.slice(0, 4000);
  for (const secret of Object.values(config.cloudinary)) {
    if (typeof secret === 'string' && secret.length >= 3) message = message.split(secret).join('[redacted]');
  }
  return message
    .replace(/string to sign[\s\S]*/gi, '[signing details redacted]')
    .replace(/\b(?:Bearer|Basic)\s+\S+/gi, '[authorization redacted]')
    .replace(/https?:\/\/[^\s<>]+/gi, '[URL redacted]')
    .replace(/(?:[a-zA-Z]:\\|\/(?:tmp|var|home|usr|app|opt|Users)\/)[^\s<>]*/g, '[path redacted]')
    .replace(/\b(?:api[_ -]?(?:key|secret)|signature|token|password)\s*[:=]\s*[^\s,;]+/gi, '[credential redacted]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email redacted]')
    .replace(/["'`][^"'`\r\n]*["'`]/g, '[value redacted]')
    .replace(/\b[\w-]{20,}\b/g, '[identifier redacted]')
    .replace(/\s+/g, ' ').trim().slice(0, 350);
}

export function adminDiagnostic(error: unknown, stage: string) {
  const value = error as any;
  // Only Cloudinary explanation text is eligible, after explicit credential and context redaction.
  const knownMessageCode = error instanceof AppError ? ({
    'Configure AWS_S3_BUCKET for attachment storage': 'STORAGE_BUCKET_MISSING',
    'Voice conversion is unavailable': 'VOICE_CONVERSION_UNAVAILABLE',
    'Media codec validation is unavailable': 'CODEC_VALIDATION_UNAVAILABLE',
  } as Record<string, string>)[error.message] : undefined;
  const cloudinaryCode = cloudinaryReason(value) || ([401, 403].includes(value?.http_code) ? 'CLOUDINARY_AUTH_REJECTED'
    : value?.http_code === 400 ? 'CLOUDINARY_UPLOAD_REJECTED' : undefined);
  const candidate = [knownMessageCode, value?.code, value?.name, cloudinaryCode].find(code => typeof code === 'string' && Object.prototype.hasOwnProperty.call(hints, code));
  const code = candidate || (error instanceof AppError ? 'APPLICATION_ERROR' : 'UNCLASSIFIED_ERROR');
  const http = value?.response?.status ?? value?.$metadata?.httpStatusCode ?? value?.http_code;
  const provider = value?.response?.data?.error;
  const integer = (number: unknown) => Number.isSafeInteger(number) && Number(number) >= 0 ? Number(number) : undefined;
  return {
    diagnosticVersion: 2, stage, code,
    providerMessage: code === 'CLOUDINARY_UPLOAD_REJECTED' || code === 'CLOUDINARY_AUTH_REJECTED'
      ? redactedCloudinaryMessage(value) : undefined,
    httpStatus: integer(http),
    providerCode: integer(provider?.code),
    providerSubcode: integer(provider?.error_subcode),
    databaseCode: ['1054', '1146'].includes(String(value?.meta?.code)) ? String(value.meta.code) : undefined,
    hint: candidate ? hints[candidate] : provider?.code === 190 ? 'Meta rejected the access token; check the token configured on this backend.'
      : stage === 'media_validation' ? 'Check supported file formats and the bundled media dependencies on the backend.'
      : 'Use the stage and error code to check the corresponding backend operation.',
  };
}

export class AdminDiagnosticError extends AppError {
  readonly diagnostic: ReturnType<typeof adminDiagnostic>;
  constructor(error: unknown, stage: string) {
    super(error instanceof AppError ? error.message : 'Unable to process the attachment.', error instanceof AppError ? error.statusCode : 503);
    this.diagnostic = adminDiagnostic(error, stage);
  }
}

// Only call from routes that have already authenticated and authorised an admin.
export function respondAdminDiagnostic(res: Response, error: unknown, stage: string) {
  const status = error instanceof AppError ? error.statusCode : 503;
  return res.status(status).json({ success: false,
    message: ResponseUtil.getSafeMessage(error instanceof Error ? error.message : undefined, status, error),
    error: { code: status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : 'ADMIN_OPERATION_FAILED' },
    diagnostic: error instanceof AdminDiagnosticError ? error.diagnostic : adminDiagnostic(error, stage),
  });
}
