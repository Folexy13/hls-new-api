require('reflect-metadata');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Container } = require('inversify');
const { AuthController } = require('../src/controllers/auth.controller');
const { SupplementController } = require('../src/controllers/supplement.controller');
const { PaystackController } = require('../src/controllers/paystack.controller');
const { PaystackService } = require('../src/services/paystack.service');
const { CreateSupplementSchema, UpdateSupplementSchema, WholesalerUpdateSupplementSchema } = require('../src/DTOs/supplement.dto');
const { generateClinicalDrafts } = require('../src/services/researcher-clinical-engine.service');

const response = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const drug = { name: 'Vitamin C', description: 'A daily vitamin C tablet', price: 500, stock: 4 };

test('DEF-0015: the server refuses a weak password on reset', async () => {
  const saved = [];
  const controller = new AuthController(new Container(), { resetPassword: async (...args) => { saved.push(args); return {}; } }, {});
  const reset = async (body) => { const res = response(); await controller.resetPassword({ body }, res); return res; };
  for (const newPassword of ['', '123', 'short1!', 'alllower1!', 'ALLUPPER1!', 'NoNumber!', 'NoSymbol1', 12345678]) {
    assert.equal((await reset({ token: 't', newPassword })).statusCode, 400, String(newPassword));
  }
  for (const body of [undefined, {}, { newPassword: 'Strong@123' }]) assert.equal((await reset(body)).body.message, 'Token is required');
  assert.deepEqual(saved, []);
  assert.equal((await reset({ token: 't', newPassword: 'Strong@123' })).statusCode, 200);
  assert.equal((await reset({ token: 't' })).statusCode, 200); // sign-in by emailed link, no new password
  assert.deepEqual(saved, [['t', 'Strong@123'], ['t', undefined]]);
});

test('DEF-0016: the server refuses a blank name and fractional or negative stock', () => {
  assert.equal(CreateSupplementSchema.parse({ ...drug, name: ' Vitamin C ' }).name, 'Vitamin C');
  assert.equal(CreateSupplementSchema.parse({ ...drug, stock: 0 }).stock, 0);
  for (const schema of [CreateSupplementSchema, UpdateSupplementSchema, WholesalerUpdateSupplementSchema]) {
    for (const bad of [{ name: '    ' }, { stock: 2.5 }, { stock: -3 }, { price: 0 }]) {
      assert.equal(schema.safeParse({ ...drug, ...bad }).success, false, JSON.stringify(bad));
    }
  }
});

test('DEF-0018: a refused save says why, as a 400', async () => {
  const controller = new SupplementController({ get: () => ({ create: async () => assert.fail('saved'), update: async () => assert.fail('saved') }) });
  for (const method of ['createSupplement', 'updateSupplement']) {
    const res = response();
    await controller[method]({ user: { id: 1, role: 'principal' }, params: { id: '5' }, body: { ...drug, description: 'short' } }, res);
    assert.equal(res.statusCode, 400, method);
    assert.match(JSON.stringify(res.body), /at least 10 characters/);
  }
});

test('DEF-0019: an invalid product id is a 400 and never reaches the database', async () => {
  const ids = [];
  const track = async (id) => { ids.push(id); return null; };
  const controller = new SupplementController({ get: () => ({ findById: track, update: track, delete: track }) });
  for (const method of ['getSupplementById', 'updateSupplement', 'deleteSupplement']) {
    for (const id of ['abc', '5abc', '1.5', '-1', '0', '99999999999']) {
      const res = response();
      await controller[method]({ user: { id: 1, role: 'principal' }, params: { id }, body: {} }, res);
      assert.equal(res.statusCode, 400, `${method} ${id}`);
    }
  }
  assert.deepEqual(ids, []);
  const res = response();
  await controller.getSupplementById({ params: { id: '99999999' } }, res);
  assert.equal(res.statusCode, 404);
});

test('DEF-0020: an unknown payment reference is a 404 without calling Paystack', async (t) => {
  t.mock.method(PaystackService, 'verifyTransaction', async () => assert.fail('Paystack was called'));
  const controller = new PaystackController({}, {}, {}, { getPaymentByTransaction: async () => null }, {}, {}, {}, {}, {});
  const res = response();
  await controller.verifyCheckout({ user: { id: 2 }, params: { reference: 'FAKE-E2E' } }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.message, 'Payment not found');
});

const profile = { age: 30, gender: 'female', currentConditions: [], familyConditions: [], scares: [], medications: [], allergies: [], lifestyleHabits: [], lifestyleDesires: ['Energy'], lifestylePriority: null, preferredDrugForm: null, budgetMinNaira: 5000, budgetMaxNaira: 10000 };
const product = (id, name, price, description = '') => ({ id, name, price, description, stock: 5, status: 'active', category: null, dosageForm: null, expiryDate: null, tags: null, clinicalProfile: null });
const cheap = [product(1, 'Vitamin C', 1000), product(2, 'Zinc', 1000), product(3, 'Magnesium', 1000), product(4, 'Calcium', 1000)];
const byId = (draft, id) => draft.packs.find((pack) => pack.packId === id);

test('DEF-0023: packs reach their minimum with equally relevant products, without repeats or overspending', async () => {
  const gallery = [...cheap, product(5, 'Omega-3', 9000), product(6, 'Iron', 4000), product(7, 'Vitamin D', 6000), product(8, 'Ascorbic Acid', 9500)];
  const draft = await generateClinicalDrafts(profile, gallery, 'deterministic');
  assert.deepEqual(draft.packs.map((pack) => pack.items.length), [2, 3, 4]);
  for (const pack of draft.packs) {
    assert.ok(pack.computedTotalKobo >= pack.budgetMinKobo && pack.computedTotalKobo <= pack.budgetMaxKobo, `${pack.packId} ${pack.computedTotalKobo}`);
    assert.equal(new Set(pack.items.map((item) => item.supplementId)).size, pack.items.length);
    assert.ok(pack.items.filter((item) => /vitamin c|ascorbic/i.test(item.name)).length <= 1);
  }
  assert.ok(!draft.safetyFlags.some((flag) => flag.code === 'BELOW_BUDGET'));
});

test('DEF-0023: a relevant pick is never traded for a dearer, less relevant one; the shortfall is explained', async () => {
  const relevant = cheap.map((entry) => ({ ...entry, description: 'Supports energy' }));
  const draft = await generateClinicalDrafts(profile, [...relevant, product(5, 'Omega-3', 9000)], 'deterministic');
  const premium = byId(draft, 'premium_offer');
  assert.deepEqual(premium.items.map((item) => item.supplementId), [1, 2, 3, 4]);
  assert.equal(premium.budgetStatus, 'below_budget');
  const flag = draft.safetyFlags.find((entry) => entry.code === 'BELOW_BUDGET' && entry.packId === 'premium_offer');
  assert.equal(flag.severity, 'info');
  assert.match(flag.message, /₦4,000\) is ₦8,500 below its ₦12,500 minimum/);
});
