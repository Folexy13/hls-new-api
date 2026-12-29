export type ServiceDiagnostic = { version: 1; component: 'database'; reason: string; prismaCode?: string };

// Only fixed categories leave the backend. Error messages can contain SQL, credentials, and user data.
export function serviceDiagnostic(error: unknown): ServiceDiagnostic | undefined {
  const nodes: any[] = [], seen = new Set<unknown>();
  const visit = (value: unknown, depth = 0) => {
    if (!value || typeof value !== 'object' || seen.has(value) || depth > 6 || nodes.length >= 30) return;
    seen.add(value); nodes.push(value);
    for (const key of ['cause', 'meta', 'driverAdapterError', 'error']) visit((value as any)[key], depth + 1);
  };
  visit(error);
  const prismaCode = nodes.map(value => value.code || value.errorCode).find(code => typeof code === 'string' && /^P\d{4}$/.test(code));
  if (!prismaCode && !nodes.some(value => /^(?:PrismaClient|DriverAdapterError)/.test(String(value.name || '')))) return undefined;
  const text = nodes.flatMap(value => ['message', 'originalMessage', 'code', 'originalCode', 'kind', 'errno']
    .map(key => typeof value[key] === 'string' || typeof value[key] === 'number' ? String(value[key]).slice(0, 12000) : '')).join(' ');
  const checks: Array<[RegExp, string]> = [
    [/ENOTFOUND|EAI_AGAIN|getaddrinfo.*(?:failed|not found)/i, 'DATABASE_DNS_UNRESOLVED'],
    [/AuthenticationFailed|DatabaseAccessDenied|P1000|\b104[45]\b|access denied/i, 'DATABASE_AUTH_REJECTED'],
    [/DatabaseDoesNotExist|P1003|\b1049\b/i, 'DATABASE_NOT_FOUND'],
    [/TableDoesNotExist|ColumnNotFound|P202[12]|\b(?:1146|1054)\b/i, 'DATABASE_SCHEMA_MISMATCH'],
    [/ECONNREFUSED/i, 'DATABASE_CONNECTION_REFUSED'],
    [/CERT_|certificate|TLS.*(?:fail|error)|SSL.*(?:fail|error)/i, 'DATABASE_TLS_ERROR'],
    [/TooManyConnections|\b(?:1040|1203)\b/i, 'DATABASE_CONNECTION_LIMIT'],
    [/pool timeout|P2024|failed to retrieve a connection from pool/i, 'DATABASE_POOL_TIMEOUT'],
    [/ETIMEDOUT|connect.*timed out|connection timeout|P100[12]/i, 'DATABASE_CONNECTION_TIMEOUT'],
  ];
  const reason = checks.find(([pattern]) => pattern.test(text))?.[1] || (prismaCode === 'P2010' ? 'DATABASE_QUERY_FAILED' : 'DATABASE_UNAVAILABLE');
  return { version: 1, component: 'database', reason, ...(prismaCode ? { prismaCode } : {}) };
}
