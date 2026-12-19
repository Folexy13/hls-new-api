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
    ['An unknown rejection with PRIVATE_INFO https://secret.invalid', 'CLOUDINARY_UPLOAD_REJECTED'],
  ]) {
    const diagnostic = adminDiagnostic({ http_code: 400, message }, 'storage_upload');
    assert.equal(diagnostic.code, code);
    assert.equal(diagnostic.stage, 'storage_upload');
    assert.equal(diagnostic.httpStatus, 400);
    assert.doesNotMatch(JSON.stringify(diagnostic), /PRIVATE_|secret\.invalid|String to sign/);
  }
});

test('non-Cloudinary exception messages are not classified as Cloudinary responses', () => {
  const diagnostic = adminDiagnostic(new Error('Invalid Signature PRIVATE_VALUE'), 'storage_upload');
  assert.equal(diagnostic.code, 'UNCLASSIFIED_ERROR');
  assert.doesNotMatch(JSON.stringify(diagnostic), /PRIVATE_VALUE/);
});
