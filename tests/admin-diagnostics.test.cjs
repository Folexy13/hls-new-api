require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { adminDiagnostic } = require('../src/utilities/admin-diagnostics.utility');

test('Cloudinary 400 diagnostics distinguish actionable reasons without forwarding sensitive provider text', () => {
  for (const [message, code] of [
    ['Invalid cloud_name PRIVATE_CLOUD', 'CLOUDINARY_INVALID_CLOUD_NAME'],
    ['Unknown API key PRIVATE_KEY', 'CLOUDINARY_INVALID_API_KEY'],
    ["Invalid Signature PRIVATE_SIGNATURE. String to sign: public_id=PRIVATE_ID", 'CLOUDINARY_INVALID_SIGNATURE'],
    ['Stale request timestamp=PRIVATE_TIMESTAMP', 'CLOUDINARY_TIMESTAMP_REJECTED'],
    ['File size too large. Got 15000000. Maximum is 10000000.', 'CLOUDINARY_FILE_TOO_LARGE'],
    ['Storage quota exceeded PRIVATE_ACCOUNT', 'CLOUDINARY_QUOTA_EXCEEDED'],
    ['Upload preset PRIVATE_PRESET not found', 'CLOUDINARY_PRESET_REJECTED'],
    ['Authenticated delivery type not allowed PRIVATE_ACCOUNT', 'CLOUDINARY_ACCESS_TYPE_BLOCKED'],
    ['Unsupported file format PRIVATE_FILENAME', 'CLOUDINARY_FORMAT_BLOCKED'],
    ['Invalid public_id PRIVATE_ID', 'CLOUDINARY_PUBLIC_ID_REJECTED'],
    ['File /tmp/PRIVATE_PATH does not exist', 'CLOUDINARY_FILE_MISSING'],
    ['Account PRIVATE_ACCOUNT is disabled', 'CLOUDINARY_ACCOUNT_DISABLED'],
    ['Upload options were rejected by this account https://secret.invalid', 'CLOUDINARY_UPLOAD_REJECTED'],
  ]) {
    const diagnostic = adminDiagnostic({ http_code: 400, message }, 'storage_upload');
    assert.equal(diagnostic.code, code);
    assert.equal(diagnostic.stage, 'storage_upload');
    assert.equal(diagnostic.httpStatus, 400);
    assert.doesNotMatch(JSON.stringify(diagnostic), /PRIVATE_|secret\.invalid|String to sign/);
  }
});

test('unclassified Cloudinary rejections retain an explanation while redacting credentials and request context', () => {
  const { config } = require('../src/config/config');
  const previous = { ...config.cloudinary };
  Object.assign(config.cloudinary, { cloudName: 'private-cloud', apiKey: '123456789012345', apiSecret: 'super-secret-value' });
  try {
    const result = adminDiagnostic({ http_code: 400, message: 'This upload option is not available. private-cloud 123456789012345 super-secret-value https://private.invalid/path /tmp/private-file Bearer abc123 signature=abcdef user@example.com "private value"' }, 'storage_upload');
    assert.equal(result.diagnosticVersion, 2);
    assert.match(result.providerMessage, /This upload option is not available/);
    assert.doesNotMatch(result.providerMessage, /private-cloud|123456789012345|super-secret-value|https:|\/tmp\/|abc123|abcdef|user@example.com|private value/);
    assert.equal(adminDiagnostic(new Error('Do not expose arbitrary backend errors'), 'storage_upload').providerMessage, undefined);
    assert.equal(adminDiagnostic({ http_code: 400, message: 'Rejected request. String to sign: public_id=secret' }, 'storage_upload').providerMessage.includes('public_id'), false);
  } finally { Object.assign(config.cloudinary, previous); }
});

test('non-Cloudinary exception messages are not classified as Cloudinary responses', () => {
  const diagnostic = adminDiagnostic(new Error('Invalid Signature PRIVATE_VALUE'), 'storage_upload');
  assert.equal(diagnostic.code, 'UNCLASSIFIED_ERROR');
  assert.doesNotMatch(JSON.stringify(diagnostic), /PRIVATE_VALUE/);
});
