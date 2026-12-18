require('reflect-metadata');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, writeFile, readFile, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { Readable } = require('node:stream');
const { execFileSync } = require('node:child_process');
const { S3Client } = require('@aws-sdk/client-s3');
const { WhatsAppMediaService } = require('../src/services/whatsapp-media.service');
const { config } = require('../src/config/config');

test('existing AWS_S3_BUCKET takes precedence over stale WhatsApp-only configuration', () => {
  for (const [shared, previous, expected] of [
    ['existing-upload-bucket', 'old-whatsapp-bucket', 'existing-upload-bucket'],
    [' existing-upload-bucket ', '', 'existing-upload-bucket'],
    ['', 'legacy-media-bucket', 'legacy-media-bucket'],
    ['', '', ''],
  ]) {
    const output = execFileSync(process.execPath, ['-e',
      "require('ts-node/register/transpile-only'); process.stdout.write(require('./src/config/config').config.whatsapp.mediaBucket);"], {
      cwd: join(__dirname, '..'), encoding: 'utf8', timeout: 30000,
      env: { ...process.env, AWS_S3_BUCKET: shared, WHATSAPP_MEDIA_BUCKET: previous },
    });
    assert.equal(output, expected);
  }
});

test('shared bucket supports upload, download, signed access and deletion without privacy probes', async () => {
  const previous = config.whatsapp.mediaBucket;
  config.whatsapp.mediaBucket = 'shared-upload-test';
  const media = new WhatsAppMediaService(), calls = [], bytes = Buffer.from('test document');
  // No real S3 requests or credentials are used.
  media.s3 = new S3Client({ region: 'eu-north-1', credentials: { accessKeyId: 'test-only', secretAccessKey: 'test-only' } });
  media.s3.send = async command => {
    calls.push({ type: command.constructor.name, input: command.input });
    assert.equal(command.input.Bucket, 'shared-upload-test');
    if (command.constructor.name === 'PutObjectCommand') {
      const chunks = []; for await (const chunk of command.input.Body) chunks.push(chunk);
      assert.deepEqual(Buffer.concat(chunks), bytes);
      assert.equal(command.input.ACL, undefined);
      assert.equal(command.input.ServerSideEncryption, undefined);
      return {};
    }
    if (command.constructor.name === 'GetObjectCommand') return { Body: Readable.from(bytes) };
    if (command.constructor.name === 'DeleteObjectCommand') return {};
    throw new Error('Unexpected privacy check or S3 command');
  };
  const directory = await mkdtemp(join(tmpdir(), 'hls-shared-storage-'));
  try {
    const source = join(directory, 'source.txt'), target = join(directory, 'download.txt');
    await writeFile(source, bytes);
    await media.put('whatsapp/pending/test-id', source, 'text/plain');
    await media.fetch('whatsapp/pending/test-id', target);
    assert.deepEqual(await readFile(target), bytes);
    const url = new URL(await media.access('whatsapp/pending/test-id', 'document.txt', 'text/plain', false));
    assert.ok(url.hostname.startsWith('shared-upload-test.s3.'));
    assert.equal(url.searchParams.get('X-Amz-Expires'), '60');
    assert.ok(url.searchParams.get('response-content-disposition').startsWith('attachment;'));
    await media.remove('whatsapp/pending/test-id');
    assert.deepEqual(calls.map(call => call.type), ['PutObjectCommand', 'GetObjectCommand', 'DeleteObjectCommand']);
    assert.equal(calls[0].input.ContentLength, bytes.length);
  } finally {
    config.whatsapp.mediaBucket = previous; media.s3.destroy();
    await rm(directory, { recursive: true, force: true });
  }
});

test('missing bucket still fails clearly rather than attempting an upload to a placeholder', async () => {
  const previous = config.whatsapp.mediaBucket; config.whatsapp.mediaBucket = '';
  const media = new WhatsAppMediaService();
  try { await assert.rejects(media.put('whatsapp/pending/test-id', 'not-opened', 'image/png'), /Configure AWS_S3_BUCKET/); }
  finally { config.whatsapp.mediaBucket = previous; media.s3.destroy(); }
});
