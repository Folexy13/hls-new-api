require('reflect-metadata');
require('dotenv').config({ quiet: true });
require('ts-node/register/transpile-only');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { PrismaClient } = require('@prisma/client');
const { PrismaMariaDb } = require('@prisma/adapter-mariadb');
const { GrowthService, growthCsv } = require('../src/services/growth.service');
const enabled = process.env.RUN_GROWTH_DB_TESTS === '1';
let db, admin;
before(async () => {
  if (!enabled) return;
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.pathname, '/hls_test_db', 'Integration tests must not use production');
  db = new PrismaClient({ adapter: new PrismaMariaDb({ host: url.hostname, port: Number(url.port),
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: 'hls_test_db',
    ssl: { rejectUnauthorized: false }, connectTimeout: 20000, connectionLimit: 3 }) });
  admin = await db.user.findFirstOrThrow({ where: { role: 'admin' }, select: { id: true } });
});
after(async () => { await db?.$disconnect(); });

test('Real database: snapshot/overview/CSV work atomically; test snapshot is rolled back and never published', { skip: !enabled }, async () => {
  const before = await db.socialAudienceSnapshot.count();
  const rollback = new Error('ROLLBACK_GROWTH_TEST');
  try {
    await db.$transaction(async tx => {
      const service = new GrowthService({ user: tx.user, socialAudienceSnapshot: tx.socialAudienceSnapshot, $transaction: fn => fn(tx) });
      await service.authorize(admin.id);
      // The test snapshot is uncommitted and invisible to all other sessions.
      await service.snapshot(admin.id, { platform: 'YouTube', observedOn: '1900-01-01', followers: 123 });
      const report = await service.overview({ start: '1900-01-01', end: '1900-01-02' });
      assert.equal(report.social.find(row => row.platform === 'YouTube').followers, 123);
      assert.equal(report.range.days, 2); assert.equal(report.totals.benfeks.total, 0);
      assert.equal(report.activity.paidOrders, 0); assert.equal(report.activation.registered, 0);
      assert.match(growthCsv(report), /"YouTube","123","Unavailable","1900-01-01"/);
      throw rollback;
    }, { timeout: 60000, maxWait: 20000 });
    assert.fail('Test transaction must roll back');
  } catch (error) { if (error !== rollback) throw error; }
  assert.equal(await db.socialAudienceSnapshot.count(), before);
});

test('Live desktop/mobile dashboard loads from real localhost API with no API mocks', {
  skip: !enabled || !process.env.PLAYWRIGHT_MODULE,
}, async () => {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE);
  const { sign } = require('jsonwebtoken');
  const { config } = require('../src/config/config');
  const token = sign({ userId: admin.id, role: 'admin' }, config.jwtSecret, { expiresIn: '5m' });
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    for (const width of [393, 1280]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      await context.addInitScript(({ token, userId }) => {
        localStorage.setItem('hls-storage', JSON.stringify({ version: 0, state: { isAuthenticated: true,
          user: { id: String(userId), name: 'HLS admin', email: '', role: 'admin', isAuthenticated: true } } }));
        localStorage.setItem('accessToken', token); localStorage.setItem('refreshToken', 'diagnostic-only');
        localStorage.setItem('tokenExpiry', new Date(Date.now() + 300000).toISOString());
      }, { token, userId: admin.id });
      const page = await context.newPage();
      const response = page.waitForResponse(response => response.url().includes('/api/v2/admin/growth?'));
      await page.goto('http://localhost:7000/admin/growth');
      const result = await response;
      assert.equal(new URL(result.url()).origin, 'http://localhost:3000'); assert.equal(result.status(), 200);
      const report = (await result.json()).data;
      await page.locator('.growth-metric').first().waitFor();
      assert.equal(await page.locator('.growth-metric').first().locator('strong').innerText(), report.totals.benfeks.total.toLocaleString('en-NG'));
      assert.equal(await page.getByRole('alert').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.equal(await page.locator('.recharts-line-curve').count(), 2);
      await page.screenshot({ path: `${process.env.TEMP}/hls-growth-live-${width}.png`, fullPage: true });
      await context.close();
    }
  } finally { await browser.close(); }
});
