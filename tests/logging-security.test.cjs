require('reflect-metadata');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { logError, safeErrorMetadata } = require('../src/utilities/safe-logger.utility');
const { graphConfig, WHATSAPP_CONFIGURATION_ERRORS } = require('../src/utilities/whatsapp-inbox.utility');
const { config } = require('../src/config/config');
const { ResponseUtil } = require('../src/utilities/response.utility');

function files(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? files(path.join(directory, entry.name)) : /\.(ts|tsx|js|jsx)$/.test(entry.name) ? [path.join(directory, entry.name)] : []);
}

test('only reviewed frontend diagnostic helpers may call console.error; raw application logging stays prohibited', () => {
  const diagnosticFiles = new Set(['adminDiagnostics.ts', 'serviceDiagnostics.ts'].map(name => path.resolve(__dirname, '../../fe/src/utils', name)));
  for (const root of [path.resolve(__dirname, '../src'), path.resolve(__dirname, '../../fe/src')]) {
    for (const file of files(root)) {
      const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
      function visit(node) {
        if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && node.expression.getText(source) === 'console') {
          assert.ok(diagnosticFiles.has(file) && ts.isPropertyAccessExpression(node) && node.name.text === 'error', file);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
});

test('server error logging never serializes credentials, messages, stack traces or customer data', () => {
  const secret = 'private-token-do-not-log';
  const error = Object.assign(new Error(secret), { name: 'AxiosError', code: 'ERR_BAD_REQUEST',
    response: { status: 400, data: { error: { code: 190, message: secret } } },
    config: { headers: { Authorization: `Bearer ${secret}` }, data: { email: 'private@example.invalid', password: secret } } });
  let output = ''; const original = process.stderr.write;
  process.stderr.write = chunk => { output += String(chunk); return true; };
  try { logError('Provider operation failed', error); } finally { process.stderr.write = original; }
  const parsed = JSON.parse(output);
  assert.deepEqual(parsed.errors, [{ name: 'AxiosError', code: 'ERR_BAD_REQUEST', status: 400 }]);
  for (const forbidden of [secret, 'Authorization', 'private@example.invalid', 'stack', 'password', 'config']) assert.ok(!output.includes(forbidden));
  assert.deepEqual(safeErrorMetadata(secret), {});
  assert.deepEqual(safeErrorMetadata({ code: secret, name: secret, message: secret }), {});
});

test('token persistence still works without invoking browser console methods', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../fe/src/utils/tokenManager.ts'), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const values = new Map(), exports = {};
  vm.runInNewContext(js, { exports, console: new Proxy({}, { get() { throw new Error('Browser console must not be used'); } }),
    localStorage: { setItem: (key, value) => values.set(key, value), getItem: key => values.get(key) ?? null, removeItem: key => values.delete(key) },
    atob: value => Buffer.from(value, 'base64').toString('utf8') });
  exports.tokenManager.setTokens('private-access-token', 'private-refresh-token');
  assert.equal(values.get('accessToken'), 'private-access-token');
  assert.equal(values.get('refreshToken'), 'private-refresh-token');
});

test('Cloud API configuration failures have specific codes without exposing environment values', () => {
  const original = { ...config.whatsapp };
  const valid = { provider: 'meta', apiUrl: 'https://graph.facebook.com/v26.0/123/messages', apiKey: 'private-provider-token', phoneNumberId: '123' };
  try {
    for (const [change, code] of [[{ apiUrl: '' }, 'WHATSAPP_API_URL_INVALID'],
      [{ apiUrl: 'https://graph.facebook.com/v26.0/123/messages?access_token=private-provider-token' }, 'WHATSAPP_API_URL_INVALID'],
      [{ apiKey: '' }, 'WHATSAPP_API_KEY_MISSING'], [{ provider: 'twilio' }, 'WHATSAPP_PROVIDER_INVALID'],
      [{ phoneNumberId: '999' }, 'WHATSAPP_PHONE_ID_MISMATCH']]) {
      Object.assign(config.whatsapp, valid, change);
      assert.throws(graphConfig, error => error.statusCode === 503 && error.code === code && !error.message.includes('private-provider-token'));
      assert.ok(WHATSAPP_CONFIGURATION_ERRORS[code]);
    }
    Object.assign(config.whatsapp, valid); assert.equal(graphConfig().phoneId, '123');
  } finally { Object.assign(config.whatsapp, original); }
});

test('unclassified service unavailability uses a stable code and never echoes internal details', () => {
  let status, body; const response = { status(value) { status = value; return this; }, json(value) { body = value; return this; } };
  const original = process.stderr.write; process.stderr.write = () => true;
  try { ResponseUtil.error(response, 'private-provider-token', 503, new Error('private-provider-token')); }
  finally { process.stderr.write = original; }
  assert.equal(status, 503); assert.equal(body.error.code, 'SERVICE_UNAVAILABLE');
  assert.ok(!JSON.stringify(body).includes('private-provider-token'));
});
