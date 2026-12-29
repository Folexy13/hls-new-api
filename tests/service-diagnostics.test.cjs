require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { serviceDiagnostic } = require('../src/utilities/service-diagnostics.utility');
const { ResponseUtil } = require('../src/utilities/response.utility');

test('database diagnostics distinguish shared failure causes without echoing SQL or credentials', () => {
  for (const [cause, reason] of [
    ['pool timeout getaddrinfo ENOTFOUND private-host', 'DATABASE_DNS_UNRESOLVED'],
    ['AuthenticationFailed 1045 private-user', 'DATABASE_AUTH_REJECTED'],
    ['DatabaseDoesNotExist private-db', 'DATABASE_NOT_FOUND'],
    ['TableDoesNotExist 1146 private-table', 'DATABASE_SCHEMA_MISMATCH'],
    ['ECONNREFUSED private-host', 'DATABASE_CONNECTION_REFUSED'],
    ['CERT_HAS_EXPIRED private-certificate', 'DATABASE_TLS_ERROR'],
    ['TooManyConnections 1040', 'DATABASE_CONNECTION_LIMIT'],
    ['pool timeout: active=5', 'DATABASE_POOL_TIMEOUT'],
    ['ETIMEDOUT private-host', 'DATABASE_CONNECTION_TIMEOUT'],
  ]) {
    const error = { name: 'PrismaClientKnownRequestError', code: 'P2010', message: 'SELECT secret FROM private-table',
      meta: { driverAdapterError: { cause: { originalMessage: cause, originalCode: '45028' } } } };
    const result = serviceDiagnostic(error);
    assert.equal(result.reason, reason); assert.equal(result.prismaCode, 'P2010');
    assert.doesNotMatch(JSON.stringify(result), /private-|SELECT|secret/);
  }
});

test('only database-related 5xx responses receive a safe diagnostic; login errors retain their normal handling', () => {
  let body, status;
  const res = { status(value) { status = value; return this; }, json(value) { body = value; return this; } };
  const write = process.stderr.write; process.stderr.write = () => true;
  try {
    ResponseUtil.error(res, 'Login failed', 500, { code: 'P2010', meta: { driverAdapterError: { cause: { originalMessage: 'getaddrinfo ENOTFOUND private-host' } } } });
    assert.equal(status, 500); assert.equal(body.diagnostic.reason, 'DATABASE_DNS_UNRESOLVED');
    assert.doesNotMatch(JSON.stringify(body), /private-host/);
    ResponseUtil.error(res, 'Invalid email or password', 401);
    assert.equal(body.diagnostic, undefined);
    ResponseUtil.error(res, 'Failure', 500, new Error('SECRET_TOKEN'));
    assert.equal(body.diagnostic, undefined); assert.doesNotMatch(JSON.stringify(body), /SECRET_TOKEN/);
  } finally { process.stderr.write = write; }
});
