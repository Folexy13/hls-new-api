require('reflect-metadata');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const express = require('express');
const jwt = require('jsonwebtoken');
const sharp = require('sharp');
const axios = require('axios').default;
const { WhatsAppInboxService } = require('../src/services/whatsapp-inbox.service');
const { WhatsAppInboxWorker } = require('../src/services/whatsapp-inbox-worker.service');
const { WhatsAppMediaService, RejectedMedia } = require('../src/services/whatsapp-media.service');
const { WhatsAppCloudService } = require('../src/services/whatsapp-cloud.service');
const { WhatsAppWebhookService } = require('../src/services/whatsapp-webhook.service');
const { AuthGuard } = require('../src/middlewares/auth.guard');
const { createAdminInboxRoutes } = require('../src/routes/admin-inbox.routes');
const { RegisterUserSchema } = require('../src/DTOs/auth.dto');
const { ReplySchema } = require('../src/DTOs/whatsapp-inbox.dto');
const { AuthService } = require('../src/services/auth.service');
const { graphConfig, withinWindow, recordAutomatedMessage } = require('../src/utilities/whatsapp-inbox.utility');
const { config } = require('../src/config/config');
const { mediaExecutable } = require('../src/utilities/whatsapp-media-executable.utility');

Object.assign(config.whatsapp, { provider: 'meta', apiUrl: 'https://graph.facebook.com/v26.0/123/messages', apiKey: 'test-token', phoneNumberId: '123', businessAccountId: '456' });
config.jwtSecret = 'test-inbox-secret';
axios.post = async () => { throw new Error('Unexpected provider request'); };
axios.get = async () => { throw new Error('Unexpected provider request'); };

function matches(row, where = {}) {
  if (where.AND && !where.AND.every(item => matches(row, item))) return false;
  if (where.OR && !where.OR.some(item => matches(row, item))) return false;
  for (const [key, expected] of Object.entries(where)) {
    if (['AND', 'OR'].includes(key)) continue;
    if (key === 'businessPhoneId_waId') { if (!matches(row, expected)) return false; continue; }
    const actual = row[key];
    if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
      if ('in' in expected && !expected.in.includes(actual)) return false;
      if ('not' in expected && actual === expected.not) return false;
      if ('lt' in expected && !(actual != null && actual < expected.lt)) return false;
      if ('lte' in expected && !(actual != null && actual <= expected.lte)) return false;
      if ('gt' in expected && !(actual > expected.gt)) return false;
      if ('gte' in expected && !(actual >= expected.gte)) return false;
    } else if (actual !== expected) return false;
  }
  return true;
}

function harness() {
  const state = { users: [{ id: 1, role: 'admin', firstName: 'Test', lastName: 'Admin' }, { id: 2, role: 'benfek', phone: '2349000000000' }],
    conversations: [{ id: 1, businessPhoneId: '123', waId: '2349000000000', status: 'open', version: 1, lastReadMessageId: 0, lastInboundAt: new Date(), lastMessageAt: new Date() }],
    messages: [], attachments: [], audits: [], deliveries: [] };
  const db = {};
  const defaults = name => name === 'messages' ? { source: 'admin', status: 'queued', attemptCount: 0, nextAttemptAt: new Date(0), providerMessageId: null, requestStartedAt: null }
    : name === 'attachments' ? { status: 'pending', attemptCount: 0, nextAttemptAt: new Date(0), messageId: null }
    : name === 'conversations' ? { status: 'open', version: 1, lastReadMessageId: 0, lastMessageAt: new Date(), lastInboundAt: null } : {};
  const decorate = (name, row, include) => {
    if (!row) return null;
    const value = structuredClone(row);
    if (name === 'messages' && include?.attachments) value.attachments = structuredClone(state.attachments.filter(file => file.messageId === row.id));
    if (name === 'attachments' && include?.message) value.message = structuredClone(state.messages.find(message => message.id === row.messageId));
    return value;
  };
  const update = (row, data) => { for (const [key, value] of Object.entries(data)) if (value !== undefined)
    row[key] = value && typeof value === 'object' && 'increment' in value ? row[key] + value.increment : value; return row; };
  for (const [model, name] of Object.entries({ user: 'users', whatsAppConversation: 'conversations', whatsAppMessage: 'messages', whatsAppAttachment: 'attachments', whatsAppAudit: 'audits', whatsAppDelivery: 'deliveries' })) {
    db[model] = {
      findUnique: async ({ where, include }) => decorate(name, state[name].find(row => matches(row, where)), include),
      findFirst: async ({ where, include }) => decorate(name, state[name].find(row => matches(row, where)), include),
      findMany: async ({ where, include, take = 1000, skip = 0 } = {}) => state[name].filter(row => matches(row, where)).slice(skip, skip + take).map(row => decorate(name, row, include)),
      count: async ({ where }) => state[name].filter(row => matches(row, where)).length,
      create: async ({ data, include }) => {
        if (name === 'messages' && state.messages.some(row => (data.providerMessageId && row.providerMessageId === data.providerMessageId) || (data.requestId && row.requestId === data.requestId))) throw Object.assign(new Error('Duplicate'), { code: 'P2002' });
        const row = { id: state[name].length + 1, createdAt: new Date(), ...defaults(name), ...structuredClone(data) }; state[name].push(row); return decorate(name, row, include);
      },
      upsert: async ({ where, create, update: data }) => { const row = state[name].find(row => matches(row, where)); return row ? decorate(name, update(row, data)) : db[model].create({ data: create }); },
      update: async ({ where, data }) => { const row = state[name].find(row => matches(row, where)); if (!row) throw new Error('Not found'); return decorate(name, update(row, data)); },
      updateMany: async ({ where, data }) => { const rows = state[name].filter(row => matches(row, where)); rows.forEach(row => update(row, data)); return { count: rows.length }; },
      deleteMany: async ({ where }) => { const before = state[name].length; state[name] = state[name].filter(row => !matches(row, where)); return { count: before - state[name].length }; },
    };
  }
  db.$transaction = async action => { const before = structuredClone(state); try { return await action(db); } catch (error) { Object.assign(state, before); throw error; } };
  const calls = [];
  const cloud = { templates: async () => [{ name: 'test_template', language: 'en', status: 'APPROVED', components: [
    { type: 'BODY', text: 'Hello {{1}}' }, { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Open', url: 'https://example.invalid/{{1}}' }] },
  ] }], upload: async () => 'media-outbound', download: async () => ({ data: {} }), send: async payload => { calls.push(payload); return 'wamid.outbound'; } };
  const media = { isConfigured: () => true, temp: async () => ({ path: 'test-only', cleanup: async () => {} }), put: async key => `cloudinary:${key}.bin`, fetch: async () => {}, remove: async () => {}, toFile: async () => {},
    validate: async () => ({ path: 'clean-file', filename: 'test.png', mimeType: 'image/png', byteSize: 100, sha256: '0'.repeat(64) }), access: async () => 'https://private.example.invalid/signed' };
  const inbox = new WhatsAppInboxService(db, cloud, media), worker = new WhatsAppInboxWorker(inbox);
  return { db, state, cloud, media, inbox, worker, calls };
}

test('only a current stored admin can access the API, and public signup cannot provision one', async () => {
  const h = harness(); await h.inbox.authorize(1);
  for (const role of ['benfek', 'principal', 'pharmacy', 'wholesaler', 'researcher']) {
    h.state.users[0].role = role; await assert.rejects(h.inbox.authorize(1), /Admin access/);
  }
  h.state.users = []; await assert.rejects(h.inbox.authorize(1), /Admin access/);
  assert.equal(RegisterUserSchema.safeParse({ email: 'test@example.com', password: 'TestPassword123!', firstName: 'Test', lastName: 'Admin', role: 'admin' }).success, false);
  await assert.rejects(new AuthService({}, {}, {}, {}, {}, {}).register({ role: 'admin' }), /cannot be registered/);
});

test('inbox router requires authentication and database authorization on every route', async () => {
  const h = harness(), guard = new AuthGuard();
  const app = express(); app.use(express.json());
  app.use('/api', createAdminInboxRoutes({ get: type => type === AuthGuard ? guard : h.inbox }));
  app.use((error, req, res, next) => res.status(error.statusCode || 500).json({ message: error.message }));
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api`;
    assert.equal((await fetch(base + '/access')).status, 401);
    const token = jwt.sign({ userId: 1, role: 'admin' }, config.jwtSecret);
    const headers = { Authorization: `Bearer ${token}` };
    assert.equal((await fetch(base + '/access', { headers })).status, 200);
    h.state.users[0].role = 'researcher';
    for (const path of ['/access', '/templates', '/admins', '/conversations', '/attachments/test/access', '/conversations/1/messages'])
      assert.equal((await fetch(base + path, { headers })).status, 403, path);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('only authenticated admins receive safe actionable inbox configuration errors', async () => {
  const h = harness(), guard = new AuthGuard(), previous = config.whatsapp.provider;
  const app = express(); app.use(express.json());
  app.use('/api', createAdminInboxRoutes({ get: type => type === AuthGuard ? guard : h.inbox }));
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  try {
    config.whatsapp.provider = 'twilio';
    const url = `http://127.0.0.1:${server.address().port}/api/conversations`;
    const denied = await fetch(url); assert.equal(denied.status, 401);
    assert.ok(!JSON.stringify(await denied.json()).includes('WHATSAPP_PROVIDER'));
    const token = jwt.sign({ userId: 1, role: 'admin' }, config.jwtSecret);
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const body = await response.json(); assert.equal(response.status, 503);
    assert.equal(body.error.code, 'WHATSAPP_PROVIDER_INVALID'); assert.match(body.message, /WHATSAPP_PROVIDER/);
    assert.ok(!JSON.stringify(body).includes(config.whatsapp.apiKey));
  } finally { config.whatsapp.provider = previous; await new Promise(resolve => server.close(resolve)); }
});

test('signed webhook ingestion persists every supported media type, contacts, locations and unsupported placeholders without duplicates', async () => {
  const h = harness();
  const messages = ['image', 'video', 'audio', 'document', 'sticker', 'contacts', 'location', 'unknown', 'text', 'reaction', 'interactive'].map((type, index) => ({
    id: `wamid.${index}`, from: '2349000000000', timestamp: String(Math.floor(Date.now() / 1000)), type,
    ...(type === 'text' ? { text: { body: 'Hello' } } : {}),
    ...(['image', 'video', 'audio', 'document', 'sticker'].includes(type) ? { [type]: { id: `media${index}`, mime_type: 'application/octet-stream', filename: 'test.file' } } : {}),
    ...(type === 'contacts' ? { contacts: [{ name: { formatted_name: 'Test' }, phones: [{ phone: '+2349000000000' }] }] } : {}),
    ...(type === 'location' ? { location: { latitude: 6, longitude: 3 } } : {}),
    ...(type === 'reaction' ? { reaction: { emoji: 'OK', message_id: 'wamid.0' } } : {}),
    ...(type === 'interactive' ? { interactive: { button_reply: { title: 'Continue' } } } : {}),
  }));
  const webhook = new WhatsAppWebhookService(h.db, h.inbox);
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '123' }, messages } }] }] };
  await webhook.process(payload); await webhook.process(payload);
  assert.equal(h.state.messages.length, 11); assert.equal(h.state.attachments.length, 5);
  assert.equal(h.state.conversations[0].userId, 2);
  assert.equal(h.state.messages.find(item => item.kind === 'unknown').text, 'Received unknown message');
  assert.equal(h.state.messages.find(item => item.kind === 'interactive').text, 'Continue');
  assert.equal(h.state.attachments.every(item => item.status === 'pending' && !item.storageKey), true);
  const current = h.state.conversations[0].lastInboundAt;
  await h.inbox.ingest({ metadata: { phone_number_id: '123' }, messages: [{ id: 'old-message', from: '2349000000000', type: 'text', timestamp: '1000', text: { body: 'Old message' } }] });
  assert.equal(h.state.conversations[0].lastInboundAt.getTime(), current.getTime());
  assert.equal(await h.inbox.ingest({ metadata: { phone_number_id: '999' }, messages }), 0);
});

test('plain replies require an open customer window; approved templates require exact fields and do not reopen it', async () => {
  const h = harness(); h.state.conversations[0].lastInboundAt = new Date(Date.now() - 25 * 3600000);
  assert.equal(withinWindow(h.state.conversations[0].lastInboundAt), false);
  await assert.rejects(h.inbox.enqueue(1, 1, { requestId: randomUUID(), kind: 'text', text: 'Hello' }), /24-hour/);
  await assert.rejects(h.inbox.enqueue(1, 1, { requestId: randomUUID(), kind: 'template', template: { name: 'test_template', language: 'en', bodyValues: [], buttonValues: {} } }), /variable count/);
  const message = await h.inbox.enqueue(1, 1, { requestId: randomUUID(), kind: 'template', template: { name: 'test_template', language: 'en', bodyValues: ['Test'], buttonValues: { 0: 'suffix' } } });
  await h.worker.processMessages();
  assert.equal(h.calls[0].template.components[1].parameters[0].text, 'suffix');
  assert.equal(h.state.messages[0].status, 'accepted'); assert.equal(h.state.messages[0].providerMessageId, 'wamid.outbound');
  assert.equal(withinWindow(h.state.conversations[0].lastInboundAt), false);
  assert.equal(message.kind, 'template');
});

test('reactions and unknown events alone never open the free-form window; BSUID senders remain addressable', async () => {
  const h = harness(); h.state.conversations[0].lastInboundAt = null;
  for (const type of ['reaction', 'unknown']) await h.inbox.ingest({ metadata: { phone_number_id: '123' }, messages: [{
    id: `new-${type}`, from: '2349000000000', timestamp: String(Math.floor(Date.now() / 1000)), type,
  }] });
  assert.equal(h.state.conversations[0].lastInboundAt, null);
  await h.inbox.ingest({ metadata: { phone_number_id: '123' }, messages: [{ id: 'bsuid-message', user_id: 'US.test-user', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Hello' } }] });
  const conversation = h.state.conversations.find(item => item.waId === 'US.test-user');
  assert.ok(conversation);
  const payload = await h.inbox.payload({ conversationId: conversation.id, senderId: 1, kind: 'text', payload: { text: 'Reply' } });
  assert.equal(payload.recipient, 'US.test-user'); assert.equal(payload.to, undefined);
});

test('reply request IDs deduplicate, cross-conversation quotes and unready/foreign attachments are rejected', async () => {
  const h = harness(), data = { requestId: randomUUID(), kind: 'text', text: 'Hello' };
  const first = await h.inbox.enqueue(1, 1, data); const second = await h.inbox.enqueue(1, 1, data);
  assert.equal(first.id, second.id); assert.equal(h.state.messages.length, 1);
  await assert.rejects(h.inbox.enqueue(1, 1, { ...data, text: 'Changed' }), /identifier/);
  h.state.messages.push({ id: 90, conversationId: 2, providerMessageId: 'foreign' });
  await assert.rejects(h.inbox.enqueue(1, 1, { requestId: randomUUID(), kind: 'text', text: 'Hello', replyToId: 90 }), /target/);
  const file = { id: randomUUID(), conversationId: 1, uploadedById: 1, kind: 'image', status: 'quarantined', messageId: null };
  h.state.attachments.push(file);
  await assert.rejects(h.inbox.enqueue(1, 1, { requestId: randomUUID(), kind: 'image', attachmentId: file.id }), /not ready/);
  file.status = 'ready'; file.uploadedById = 2;
  await assert.rejects(h.inbox.enqueue(1, 1, { requestId: randomUUID(), kind: 'image', attachmentId: file.id }), /not ready/);
});

test('all five outbound media types use uploaded media IDs, captions and voice flags correctly', async () => {
  for (const kind of ['image', 'video', 'audio', 'document', 'sticker']) {
    const h = harness(), file = { id: randomUUID(), conversationId: 1, uploadedById: 1, kind, filename: 'file', mimeType: `${kind}/test`, storageKey: 'private-key', status: 'ready', messageId: null, voice: kind === 'audio' };
    h.state.attachments.push(file);
    await h.inbox.enqueue(1, 1, { requestId: randomUUID(), kind, attachmentId: file.id, ...(['image', 'video', 'document'].includes(kind) ? { text: 'Caption' } : {}) });
    await h.worker.processMessages();
    assert.equal(h.calls[0][kind].id, 'media-outbound'); assert.equal(h.calls[0].type, kind);
    if (kind === 'audio') assert.equal(h.calls[0].audio.voice, true);
    if (['image', 'video', 'document'].includes(kind)) assert.equal(h.calls[0][kind].caption, 'Caption');
  }
});

test('media-header templates validate attachment kinds and support named body parameters', async () => {
  const h = harness();
  h.cloud.templates = async () => [{ name: 'document_notice', language: 'en', status: 'APPROVED', parameter_format: 'NAMED', components: [
    { type: 'HEADER', format: 'DOCUMENT' }, { type: 'BODY', text: 'Hello {{customer}}' },
  ] }];
  const data = { name: 'document_notice', language: 'en', bodyValues: ['Test'], headerValues: [], buttonValues: {} };
  await assert.rejects(h.inbox.templatePayload(data, { kind: 'image' }), /document/);
  const built = await h.inbox.templatePayload(data, { kind: 'document', filename: 'invoice.pdf', mediaId: 'media-id' });
  assert.equal(built.components[0].parameters[0].parameter_name, 'customer');
  assert.equal(built.components[1].parameters[0].document.id, 'media-id');
});

test('contacts and locations are validated and serialized without arbitrary provider fields', async () => {
  const h = harness();
  assert.equal(ReplySchema.safeParse({ requestId: randomUUID(), kind: 'location', location: { latitude: 999, longitude: 3 } }).success, false);
  assert.equal(ReplySchema.safeParse({ requestId: randomUUID(), kind: 'text', text: 'Hello', to: 'spoofed' }).success, false);
  await h.inbox.enqueue(1, 1, { requestId: randomUUID(), kind: 'location', location: { latitude: 6, longitude: 3, name: 'Office' } });
  await h.inbox.enqueue(1, 1, { requestId: randomUUID(), kind: 'contacts', contacts: [{ name: { formatted_name: 'Test Contact', first_name: 'Test' }, phones: [{ phone: '+2349000000001' }] }] });
  await h.worker.processMessages(); assert.equal(h.calls[0].location.latitude, 6); assert.equal(h.calls[1].contacts[0].name.first_name, 'Test');
});

test('worker rechecks admin role and reply window immediately before sending', async () => {
  for (const scenario of ['demoted', 'closed', 'resolved']) {
    const h = harness(); await h.inbox.enqueue(1, 1, { requestId: randomUUID(), kind: 'text', text: 'Hello' });
    if (scenario === 'demoted') h.state.users[0].role = 'researcher';
    if (scenario === 'closed') h.state.conversations[0].lastInboundAt = new Date(0);
    if (scenario === 'resolved') h.state.conversations[0].status = 'resolved';
    await h.worker.processMessages(); assert.equal(h.calls.length, 0); assert.equal(h.state.messages[0].status, 'failed');
  }
});

test('ambiguous sends are not retried automatically; explicit rejections and rate limits are distinct', async () => {
  for (const [httpStatus, expected] of [[undefined, 'uncertain'], [500, 'uncertain'], [400, 'failed'], [429, 'queued']]) {
    const h = harness(); await h.inbox.enqueue(1, 1, { requestId: randomUUID(), kind: 'text', text: 'Hello' });
    let attempts = 0;
    h.cloud.send = async () => { attempts++; throw Object.assign(new Error('Failure'), httpStatus ? { response: { status: httpStatus, data: { error: { code: 100, message: 'Rejected' } } } } : {}); };
    await h.worker.processMessages(); assert.equal(h.state.messages[0].status, expected); await h.worker.processMessages(); assert.equal(attempts, 1);
  }
});

test('expired send leases become uncertain only if a provider request may have started', async () => {
  const h = harness(); h.state.messages.push({ id: 1, status: 'processing', lockedAt: new Date(0), requestStartedAt: new Date(0) });
  await h.worker.processMessages(); assert.equal(h.state.messages[0].status, 'uncertain'); assert.equal(h.calls.length, 0);
});

test('overlapping worker ticks do not start a second message or attachment batch', async () => {
  for (const [method, batch] of [['processMessages', 'messageBatch'], ['processAttachments', 'attachmentBatch']]) {
    const h = harness(); let calls = 0, release;
    h.worker[batch] = async () => { calls++; await new Promise(resolve => { release = resolve; }); };
    const first = h.worker[method]();
    await h.worker[method](); assert.equal(calls, 1);
    release(); await first;
    h.worker[batch] = async () => { calls++; };
    await h.worker[method](); assert.equal(calls, 2);
  }
});

test('later replies wait for earlier queued replies without consuming an attempt', async () => {
  const h = harness();
  h.state.messages.push({ id: 1, conversationId: 1, direction: 'outbound', status: 'queued', attemptCount: 0,
    nextAttemptAt: new Date(Date.now() + 60000) });
  h.state.messages.push({ id: 2, conversationId: 1, direction: 'outbound', status: 'queued', attemptCount: 0,
    nextAttemptAt: new Date(0) });
  await h.worker.processMessages();
  assert.equal(h.calls.length, 0); assert.equal(h.state.messages[1].status, 'queued');
  assert.equal(h.state.messages[1].attemptCount, 0);
  assert.ok(h.state.messages[1].nextAttemptAt > new Date());
});

test('incoming attachments stay unavailable through the inbox until format validation succeeds', async () => {
  for (const scenario of ['valid', 'invalid', 'processing unavailable']) {
    const h = harness(), id = randomUUID();
    h.state.attachments.push({ id, conversationId: 1, messageId: 20, mediaId: 'inbound-media', kind: 'image', filename: 'test.png', mimeType: 'image/png', status: 'pending', attemptCount: 0, nextAttemptAt: new Date(0) });
    await assert.rejects(h.inbox.attachment(1, id, true), /not available/);
    if (scenario === 'invalid') h.media.validate = async () => { throw new RejectedMedia('Invalid image'); };
    if (scenario === 'processing unavailable') h.media.validate = async () => { throw new Error('Unavailable decoder'); };
    await h.worker.processAttachments();
    assert.equal(h.state.attachments[0].status, scenario === 'valid' ? 'ready' : scenario === 'invalid' ? 'rejected' : 'pending');
    if (scenario === 'valid') { assert.equal((await h.inbox.attachment(1, id, true)).url, 'https://private.example.invalid/signed'); assert.equal(h.state.audits.at(-1).action, 'attachment_access'); }
    else await assert.rejects(h.inbox.attachment(1, id, true), /not available/);
  }
});

test('attachment failures retain safe stage diagnostics through the admin attachment endpoint', async () => {
  for (const stage of ['meta_download', 'storage_download', 'media_validation', 'storage_upload', 'temporary_storage']) {
    const h = harness(), id = randomUUID();
    h.state.attachments.push({ id, conversationId: 1, messageId: 20, mediaId: 'inbound-media',
      storageKey: stage === 'storage_download' ? 'test-source' : null,
      kind: 'image', filename: 'test.png', mimeType: 'image/png', status: 'pending', attemptCount: 0, nextAttemptAt: new Date(0) });
    const fail = async () => { throw Object.assign(new Error('SECRET https://private.invalid/?token=secret /private/server/path'), {
      name: 'AccessDenied', response: { status: 403, data: { error: { code: 190, message: 'SECRET' } } },
      config: { headers: { Authorization: 'Bearer SECRET' } },
    }); };
    if (stage === 'meta_download') h.cloud.download = fail;
    if (stage === 'storage_download') h.media.fetch = fail;
    if (stage === 'media_validation') h.media.validate = fail;
    if (stage === 'storage_upload') h.media.put = fail;
    if (stage === 'temporary_storage') h.media.temp = fail;
    await h.worker.processAttachments();
    const result = await h.inbox.attachment(1, id);
    const diagnostic = JSON.parse(result.error.split(' Diagnostic: ')[1]);
    assert.equal(diagnostic.stage, stage); assert.equal(diagnostic.code, 'AccessDenied');
    assert.equal(diagnostic.httpStatus, 403); assert.equal(diagnostic.providerCode, 190);
    assert.doesNotMatch(result.error, /SECRET|private\.invalid|server\/path|Authorization/);
    assert.equal(result.status, 'pending');
  }
});

test('upload failures expose only safe diagnostics and preserve the original storage failure', async () => {
  const h = harness();
  h.media.put = async () => { throw Object.assign(new Error('secret credentials'), { name: 'CredentialsProviderError' }); };
  await assert.rejects(h.inbox.upload(1, 1, { path: 'test', originalname: 'test.png', mimetype: 'image/png' }, { kind: 'image' }), error => {
    assert.equal(error.diagnostic.stage, 'storage_upload');
    assert.equal(error.diagnostic.code, 'CredentialsProviderError');
    assert.doesNotMatch(JSON.stringify(error), /secret credentials/); return true;
  });
});

test('admin upload HTTP failures include safe diagnostics without a debug environment flag', async () => {
  const h = harness(), guard = new AuthGuard(), app = express();
  h.media.put = async () => { throw Object.assign(new Error('Bearer SECRET https://private.invalid'), { name: 'AccessDenied' }); };
  app.use('/api', createAdminInboxRoutes({ get: type => type === AuthGuard ? guard : h.inbox }));
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/conversations/1/attachments`;
    const data = new FormData(); data.append('file', new Blob(['test']), 'test.png'); data.append('kind', 'image');
    const response = await fetch(base, { method: 'POST', body: data,
      headers: { Authorization: `Bearer ${jwt.sign({ userId: 1, role: 'admin' }, config.jwtSecret)}` } });
    const body = await response.json();
    assert.equal(response.status, 503); assert.equal(body.diagnostic.stage, 'storage_upload');
    assert.equal(body.diagnostic.code, 'AccessDenied');
    assert.doesNotMatch(JSON.stringify(body), /SECRET|private\.invalid/);
    const unauthenticated = await fetch(base, { method: 'POST' });
    assert.equal(unauthenticated.status, 401); assert.equal((await unauthenticated.json()).diagnostic, undefined);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('scanner-blocked attachments are retried without reviving format rejections; legacy queued uploads still process', async () => {
  const h = harness();
  for (const [index, status, error] of [
    [1, 'failed', 'Malware scanner unavailable; attachment remains quarantined'],
    [2, 'rejected', 'Attachment failed the malware scan'],
    [3, 'rejected', 'Invalid image'],
    [4, 'quarantined', null],
  ]) h.state.attachments.push({ id: `legacy-${index}`, conversationId: 1, messageId: 20,
    storageKey: `whatsapp/quarantine/legacy-${index}`, kind: 'image', filename: 'image.png', mimeType: 'image/png',
    status, error, attemptCount: index === 4 ? 0 : 3, nextAttemptAt: new Date(0) });
  await h.worker.processAttachments();
  assert.deepEqual(h.state.attachments.map(file => file.status), ['ready', 'ready', 'rejected', 'ready']);
  assert.equal(h.state.attachments[0].attemptCount, 1);
  assert.equal(h.state.attachments[0].storageKey, 'cloudinary:whatsapp/validated/legacy-1.bin');
});

test('uploaded documents use pending processing, not antivirus quarantine', async () => {
  const h = harness(), directory = await mkdtemp(join(tmpdir(), 'hls-upload-state-'));
  try {
    const file = join(directory, 'document.txt'); await writeFile(file, 'A document');
    const result = await h.inbox.upload(1, 1, { path: file, originalname: 'document.txt', mimetype: 'text/plain' }, { kind: 'document' });
    assert.equal(result.status, 'pending');
    assert.ok(h.state.attachments[0].storageKey.startsWith('cloudinary:whatsapp/pending/'));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('outgoing attachment lifecycle preserves Cloudinary references through processing and Meta submission', async () => {
  const h = harness(), directory = await mkdtemp(join(tmpdir(), 'hls-cloudinary-lifecycle-'));
  const fetched = [], removed = [];
  h.media.fetch = async key => { fetched.push(key); };
  h.media.remove = async key => { removed.push(key); };
  h.media.put = async (key, _path, mime, filename) => {
    assert.equal(mime, 'image/png');
    if (key.includes('/pending/')) assert.equal(filename, 'image.png');
    return `cloudinary:${key}.png`;
  };
  try {
    const path = join(directory, 'image.png'); await writeFile(path, 'test bytes');
    const uploaded = await h.inbox.upload(1, 1, { path, originalname: 'image.png', mimetype: 'image/png' }, { kind: 'image' });
    const pendingKey = h.state.attachments[0].storageKey;
    assert.match(pendingKey, /^cloudinary:whatsapp\/pending\//);
    await h.worker.processAttachments();
    const ready = h.state.attachments[0];
    assert.equal(ready.status, 'ready');
    assert.match(ready.storageKey, /^cloudinary:whatsapp\/validated\//);
    assert.ok(removed.includes(pendingKey));
    await h.inbox.enqueue(1, 1, { requestId: randomUUID(), kind: 'image', attachmentId: uploaded.id });
    await h.worker.processMessages();
    assert.equal(h.state.messages[0].status, 'accepted');
    assert.equal(h.calls[0].image.id, 'media-outbound');
    assert.deepEqual(fetched, [pendingKey, ready.storageKey]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('inbound links stay as message text without virus checks or automatic URL downloads', async () => {
  const h = harness(), text = 'https://customer.example/path?value=1';
  await h.inbox.ingest({ metadata: { phone_number_id: '123' }, messages: [{ id: 'url-message', from: '2349000000000',
    type: 'text', timestamp: String(Math.floor(Date.now() / 1000)), text: { body: text } }] });
  assert.equal(h.state.messages[0].text, text); assert.equal(h.state.attachments.length, 0);
});

test('real file validation uses actual bytes, rejects false media and enforces sticker dimensions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hls-inbox-test-')); const media = new WhatsAppMediaService();
  try {
    const png = join(directory, 'test.png'); await sharp({ create: { width: 2, height: 2, channels: 3, background: '#00aa77' } }).png().toFile(png);
    const valid = await media.validate(png, 'image', 'image/jpeg', 'wrong-name.jpg');
    assert.equal(valid.mimeType, 'image/png'); assert.equal(valid.filename, 'wrong-name.png'); assert.equal(valid.sha256.length, 64);
    const text = join(directory, 'false.png'); await writeFile(text, 'Not an image');
    await assert.rejects(media.validate(text, 'image', 'image/png', 'false.png'), /Unsupported/);
    const webp = join(directory, 'sticker.webp'); await sharp({ create: { width: 2, height: 2, channels: 3, background: '#00aa77' } }).webp().toFile(webp);
    await assert.rejects(media.validate(webp, 'sticker', 'image/webp', 'sticker.webp'), /512x512/);
    assert.equal(typeof media.scan, 'undefined');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('media download rejects untrusted provider URLs and never forwards credentials through redirects', async () => {
  const cloud = new WhatsAppCloudService(), previous = axios.get;
  try {
    let calls = 0;
    axios.get = async () => { calls++; return { data: { url: 'https://attacker.example/file', file_size: 10 } }; };
    await assert.rejects(cloud.download('media-id'), /Invalid Meta media/); assert.equal(calls, 1);
    axios.get = async (url, options) => { assert.equal(options.maxRedirects, 0); return calls++ === 1 ? { data: { url: 'https://lookaside.fbsbx.com/media', file_size: 10 } } : { data: {} }; };
    await cloud.download('media-id');
  } finally { axios.get = previous; }
});

test('real FFmpeg voice conversion creates mono OPUS; valid H.264 video passes and invalid codecs fail', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hls-inbox-codecs-'));
  const originalFfmpeg = config.whatsapp.ffmpegPath, originalFfprobe = config.whatsapp.ffprobePath;
  config.whatsapp.ffmpegPath = 'ffmpeg'; config.whatsapp.ffprobePath = 'ffprobe';
  const media = new WhatsAppMediaService();
  const run = args => exec(mediaExecutable('ffmpeg', config.whatsapp.ffmpegPath), ['-nostdin', '-v', 'error', ...args], { timeout: 30000 });
  try {
    const voice = join(directory, 'recording.webm');
    await run(['-f', 'lavfi', '-i', 'sine=frequency=1000:duration=0.5', '-c:a', 'libopus', '-f', 'webm', voice]);
    const converted = await media.validate(voice, 'audio', 'audio/webm', 'voice-recording', true);
    assert.equal(converted.mimeType, 'audio/ogg'); assert.equal(converted.filename, 'voice-note.ogg');
    assert.equal((await media.validate(converted.path, 'audio', 'audio/ogg', 'incoming-voice.ogg')).mimeType, 'audio/ogg');
    const probe = JSON.parse((await exec(mediaExecutable('ffprobe', config.whatsapp.ffprobePath), ['-v', 'error', '-show_streams', '-of', 'json', converted.path])).stdout);
    assert.equal(probe.streams[0].codec_name, 'opus'); assert.equal(probe.streams[0].channels, 1);
    const video = join(directory, 'valid.mp4');
    await run(['-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=10', '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=0.5', '-t', '0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', video]);
    assert.equal((await media.validate(video, 'video', 'video/mp4', 'valid.mp4')).mimeType, 'video/mp4');
    const bad = join(directory, 'unsupported.mp4');
    await run(['-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=10', '-t', '0.5', '-c:v', 'mpeg4', bad]);
    await assert.rejects(media.validate(bad, 'video', 'video/mp4', 'unsupported.mp4'), /H.264/);
    const stereo = join(directory, 'stereo.ogg');
    await run(['-f', 'lavfi', '-i', 'sine=frequency=1000:duration=0.5', '-ac', '2', '-c:a', 'libopus', stereo]);
    await assert.rejects(media.validate(stereo, 'audio', 'audio/ogg', 'stereo.ogg'), /mono OPUS/);
  } finally { config.whatsapp.ffmpegPath = originalFfmpeg; config.whatsapp.ffprobePath = originalFfprobe; await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('automated sends appear in the conversation without opening its customer-service window', async () => {
  const h = harness(); h.state.conversations[0].lastInboundAt = null;
  const payload = { messaging_product: 'whatsapp', to: '2349000000000', type: 'template', template: { name: 'benfek_quiz_invitation' } };
  await recordAutomatedMessage(h.db, payload, 'wamid.automated'); await recordAutomatedMessage(h.db, payload, 'wamid.automated');
  assert.equal(h.state.messages.length, 1); assert.equal(h.state.messages[0].source, 'automation'); assert.equal(h.state.conversations[0].lastInboundAt, null);
});

test('assignment uses optimistic concurrency and permits only active admin assignees', async () => {
  const h = harness(); await h.inbox.update(1, 1, { version: 1, assignedToId: 1 });
  assert.equal(h.state.conversations[0].assignedToId, 1); assert.equal(h.state.conversations[0].version, 2);
  await assert.rejects(h.inbox.update(1, 1, { version: 1, status: 'resolved' }), /changed/);
  await assert.rejects(h.inbox.update(1, 1, { version: 2, assignedToId: 2 }), /Admin access/);
});

test('mark-read cursors never move backwards and foreign message IDs cannot mark a conversation read', async () => {
  const h = harness(); h.state.messages.push({ id: 10, conversationId: 1 }, { id: 5, conversationId: 1 }, { id: 20, conversationId: 2 });
  await h.inbox.markRead(1, 1, 10); await h.inbox.markRead(1, 1, 5); assert.equal(h.state.conversations[0].lastReadMessageId, 10);
  await assert.rejects(h.inbox.markRead(1, 1, 20), /not found/);
});
