require('reflect-metadata');
require('dotenv').config({ quiet: true });
require('ts-node/register/transpile-only');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');
const { PrismaMariaDb } = require('@prisma/adapter-mariadb');
const { VoucherService, VOUCHER_SUBMITTED_MESSAGE } = require('../src/services/voucher.service');
const { createVoucherRoutes } = require('../src/routes/voucher.routes');
const { AuthGuard } = require('../src/middlewares/auth.guard');
const express = require('express');

// Fixtures live in a dedicated disposable database, never the shared testing database.
const enabled = process.env.RUN_VOUCHER_DB_TESTS === '1';
let db, service, users = [], taskIds = [], server, base;
const integration = (name, fn) => test(name, { skip: !enabled && 'Set RUN_VOUCHER_DB_TESTS=1 with the isolated integration database.' }, fn);
before(async () => {
  if (!enabled) return;
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.pathname, '/hls_voucher_it_20261213', 'Refusing to write fixtures outside the isolated integration database');
  db = new PrismaClient({ adapter: new PrismaMariaDb({ host: url.hostname, port: Number(url.port || 3306),
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: 'hls_voucher_it_20261213',
    ssl: { rejectUnauthorized: false }, connectionLimit: 6 }) });
  service = new VoucherService(db);
  for (const role of ['admin', 'benfek', 'benfek']) {
    const email = `voucher-test-${randomUUID()}@example.invalid`;
    users.push(await db.user.create({ data: { role, email, username: email, password: 'not-a-login-password', firstName: 'Voucher Test', lastName: 'Temporary' } }));
  }
  const app = express(); app.use(express.json());
  const container = { get(token) {
    if (token === 'PrismaClient') return db;
    if (token === AuthGuard) return { verify: () => (req, res, next) => {
      const id = Number(req.get('X-Test-User'));
      if (!users.some(user => user.id === id)) return res.sendStatus(401);
      req.user = { id }; next();
    } };
    throw new Error('Unexpected dependency');
  } };
  app.use('/voucher', createVoucherRoutes(container));
  app.use('/admin/voucher', createVoucherRoutes(container, true));
  app.use((error, req, res, next) => res.status(error.statusCode || 500).json({ message: error.message }));
  server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (!db) return;
  if (server) await new Promise(resolve => server.close(resolve));
  try {
    const ids = users.map(user => user.id);
    await db.$transaction(async tx => {
      await tx.principalNotification.deleteMany({ where: { userId: { in: ids }, type: 'voucher' } });
      await tx.voucherLedger.deleteMany({ where: { userId: { in: ids } } });
      await tx.voucherSubmission.deleteMany({ where: { userId: { in: ids } } });
      await tx.voucherTask.deleteMany({ where: { id: { in: taskIds } } });
      await tx.user.deleteMany({ where: { id: { in: ids } } });
    }, { timeout: 20000 });
  } finally { await db.$disconnect(); }
});
async function task(overrides = {}) {
  const result = await service.saveTask(users[0].id, { platform: 'TikTok', title: `Integration ${randomUUID()}`,
    destinationUrl: 'https://www.tiktok.com/@example', endsAt: new Date(Date.now() + 86400000), participantLimit: 5,
    isOpen: true, ...overrides });
  taskIds.push(result.id); return result;
}
async function call(path, user = users[1], method = 'GET', body, key) {
  return fetch(`${base}${path}`, { method, headers: { 'X-Test-User': String(user.id), 'Content-Type': 'application/json',
    ...(key ? { 'Idempotency-Key': key } : {}) }, body: body ? JSON.stringify(body) : undefined });
}

integration('Missing routes fixed: real summary/tasks return 200; zero balance needs no wallet', async () => {
  const response = await call('/voucher/summary');
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, { approvedKobo: 0, pendingKobo: 0, spendingStatus: 'locked' });
  const tasks = await call('/voucher/tasks'); assert.equal(tasks.status, 200);
  assert.ok(Array.isArray((await tasks.json()).data.items));
  assert.equal(await db.wallet.count({ where: { userId: users[1].id } }), 0);
});
integration('Authorization uses current database role, never a supplied role or owner', async () => {
  assert.equal((await call('/voucher/summary', users[0])).status, 403);
  assert.equal((await call('/admin/voucher/tasks', users[1])).status, 403);
  assert.equal((await fetch(`${base}/voucher/tasks`)).status, 401);
});
integration('VCH-01/02: Open adds no money; submit creates pending and in-app notification', async () => {
  const item = await task();
  const before = await service.summary(users[1].id);
  await service.open(users[1].id, item.id);
  assert.deepEqual(await service.summary(users[1].id), before);
  assert.equal(await db.voucherLedger.count({ where: { submission: { taskId: item.id } } }), 0);
  const submitted = await service.submit(users[1].id, item.id, '@example', randomUUID());
  assert.equal(submitted.status, 'pending_review');
  const after = await service.summary(users[1].id);
  assert.equal(after.approvedKobo, before.approvedKobo); assert.equal(after.pendingKobo, before.pendingKobo + 100000);
  const notice = await db.principalNotification.findUnique({ where: { userId_sourceKey: {
    userId: users[1].id, sourceKey: `voucher_submitted:${submitted.id}` } } });
  assert.equal(notice.message, VOUCHER_SUBMITTED_MESSAGE);
});
integration('VCH-03/05: Retry is idempotent; concurrent approvals credit exactly once; duplicate reward refused', async () => {
  const item = await task(), userId = users[1].id, key = randomUUID();
  await service.open(userId, item.id);
  const before = await service.summary(userId);
  const first = await service.submit(userId, item.id, '@once', key);
  const retry = await service.submit(userId, item.id, '@once', key);
  assert.equal(first.id, retry.id);
  await Promise.all([service.review(users[0].id, first.id, true), service.review(users[0].id, first.id, true)]);
  assert.equal((await service.summary(userId)).approvedKobo, before.approvedKobo + 100000);
  assert.equal(await db.voucherLedger.count({ where: { submissionId: first.id, status: 'approved' } }), 1);
  await assert.rejects(service.open(userId, item.id), { statusCode: 409 });
  await assert.rejects(service.submit(userId, item.id, '@once', randomUUID()), { statusCode: 409 });
  await assert.rejects(service.submit(userId, item.id, '@other', key), { statusCode: 409 });
});
integration('VCH-04: Reject releases pending amount and capacity; resubmission keeps original ledger immutable', async () => {
  const item = await task({ participantLimit: 1 }), userId = users[1].id;
  await service.open(userId, item.id);
  const submitted = await service.submit(userId, item.id, '@missing', randomUUID());
  const before = await service.summary(userId);
  const entries = await db.voucherLedger.findMany({ where: { submissionId: submitted.id } });
  await service.review(users[0].id, submitted.id, false, 'Username not found');
  const after = await service.summary(userId);
  assert.equal(after.pendingKobo, before.pendingKobo - 100000); assert.equal(after.approvedKobo, before.approvedKobo);
  assert.deepEqual(await db.voucherLedger.findMany({ where: { submissionId: submitted.id } }), entries);
  assert.equal((await service.task(userId, item.id)).rejectReason, 'Username not found');
  await service.open(userId, item.id);
  const retry = await service.submit(userId, item.id, '@correct', randomUUID());
  assert.notEqual(retry.id, submitted.id);
});
integration('VCH-06: Two competing submissions cannot exceed one seat; approval accepts its reserved seat', async () => {
  const item = await task({ participantLimit: 1 });
  await service.open(users[1].id, item.id); await service.open(users[2].id, item.id);
  const results = await Promise.allSettled(users.slice(1).map(user => service.submit(user.id, item.id, '@seat', randomUUID())));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  assert.equal((await service.task(users[1].id, item.id)).placesLeft, 0);
  const winner = results.find(result => result.status === 'fulfilled').value;
  await service.review(users[0].id, winner.id, true);
  assert.equal(await db.voucherSubmission.count({ where: { taskId: item.id, status: 'approved' } }), 1);
  await assert.rejects(service.saveTask(users[0].id, { ...item, participantLimit: 0 }, item.id), { statusCode: 409 });
});
integration('VCH-07/14 server guards: expired task refused; missing Open/confirmation/key/handle refused', async () => {
  const expired = await task({ endsAt: new Date('2000-01-01') });
  await assert.rejects(service.open(users[1].id, expired.id), { statusCode: 409 });
  const item = await task();
  assert.equal((await call(`/voucher/tasks/${item.id}/submit`, users[1], 'POST', { handle: '@x', confirmed: true }, randomUUID())).status, 409);
  await service.open(users[1].id, item.id);
  for (const body of [{ handle: '', confirmed: true }, { handle: '@x', confirmed: false }, { handle: '@', confirmed: true }])
    assert.equal((await call(`/voucher/tasks/${item.id}/submit`, users[1], 'POST', body, randomUUID())).status, 400);
  assert.equal((await call(`/voucher/tasks/${item.id}/submit`, users[1], 'POST', { handle: '@x', confirmed: true })).status, 400);
});

test('Local website renders voucher using the isolated real HTTP/database backend', {
  skip: !enabled || !process.env.PLAYWRIGHT_MODULE ? 'Requires explicit DB tests and PLAYWRIGHT_MODULE.' : false,
}, async () => {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE);
  const token = 'isolated-test-only';
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    for (const viewport of [{ width: 393, height: 852 }, { width: 1280, height: 900 }]) {
      const context = await browser.newContext({ viewport });
      await context.addInitScript(({ token, userId }) => {
        localStorage.setItem('hls-storage', JSON.stringify({ version: 0, state: { isAuthenticated: true,
          user: { id: String(userId), name: 'Voucher Test', email: 'temporary@example.invalid', role: 'benfek', isAuthenticated: true } } }));
        localStorage.setItem('accessToken', token);
        localStorage.setItem('refreshToken', 'isolated-test-only');
        localStorage.setItem('tokenExpiry', new Date(Date.now() + 300000).toISOString());
      }, { token, userId: users[1].id });
      const page = await context.newPage();
      const errors = []; page.on('pageerror', error => errors.push(error.name));
      const summary = page.waitForResponse(response => response.url().includes('/api/v2/voucher/summary'));
      const tasks = page.waitForResponse(response => response.url().endsWith('/api/v2/voucher/tasks'));
      // Route this browser to the isolated HTTP server, retaining real API/database behavior.
      await page.route('**/api/v2/**', async route => {
        const request = route.request();
        if (!new URL(request.url()).pathname.startsWith('/api/v2/voucher/'))
          return route.fulfill({ json: { success: true, data: {} } });
        const result = await fetch(`${base}${new URL(request.url()).pathname.replace('/api/v2', '')}`, {
          headers: { 'X-Test-User': String(users[1].id) },
        });
        await route.fulfill({ status: result.status, json: await result.json() });
      });
      await page.goto('http://localhost:7000/benfek/voucher');
      assert.equal((await summary).status(), 200); assert.equal((await tasks).status(), 200);
      await page.getByRole('region', { name: 'Voucher balance' }).waitFor({ timeout: 30000 });
      assert.equal(await page.getByText("Couldn't load your voucher.").count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
      assert.deepEqual(errors, []);
      await page.screenshot({ path: `${process.env.TEMP}/hls-voucher-real-${viewport.width}.png` });
      await context.close();
    }
  } finally { await browser.close(); }
});
