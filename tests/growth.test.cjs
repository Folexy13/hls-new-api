require('reflect-metadata');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { GrowthService, growthRange, socialSnapshotInput, growthCsv } = require('../src/services/growth.service');
const { createGrowthRoutes } = require('../src/routes/growth.routes');
const { AuthGuard } = require('../src/middlewares/auth.guard');

const range = { start: '2026-11-01', end: '2026-11-03' };
function fixture() {
  const queries = [], recorded = [];
  const db = {
    user: { findUnique: async ({ where }) => where.id === 1 ? { role: 'admin' } : where.id === 2 ? { role: 'benfek' } : null },
    voucherSubmission: { count: async ({ where }) => where.status === 'approved' ? 7 : 2 },
    socialAudienceSnapshot: {
      findMany: async () => [
        { platform: 'Instagram', followers: 100, observedOn: new Date('2026-11-03') },
        { platform: 'Instagram', followers: 90, observedOn: new Date('2026-10-31') },
        { platform: 'Facebook', followers: 0, observedOn: new Date('2026-10-30') },
      ],
      create: async ({ data }) => { recorded.push(data); return { platform: data.platform, followers: data.followers, observedOn: data.observedOn }; },
    },
    $queryRaw: async (strings, ...values) => {
      const query = strings.join('?'); queries.push({ query, values });
      if (query.includes('FROM User WHERE') && query.includes('GROUP BY role')) return [
        { role: 'benfek', total: 14n, added: 4n, previous: 3n }, { role: 'principal', total: 2n, added: 1n, previous: 0n },
      ];
      if (query.includes('FROM User WHERE')) return [
        { day: '2026-11-01', role: 'benfek', count: 1n }, { day: '2026-11-02', role: 'benfek', count: 3n },
        { day: '2026-11-03', role: 'principal', count: 1n },
      ];
      if (query.includes('FROM Payment WHERE')) return [
        { day: '2026-10-31', count: 3n, kobo: 120000n }, { day: '2026-11-01', count: 2n, kobo: 100000n },
      ];
      if (query.includes('FROM VoucherLedger')) return [{ claims: 1n, previousClaims: 2n, credits: 100000n, redeemed: 40000n, movement: 60000n }];
      if (query.includes('FROM Supplement')) return [{ status: 'in_stock', count: 4n }, { status: 'inactive', count: 3n }, { status: 'out_of_stock', count: 2n }];
      if (query.includes('FROM User u')) return [{ registered: 4n, assessed: 3n, connected: 2n, purchased: 1n }];
      throw new Error('Unexpected analytics query');
    },
    $transaction: async fn => fn(db),
  };
  return { db, queries, recorded, service: new GrowthService(db) };
}

test('range guards reject malformed, reversed, future and overlong date ranges', () => {
  for (const invalid of [{ start: '2026-02-30', end: '2026-03-01' }, { start: '2026-11-02', end: '2026-11-01' },
    { start: '2020-01-01', end: '2026-11-01' }, { start: '2099-01-01', end: '2099-01-02' }, { ...range, userId: 2 }])
    assert.equal(growthRange.safeParse(invalid).success, false);
  assert.equal(growthRange.safeParse(range).success, true);
});
test('overview computes real totals, daily/cumulative growth, equal-period comparison and integer kobo', async () => {
  const h = fixture(), data = await h.service.overview(range);
  assert.equal(data.totals.benfeks.total, 14); assert.equal(data.totals.benfeks.added, 4);
  assert.equal(data.range.previousStart, '2026-10-29'); assert.equal(data.range.days, 3);
  assert.deepEqual(data.growth.map(row => row.benfeks), [11, 14, 14]);
  assert.deepEqual(data.growth.map(row => row.principals), [1, 1, 2]);
  assert.equal(data.activity.paidOrders, 2); assert.equal(data.activity.previousPaidOrders, 3);
  assert.equal(data.activity.grossSalesKobo, 100000); assert.equal(data.totals.activeProducts, 4);
  assert.equal(data.totals.uploadedProducts, 9); assert.equal(data.activity.vouchersClaimed, 1);
  assert.equal(data.activation.purchased, 1);
  assert.ok(h.queries.some(row => row.values.some(value => value instanceof Date && value.toISOString() === '2026-10-31T23:00:00.000Z')));
  assert.ok(h.queries.some(row => row.values.some(value => value instanceof Date && value.toISOString() === '2026-11-03T23:00:00.000Z')));
});
test('missing snapshots are unavailable, zero followers are a real zero, stale snapshots have no change, redemption is connected', async () => {
  const data = await fixture().service.overview(range);
  assert.equal(data.social[0].change, 10); assert.equal(data.social[1].followers, 0);
  assert.equal(data.social[1].change, null); assert.equal(data.social[2].followers, null);
  assert.equal(data.voucher.redeemedKobo, 40000); assert.equal(data.voucher.redemptionAvailable, true);
  assert.equal(data.voucher.approvedFollows, 7); assert.notEqual(data.social[0].followers, data.voucher.approvedFollows);
});
test('SQL is parameterized, paid metrics exclude refunds/non-NGN and pharmacy requires acceptance', async () => {
  const h = fixture(); await h.service.overview(range);
  const payments = h.queries.find(row => row.query.includes('FROM Payment WHERE')).query;
  assert.match(payments, /status = 'success'/); assert.match(payments, /currency = 'NGN'/);
  assert.match(payments, /COALESCE\(paidAt, createdAt\)/);
  const cohort = h.queries.find(row => row.query.includes('FROM User u')).query;
  assert.match(cohort, /p.status = 'accepted'/);
  assert.ok(h.queries.some(row => row.values.includes('system-benfek-principal@hlsnigeria.com')));
});
test('CSV is aggregate-only, quoted, has no PII and explicitly labels unavailable and currency units', async () => {
  const data = await fixture().service.overview(range), csv = growthCsv(data);
  assert.match(csv, /Gross sales \(kobo; not HLS revenue\)/);
  assert.match(csv, /"Redeemed voucher amount \(kobo\)","40000"/);
  assert.match(csv, /"2026-11-01","1","11","0","1"/);
  assert.doesNotMatch(csv, /password|email|phone|handle|token/i);
});
test('snapshot validation and immutable duplicate guard', async () => {
  const h = fixture();
  const data = socialSnapshotInput.parse({ platform: 'TikTok', observedOn: '2026-11-01', followers: 0 });
  await h.service.snapshot(1, data); assert.equal(h.recorded[0].recordedBy, 1);
  assert.equal(socialSnapshotInput.safeParse({ ...data, followers: -1 }).success, false);
  assert.equal(socialSnapshotInput.safeParse({ ...data, recordedBy: 2 }).success, false);
  h.db.socialAudienceSnapshot.create = async () => { throw { code: 'P2002' }; };
  await assert.rejects(h.service.snapshot(1, data), { statusCode: 409 });
});
test('HTTP routes enforce current admin role; exports and mutations require authentication', async () => {
  const h = fixture(), app = express(); app.use(express.json());
  const container = { get(token) {
    if (token === 'PrismaClient') return h.db;
    if (token === AuthGuard) return { verify: () => (req, res, next) => {
      if (!req.get('X-Test-User')) return res.sendStatus(401);
      req.user = { id: Number(req.get('X-Test-User')), role: 'admin' }; next();
    } };
    throw Error('Unexpected dependency');
  } };
  app.use('/growth', createGrowthRoutes(container));
  app.use((error, req, res, next) => res.status(error.statusCode || 500).json({ message: error.message }));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  const base = `http://127.0.0.1:${server.address().port}/growth`;
  try {
    for (const path of ['', '/export']) {
      assert.equal((await fetch(`${base}${path}?start=${range.start}&end=${range.end}`)).status, 401);
      assert.equal((await fetch(`${base}${path}?start=${range.start}&end=${range.end}`, { headers: { 'X-Test-User': '2' } })).status, 403);
    }
    const good = await fetch(`${base}?start=${range.start}&end=${range.end}`, { headers: { 'X-Test-User': '1' } });
    assert.equal(good.status, 200); assert.equal(good.headers.get('cache-control'), 'no-store');
    const csv = await fetch(`${base}/export?start=${range.start}&end=${range.end}`, { headers: { 'X-Test-User': '1' } });
    assert.equal(csv.status, 200); assert.match(csv.headers.get('content-disposition'), /hls-growth-2026-11-01/);
    assert.equal((await fetch(`${base}?start=bad&end=bad`, { headers: { 'X-Test-User': '1' } })).status, 400);
    const posted = await fetch(`${base}/social-snapshots`, { method: 'POST', headers: { 'X-Test-User': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: 'Instagram', observedOn: '2026-11-01', followers: 50 }) });
    assert.equal(posted.status, 201);
    const nonAdminPost = await fetch(`${base}/social-snapshots`, { method: 'POST', headers: { 'X-Test-User': '2', 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(nonAdminPost.status, 403);
    assert.equal(h.recorded.length, 1);
    h.db.$queryRaw = async () => { throw Object.assign(new Error('SECRET SQL mysql://private:password@host'), { code: 'P2010', meta: { code: '1146' } }); };
    const failed = await fetch(`${base}?start=${range.start}&end=${range.end}`, { headers: { 'X-Test-User': '1' } });
    const diagnostic = await failed.json();
    assert.equal(failed.status, 503);
    assert.equal(diagnostic.diagnostic.stage, 'growth_query');
    assert.equal(diagnostic.diagnostic.code, 'P2010');
    assert.equal(diagnostic.diagnostic.databaseCode, '1146');
    assert.doesNotMatch(JSON.stringify(diagnostic), /SECRET|password|mysql:\/\//);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
