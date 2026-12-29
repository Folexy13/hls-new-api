require('reflect-metadata');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const { Container } = require('inversify');
const { AuthController } = require('../src/controllers/auth.controller');
const { CartController } = require('../src/controllers/cart.controller');
const { SupplementController } = require('../src/controllers/supplement.controller');
const { AuthService } = require('../src/services/auth.service');
const { AccountService } = require('../src/services/account.service');
const { AppError } = require('../src/utilities/errors');

const response = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

test('DEF-0028: forgot password answers the same for known, unknown and undeliverable addresses', async () => {
  const sent = [];
  const users = { 'known@example.com': { id: 1, password: 'hash' }, 'broken@example.com': { id: 2, password: 'hash' } };
  const service = new AuthService({ findUserByEmail: async (email) => users[email] || null }, {}, {}, {
    sendMagicLink: async (email) => { sent.push(email); if (email.startsWith('broken')) throw new Error('Mail server down'); },
  }, {}, {});
  const controller = new AuthController(new Container(), service, {});
  const replies = [];
  for (const email of ['known@example.com', 'nobody@example.com', 'broken@example.com']) {
    const res = response(); await controller.forgotPassword({ body: { email } }, res); replies.push([res.statusCode, res.body]);
  }
  assert.equal(replies[0][0], 200);
  assert.deepEqual(replies[1], replies[0]);
  assert.deepEqual(replies[2], replies[0]);
  assert.deepEqual(sent, ['known@example.com', 'broken@example.com']);
});

test('DEF-0026: a used referral code cannot register a second person', async () => {
  const register = async ({ usedBy, claimed, code = {} }) => {
    const log = [];
    const db = {
      quizCode: { findUnique: async () => code && { id: 5, code: 'CODE', usedBy, creator: null }, updateMany: async () => ({ count: claimed }) },
      user: { delete: async ({ where }) => { log.push(`removed ${where.id}`); } },
    };
    db.$transaction = async (work) => work(db);
    const service = new AuthService({
      findUserByEmail: async () => null, findUserByPhone: async () => null,
      createUser: async () => { log.push('created'); return { id: 20, email: 'b@example.com', firstName: 'B' }; },
    }, db, {}, { notifyAdmin: async () => {} }, { sendBenfekWelcome: async () => ({}) }, { syncPharmacySelection: async () => {} });
    service.createAuthResponse = async () => ({});
    const error = await service.registerUnreferredBenfek({ email: 'b@example.com', firstName: 'B', lastName: 'B', password: 'Strong@123', quizCode: 'CODE' }).then(() => null, (e) => e);
    return { status: error?.statusCode ?? 201, message: error?.message, log };
  };
  const used = await register({ usedBy: 7, claimed: 0 });
  assert.deepEqual([used.status, used.log], [409, []]);
  assert.match(used.message, /already been used/);
  const race = await register({ usedBy: null, claimed: 0 }); // someone else takes the code in between
  assert.deepEqual([race.status, race.log], [409, ['created', 'removed 20']]);
  assert.deepEqual(await register({ usedBy: null, claimed: 1 }).then((r) => [r.status, r.log]), [201, ['created']]);
  assert.deepEqual(await register({ claimed: 0, code: null }).then((r) => [r.status, r.log]), [201, ['created']]); // unknown code: as before
});

test('DEF-0029: the cart accepts only whole quantities of at least 1, and says why', async () => {
  const saved = [];
  const controller = Object.assign(Object.create(CartController.prototype), { cartService: {
    addToCart: async (_, data) => { saved.push(data.quantity); return {}; },
    updateCartItem: async (_, id, data) => { if (id === 9) throw new AppError('Cart item not found', 404); saved.push(data.quantity); return {}; },
    getCart: async () => { throw new Error('connection lost'); },
  } });
  const call = async (method, body, id = '1') => { const res = response(); await controller[method]({ user: { id: 1 }, params: { id }, body }, res); return res; };
  for (const method of ['addToCart', 'updateCartItem']) {
    for (const quantity of [0.5, 1.5, 0, -1, '2', null]) {
      const res = await call(method, { supplementId: 5, quantity });
      assert.equal(res.statusCode, 400, `${method} ${quantity}`);
      assert.doesNotMatch(res.body.message, /[{[]/);
    }
    assert.equal((await call(method, { supplementId: 5, quantity: 2 })).statusCode, 200);
  }
  assert.match((await call('addToCart', { supplementId: 5, quantity: 0.5 })).body.message, /whole number/);
  assert.deepEqual(saved, [2, 2]);
  assert.equal((await call('updateCartItem', { quantity: 1 }, '9')).statusCode, 404);
  assert.equal((await call('getCart')).statusCode, 500); // real failures are still server errors
});

test('DEF-0030: a refused drug deletion keeps its own status', async () => {
  for (const [status, message] of [[403, 'Unauthorized'], [404, 'Supplement not found'], [400, 'Cannot delete supplement that is in carts']]) {
    const controller = new SupplementController({ get: () => ({ delete: async () => { throw new AppError(message, status); } }) });
    const res = response();
    await controller.deleteSupplement({ user: { id: 1, role: 'principal' }, params: { id: '5' } }, res);
    assert.equal(res.statusCode, status);
  }
});

/** In-memory tables where voucher rows refuse the deletion of their user, as in the schema (onDelete: Restrict). */
async function accountDb(role, rows) {
  const t = { user: [{ id: 2, role, email: 'a@example.com', password: await bcrypt.hash('Strong@123', 4) }], pharmacyInvitation: [], voucherLedger: [], voucherSubmission: [], voucherRegistrationClaim: [], voucherRedemption: [], ...rows };
  const match = (row, where) => Object.entries(where).every(([k, v]) => row[k] === v);
  const blocks = (row, id) => [row.userId, row.benfekId, row.pharmacyUserId].includes(id);
  const db = new Proxy({}, { get: (_, name) => {
    if (name === '$transaction') return (work, options) => { assert.ok(options?.timeout >= 30000, 'needs more than the default 5 seconds'); return work(db); };
    if (name === '$queryRaw') return async () => [];
    const list = t[name] || [];
    return {
      findUnique: async ({ where }) => list.find((r) => match(r, where)) || null,
      findMany: async () => [],
      count: async ({ where }) => list.filter((r) => match(r, where)).length,
      create: async ({ data }) => { const row = { id: 100, ...data }; list.push(row); return row; },
      updateMany: async ({ where, data }) => { for (const r of list) if (match(r, where)) Object.assign(r, data); },
      deleteMany: async ({ where }) => { t[name] = list.filter((r) => !match(r, where)); },
      delete: async ({ where }) => {
        for (const other of ['pharmacyInvitation', 'voucherLedger', 'voucherSubmission', 'voucherRegistrationClaim', 'voucherRedemption'])
          if (t[other].some((r) => blocks(r, where.id))) throw new Error(`Foreign key constraint failed: ${other}`);
        t.user = t.user.filter((r) => r.id !== where.id);
      },
    };
  } });
  return { t, service: new AccountService(db) };
}
const voucherRows = () => ({ pharmacyInvitation: [{ id: 1, benfekId: 2 }], voucherLedger: [{ id: 1, userId: 2, amountKobo: 200000 }, { id: 2, userId: 9 }], voucherSubmission: [{ id: 1, userId: 2, handle: '@me' }], voucherRegistrationClaim: [{ id: 1, userId: 2 }] });

test('DEF-0032: a Benfek with a bonus and invitations but no redemption is removed completely', async () => {
  const { t, service } = await accountDb('benfek', voucherRows());
  await assert.rejects(service.deleteOwnAccount(2, 'Wrong@123'), { statusCode: 403 });
  assert.equal(t.voucherLedger.length, 2);
  await service.deleteOwnAccount(2, 'Strong@123');
  assert.deepEqual([t.user, t.pharmacyInvitation, t.voucherSubmission, t.voucherRegistrationClaim], [[], [], [], []]);
  assert.deepEqual(t.voucherLedger, [{ id: 2, userId: 9 }]); // other people's rows stay
});

test('DEF-0032: redemptions are kept for the pharmacy without the Benfek\'s details', async () => {
  const { t, service } = await accountDb('benfek', { ...voucherRows(), voucherRedemption: [{ id: 1, benfekId: 2, pharmacyUserId: 3 }] });
  await service.deleteOwnAccount(2, 'Strong@123');
  assert.equal(t.user.length, 1);
  assert.notEqual(t.user[0].id, 2);
  assert.doesNotMatch(JSON.stringify(t.user[0]), /a@example\.com/);
  assert.deepEqual(t.voucherRedemption, [{ id: 1, benfekId: 100, pharmacyUserId: 3 }]);
  assert.deepEqual([t.voucherLedger[0].userId, t.voucherLedger[0].amountKobo, t.voucherLedger[1].userId], [100, 200000, 9]);
  assert.deepEqual([t.voucherSubmission[0].handle, t.voucherRegistrationClaim[0].userId, t.pharmacyInvitation], [null, 100, []]);
});

test('DEF-0032: a pharmacy with voucher sales gets a clear refusal instead of a server error', async () => {
  const { t, service } = await accountDb('principal', { voucherRedemption: [{ id: 1, benfekId: 9, pharmacyUserId: 2 }] });
  await assert.rejects(service.deleteOwnAccount(2, 'Strong@123'), { statusCode: 409, message: /contact support/ });
  assert.equal(t.user.length, 1);
});
