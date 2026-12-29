require('reflect-metadata');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Container } = require('inversify');
const { AuthGuard } = require('../src/middlewares/auth.guard');
const { config } = require('../src/config/config');
const { sign } = require('jsonwebtoken');
const express = require('express');
const { SupplementController } = require('../src/controllers/supplement.controller');
const { SupplementService } = require('../src/services/supplement.service');
const { SupplementRepository } = require('../src/repositories/supplement.repository');
const { ResearcherController } = require('../src/controllers/researcher.controller');
const { NutrientTypeController } = require('../src/controllers/nutrienttype.controller');
const { NutrientTypeService } = require('../src/services/nutrienttype.service');
const { NutrientTypeRepository } = require('../src/repositories/nutrienttype.repository');
const { createNutrientTypeRoutes } = require('../src/routes/nutrienttype.routes');
const { CreateQuizCodeSchema } = require('../src/DTOs/quiz.dto');
const { CreateBenfekRecordSchema } = require('../src/DTOs/principal.dto');

const DAY = 86400000;
const inDays = (n) => new Date(Date.now() + n * DAY);
const ymd = (n) => inDays(n).toISOString().slice(0, 10);
const response = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const as = (role, id = 1) => ({ id, role, email: `${role}@example.com` });

test('DEF-0005: assessments need a sign-in and are private to their owner', async () => {
  const rows = [{ id: 1, userId: 5, code: 'A' }, { id: 2, userId: 6, code: 'B' }];
  const mine = (where) => rows.filter((r) => where.userId === undefined || r.userId === where.userId);
  const repo = new NutrientTypeRepository({ nutrientType: {
    findMany: async ({ where }) => mine(where), count: async ({ where }) => mine(where).length,
    findUnique: async ({ where }) => rows.find((r) => r.id === where.id) || null, findFirst: async ({ where }) => rows.find((r) => r.code === where.code) || null,
  } });
  const controller = new NutrientTypeController(new Container(), new NutrientTypeService(repo));
  const app = express().use('/n', createNutrientTypeRoutes({ get: (key) => (key === AuthGuard ? new AuthGuard() : controller) }));
  const server = await new Promise((done) => { const s = app.listen(0, '127.0.0.1', () => done(s)); });
  const secret = config.jwtSecret; config.jwtSecret = 'test-only-secret';
  try {
    const get = async (path, role, userId) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/n${path}`, { headers: role ? { authorization: `Bearer ${sign({ userId, role }, 'test-only-secret')}` } : {} });
      return { status: res.status, body: await res.json() };
    };
    for (const path of ['/', '/1', '/code/A']) assert.equal((await get(path)).status, 401, path);
    assert.deepEqual((await get('/', 'benfek', 5)).body.data.map((r) => r.id), [1]);
    assert.equal((await get('/1', 'benfek', 5)).status, 200);
    assert.equal((await get('/2', 'benfek', 5)).status, 404);
    assert.equal((await get('/code/B', 'principal', 5)).status, 404);
    assert.equal((await get('/', 'researcher', 9)).body.data.length, 2);
  } finally { config.jwtSecret = secret; server.closeAllConnections(); server.close(); }
});

test('DEF-0006: principals are refused by every researcher endpoint', async () => {
  const db = new Proxy({}, { get: () => { throw new Error('The database must not be reached'); } });
  const controller = new ResearcherController(db, {}, {}, {});
  const handlers = Object.keys(controller).filter((key) => typeof controller[key] === 'function');
  assert.ok(handlers.length >= 14);
  for (const role of ['principal', 'benfek', 'wholesaler']) for (const name of handlers) {
    const res = response();
    await controller[name]({ user: as(role), params: { id: '1', code: 'X', principalId: '1' }, query: {}, body: {} }, res);
    assert.equal(res.statusCode, 403, `${role} ${name}`);
  }
});

test('DEF-0007: the server refuses impossible Benfek details', () => {
  const good = { benfekName: 'Ada Obi', benfekEmail: 'ada@example.com', benfekPhone: '+234 800 000 0001', benfekAge: '30', benfekGender: 'female', benfekWeight: '60.5', benfekHeight: '165' };
  for (const schema of [CreateQuizCodeSchema, CreateBenfekRecordSchema]) {
    assert.equal(schema.parse({ ...good, benfekName: ' Ada Obi ' }).benfekName, 'Ada Obi');
    for (const [field, values] of Object.entries({ benfekPhone: ['abcdefghijk', '08012', ''], benfekAge: ['-5', 'abc', '250', '0', '30.5', ''], benfekWeight: ['0', '-60', '999', 'x'], benfekHeight: ['0', '-170', '5', '900'], benfekName: ['    ', ''] })) {
      for (const value of values) assert.equal(schema.safeParse({ ...good, [field]: value }).success, false, `${field}=${value}`);
    }
    for (const edge of [{ benfekAge: '1' }, { benfekAge: '120' }, { benfekWeight: '1' }, { benfekHeight: '280' }]) assert.equal(schema.safeParse({ ...good, ...edge }).success, true);
  }
});

const product = (id, extra = {}) => ({ id, userId: 7, name: `Product ${id}`, description: 'A test product', price: 1000, stock: 5, status: 'in_stock', category: 'x', expiryDate: null,
  wholesalers: [{ name: 'W', email: 'w@example.com', contact: '0800', address: 'x', price: 500, wholesalerUserId: 3 }],
  user: { id: 7, firstName: 'Jane', lastName: 'Doe', email: 'owner@example.com', role: 'principal' }, ...extra });

function shop(items) {
  const field = (v, c) => (c === null ? v === null : c?.gt !== undefined ? v !== null && v > c.gt : c?.contains !== undefined ? v.includes(c.contains) : v === c);
  const ok = (item, where = {}) => Object.entries(where).every(([k, c]) => k === 'OR' ? c.some((w) => ok(item, w)) : k === 'AND' ? c.every((w) => ok(item, w)) : c === undefined || field(item[k], c));
  const saved = [];
  const prisma = { supplement: {
    findMany: async ({ where }) => items.filter((i) => ok(i, where)), count: async ({ where }) => items.filter((i) => ok(i, where)).length,
    findUnique: async ({ where }) => items.find((i) => i.id === where.id) || null,
    create: async ({ data }) => { saved.push(data); return data; }, update: async ({ data }) => { saved.push(data); return data; },
  } };
  const service = new SupplementService(new SupplementRepository(prisma));
  return { saved, prisma, service, controller: new SupplementController({ get: () => service }) };
}

test('DEF-0008 and DEF-0009: public product pages hide expired products and supplier contacts', async () => {
  const { controller } = shop([product(1), product(2, { expiryDate: inDays(30) }), product(3, { expiryDate: inDays(-1) })]);
  const ask = async (method, query, params = {}) => { const res = response(); await controller[method]({ query, params }, res); return res; };
  for (const [method, query] of [['getAllSupplementsForNonBenfek', {}], ['searchSupplements', { q: 'Product' }], ['searchSupplements', { q: 'Product', brand: 'x' }], ['getSupplementByNameAndBrand', { name: 'Product', brand: 'x' }]]) {
    const { body } = await ask(method, query);
    assert.deepEqual(body.data.supplements.map((s) => s.id), [1, 2], method);
    assert.doesNotMatch(JSON.stringify(body), /example\.com|wholesaler|contact|0800|Jane/, method);
  }
  const one = await ask('getSupplementById', {}, { id: '1' });
  assert.equal(one.body.data.supplement.name, 'Product 1');
  assert.doesNotMatch(JSON.stringify(one.body), /example\.com|wholesaler|0800/);
  assert.equal((await ask('getSupplementById', {}, { id: '3' })).statusCode, 404);
});

test('DEF-0010: a past expiry date is refused, but an expired product can still be corrected', async () => {
  const expired = inDays(-30); expired.setUTCHours(0, 0, 0, 0);
  const { controller, saved } = shop([product(1, { expiryDate: expired })]);
  const body = { name: 'Vitamin C', description: 'A test product', price: 100, stock: 1 };
  const send = async (method, user, extra) => { const res = response(); await controller[method]({ user, params: { id: '1' }, body: { ...body, ...extra } }, res); return res; };
  for (const [method, user] of [['createSupplement', as('principal', 7)], ['createWholesalerProduct', as('wholesaler', 7)], ['updateSupplement', as('principal', 7)], ['updateWholesalerProduct', as('wholesaler', 7)]]) {
    for (const day of [-1, 0]) {
      const res = await send(method, user, { expiryDate: ymd(day) });
      assert.equal(res.statusCode, 400, method); assert.equal(res.body.message, 'Expiry date must be in the future');
    }
    assert.equal(saved.length, 0);
  }
  assert.equal((await send('updateSupplement', as('principal', 7), { stock: 0, expiryDate: ymd(-30) })).statusCode, 200);
  assert.equal((await send('createSupplement', as('principal', 7), { expiryDate: ymd(30) })).statusCode, 201);
  assert.equal((await send('createSupplement', as('principal', 7), { expiryDate: '' })).statusCode, 201);
  assert.equal(saved.length, 3);
});

test('DEF-0010: researcher products follow the same expiry rule', async () => {
  const saved = [];
  const db = { supplement: { findUnique: async () => ({ expiryDate: null }), create: async ({ data }) => { saved.push(data); return data; }, update: async ({ data }) => { saved.push(data); return data; } } };
  const controller = new ResearcherController(db, {}, { resolveReusableImage: async () => undefined }, {});
  for (const [method, day, status] of [['createSupplement', -1, 400], ['updateSupplement', -1, 400], ['createSupplement', 30, 201], ['updateSupplement', 30, 200]]) {
    const res = response();
    await controller[method]({ user: as('researcher'), params: { id: '1' }, body: { name: 'Zinc', description: 'Test', price: 10, expiryDate: ymd(day) } }, res);
    assert.equal(res.statusCode, status, `${method} ${day}`);
  }
  assert.equal(saved.length, 2);
});

test('DEF-0014: the server refuses to dispatch items a Benfek cannot use', async () => {
  const dispatch = async (live, status = 'dispatched', quantity = 1) => {
    let written = false;
    const db = { quizCode: { findUnique: async () => ({ id: 1, creator: {} }) }, supplement: { findMany: async () => live }, $transaction: async () => { written = true; return { result: null, notification: null, firstDispatch: false }; } };
    const res = response();
    await new ResearcherController(db, {}, {}, {}).dispatchPack({ user: as('researcher'), body: { code: 'X', packId: 'economic', packName: 'Economic', items: [{ id: 1, quantity }], status } }, res);
    return { status: res.statusCode, message: res.body.message, written };
  };
  for (const [live, message, quantity] of [[[product(1, { expiryDate: inDays(-30) })], /Product 1 has expired/], [[product(1, { stock: 0 })], /out of stock/], [[product(1, { status: 'inactive' })], /inactive/], [[product(1)], /only 5 in stock/, 6], [[], /no longer in the gallery/]]) {
    const res = await dispatch(live, 'dispatched', quantity);
    assert.equal(res.status, 409); assert.match(res.message, message); assert.equal(res.written, false);
  }
  assert.deepEqual([(await dispatch([product(1)])).status, (await dispatch([product(1, { stock: 0 })], 'draft')).status], [200, 200]);
});
