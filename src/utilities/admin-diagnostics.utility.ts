import { Response } from 'express';
import { AppError } from './errors';
import { ResponseUtil } from './response.utility';

const hints: Record<string, string> = {
  CLOUDINARY_NOT_CONFIGURED: 'Configure the Cloudinary cloud name, API key, and API secret on this backend.',
  CLOUDINARY_AUTH_REJECTED: 'Cloudinary rejected the backend credentials or access to the asset.',
  CLOUDINARY_UPLOAD_REJECTED: 'Check the Cloudinary account upload limits and the requested asset settings.',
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

export function adminDiagnostic(error: unknown, stage: string) {
  const value = error as any;
  // Never forward exception messages, headers, URLs, SQL, paths, or provider payloads.
  const knownMessageCode = error instanceof AppError ? ({
    'Configure AWS_S3_BUCKET for attachment storage': 'STORAGE_BUCKET_MISSING',
    'Voice conversion is unavailable': 'VOICE_CONVERSION_UNAVAILABLE',
    'Media codec validation is unavailable': 'CODEC_VALIDATION_UNAVAILABLE',
  } as Record<string, string>)[error.message] : undefined;
  const cloudinaryCode = [401, 403].includes(value?.http_code) ? 'CLOUDINARY_AUTH_REJECTED'
    : value?.http_code === 400 ? 'CLOUDINARY_UPLOAD_REJECTED' : undefined;
  const candidate = [knownMessageCode, value?.code, value?.name, cloudinaryCode].find(code => typeof code === 'string' && Object.prototype.hasOwnProperty.call(hints, code));
  const code = candidate || (error instanceof AppError ? 'APPLICATION_ERROR' : 'UNCLASSIFIED_ERROR');
  const http = value?.response?.status ?? value?.$metadata?.httpStatusCode ?? value?.http_code;
  const provider = value?.response?.data?.error;
  const integer = (number: unknown) => Number.isSafeInteger(number) && Number(number) >= 0 ? Number(number) : undefined;
  return {
    stage, code,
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
