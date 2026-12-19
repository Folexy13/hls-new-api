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
const axios = require('axios').default;
const { v2: cloudinary } = require('cloudinary');
const { CloudinaryService } = require('../src/utilities/cloudinary.utility');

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

test('legacy S3 attachments retain download, signed access and deletion; no new S3 writes', async () => {
  const previous = config.whatsapp.mediaBucket;
  config.whatsapp.mediaBucket = 'shared-upload-test';
  const media = new WhatsAppMediaService(), calls = [], bytes = Buffer.from('test document');
  // No real S3 requests or credentials are used.
  media.s3 = new S3Client({ region: 'eu-north-1', credentials: { accessKeyId: 'test-only', secretAccessKey: 'test-only' } });
  media.s3.send = async command => {
    calls.push({ type: command.constructor.name, input: command.input });
    assert.equal(command.input.Bucket, 'shared-upload-test');
    if (command.constructor.name === 'GetObjectCommand') return { Body: Readable.from(bytes) };
    if (command.constructor.name === 'DeleteObjectCommand') return {};
    throw new Error('Unexpected privacy check or S3 command');
  };
  const directory = await mkdtemp(join(tmpdir(), 'hls-shared-storage-'));
  try {
    const source = join(directory, 'source.txt'), target = join(directory, 'download.txt');
    await writeFile(source, bytes);
    await media.fetch('whatsapp/pending/test-id', target);
    assert.deepEqual(await readFile(target), bytes);
    const url = new URL(await media.access('whatsapp/pending/test-id', 'document.txt', 'text/plain', false));
    assert.ok(url.hostname.startsWith('shared-upload-test.s3.'));
    assert.equal(url.searchParams.get('X-Amz-Expires'), '60');
    assert.ok(url.searchParams.get('response-content-disposition').startsWith('attachment;'));
    await media.remove('whatsapp/pending/test-id');
    assert.deepEqual(calls.map(call => call.type), ['GetObjectCommand', 'DeleteObjectCommand']);
  } finally {
    config.whatsapp.mediaBucket = previous; media.s3.destroy();
    await rm(directory, { recursive: true, force: true });
  }
});

test('missing Cloudinary configuration fails clearly without requiring an AWS bucket', async () => {
  const media = new WhatsAppMediaService();
  media.cloud = { isConfigured: () => false };
  try { await assert.rejects(media.put('whatsapp/pending/test-id', 'not-opened', 'image/png'), { code: 'CLOUDINARY_NOT_CONFIGURED' }); }
  finally { media.s3.destroy(); }
});

test('new attachments of every kind use Cloudinary references and preserve source bytes', async () => {
  const media = new WhatsAppMediaService(), bytes = Buffer.from('unchanged original attachment'), calls = [];
  const get = axios.get;
  media.s3.send = async () => { throw Error('New media must not use AWS'); };
  media.cloud = {
    isConfigured: () => true,
    uploadOriginal: async (file, id) => { assert.deepEqual(await readFile(file), bytes); calls.push(['upload', id]); return id; },
    originalDownloadUrl: (id, inline = true) => { calls.push(['access', id, inline]); return 'https://api.cloudinary.com/v1_1/test/raw/download'; },
    deleteOriginal: async id => { calls.push(['delete', id]); },
  };
  axios.get = async (url, options) => { assert.equal(new URL(url).hostname, 'api.cloudinary.com'); assert.equal(options.maxRedirects, 0); return { data: Readable.from(bytes) }; };
  const directory = await mkdtemp(join(tmpdir(), 'hls-cloudinary-storage-'));
  try {
    const source = join(directory, 'source'); await writeFile(source, bytes);
    for (const [mime, extension] of [['image/jpeg', 'jpg'], ['video/mp4', 'mp4'], ['audio/ogg', 'ogg'], ['application/pdf', 'pdf'], ['image/webp', 'webp'], ['audio/webm;codecs=opus', 'webm']]) {
      const key = await media.put('whatsapp/validated/test', source, mime);
      assert.equal(key, `cloudinary:whatsapp/validated/test.${extension}`);
      const target = join(directory, `download.${extension}`);
      await media.fetch(key, target); assert.deepEqual(await readFile(target), bytes);
      await media.access(key, 'display-name', mime, false);
      await media.remove(key);
      assert.ok(calls.some(call => call[0] === 'delete' && call[1] === key.slice(11)));
    }
  } finally { axios.get = get; media.s3.destroy(); await rm(directory, { recursive: true, force: true }); }
});

test('generic MIME uploads detect PNG/PDF extensions and never use the blocked bin fallback', async () => {
  const media = new WhatsAppMediaService(), uploads = [];
  media.cloud = { isConfigured: () => true, uploadOriginal: async (_path, id) => { uploads.push(id); return id; } };
  const directory = await mkdtemp(join(tmpdir(), 'hls-cloudinary-extension-'));
  try {
    const png = join(directory, 'image'), pdf = join(directory, 'document'), text = join(directory, 'text');
    await writeFile(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/V1sAAAAASUVORK5CYII=', 'base64'));
    await writeFile(pdf, '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF');
    await writeFile(text, 'Plain text content long enough for format detection.');
    assert.equal(await media.put('whatsapp/pending/image', png, 'application/octet-stream', 'image.bin'), 'cloudinary:whatsapp/pending/image.png');
    assert.equal(await media.put('whatsapp/pending/document', pdf, 'application/octet-stream', 'document.bin'), 'cloudinary:whatsapp/pending/document.pdf');
    assert.equal(await media.put('whatsapp/pending/text', text, 'application/octet-stream', 'document.txt'), 'cloudinary:whatsapp/pending/text.txt');
    await assert.rejects(media.put('whatsapp/pending/unknown', text, 'application/octet-stream', 'unknown.bin'), /Unsupported attachment format/);
    assert.equal(uploads.length, 3);
    assert.ok(uploads.every(id => !id.endsWith('.bin')));
  } finally { media.s3.destroy(); await rm(directory, { recursive: true, force: true }); }
});

test('Cloudinary original helpers avoid image transformations and sign expiring raw downloads', async () => {
  const service = new CloudinaryService(), calls = [], upload = cloudinary.uploader.upload, destroy = cloudinary.uploader.destroy;
  const previous = { ...config.cloudinary }, sdkConfig = { ...cloudinary.config() };
  Object.assign(config.cloudinary, { cloudName: 'test-only', apiKey: 'test-only', apiSecret: 'test-only' });
  cloudinary.config({ cloud_name: 'test-only', api_key: 'test-only', api_secret: 'test-only' });
  cloudinary.uploader.upload = async (file, options) => { calls.push(options); return { public_id: options.public_id }; };
  cloudinary.uploader.destroy = async (id, options) => { calls.push(options); return { result: 'ok' }; };
  try {
    assert.equal(service.isConfigured(), true);
    assert.equal(await service.uploadOriginal('test-path', 'whatsapp/test.pdf'), 'whatsapp/test.pdf');
    assert.equal(calls[0].resource_type, 'raw'); assert.equal(calls[0].type, 'authenticated');
    assert.equal(calls[0].transformation, undefined);
    const url = new URL(service.originalDownloadUrl('whatsapp/test.pdf', false));
    assert.match(url.pathname, /\/raw\/download$/);
    assert.equal(url.searchParams.get('type'), 'authenticated');
    assert.equal(url.searchParams.get('public_id'), 'whatsapp/test.pdf');
    assert.ok(Number(url.searchParams.get('expires_at')) <= Math.floor(Date.now() / 1000) + 60);
    assert.ok(url.searchParams.get('signature'));
    await service.deleteOriginal('whatsapp/test.pdf');
    assert.equal(calls[1].resource_type, 'raw'); assert.equal(calls[1].type, 'authenticated');
  } finally { cloudinary.uploader.upload = upload; cloudinary.uploader.destroy = destroy; Object.assign(config.cloudinary, previous); cloudinary.config(sdkConfig); }
});
