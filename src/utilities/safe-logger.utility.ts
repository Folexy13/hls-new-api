type LogLevel = 'error' | 'warn';

const knownNames = new Set(['Error', 'AppError', 'AxiosError', 'TypeError', 'ZodError',
  'PrismaClientKnownRequestError', 'PrismaClientUnknownRequestError', 'PrismaClientInitializationError',
  'PrismaClientValidationError', 'TokenExpiredError', 'JsonWebTokenError']);

function safeCode(value: unknown): string | number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 999999) return value;
  if (typeof value === 'string' && /^(?:P\d{4}|E[A-Z0-9_]{1,45}|ERR_[A-Z0-9_]{1,45}|WHATSAPP_[A-Z0-9_]{1,45}|INTERNAL_SERVER_ERROR)$/.test(value)) return value;
  return undefined;
}

// Never serialize error objects: Axios/Prisma errors can contain credentials and customer data.
export function safeErrorMetadata(error: unknown): Record<string, unknown> {
  if (!error || typeof error !== 'object') return {};
  const value = error as Record<string, any>;
  const code = safeCode(value.code ?? value.errorCode ?? value.error?.code ?? value.response?.data?.error?.code);
  const status = value.statusCode ?? value.status ?? value.response?.status;
  const name = value.name ?? value.errorName;
  return {
    ...(typeof name === 'string' && knownNames.has(name) ? { name } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {}),
  };
}

function write(level: LogLevel, event: string, errors: unknown[]) {
  const metadata = errors.map(safeErrorMetadata).filter(item => Object.keys(item).length);
  process.stderr.write(JSON.stringify({ level, event, ...(metadata.length ? { errors: metadata } : {}) }) + '\n');
}

export const logError = (event: string, ...errors: unknown[]) => write('error', event, errors);
export const logWarning = (event: string, ...errors: unknown[]) => write('warn', event, errors);
