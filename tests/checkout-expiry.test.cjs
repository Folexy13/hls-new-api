require('reflect-metadata');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PaystackController } = require('../src/controllers/paystack.controller');
const { PaystackService } = require('../src/services/paystack.service');

const DAY = 86400000;
const inDays = (n) => new Date(Date.now() + n * DAY);

async function checkout(t, method, expiries, stock = [], repeat = 1) {
  const products = expiries.map((expiryDate, i) => ({ id: i + 1, name: `Product ${i + 1}`, price: 500, expiryDate, stock: stock[i] ?? 2 * repeat }));
  const items = Array.from({ length: repeat }, () => products.map((p) => ({ supplementId: p.id, quantity: 2, supplement: { id: p.id, name: p.name, price: p.price } }))).flat();
  const calls = { orders: 0, payments: 0, charged: [] };
  const prisma = {
    supplement: { findMany: async ({ where }) => products.filter((p) => where.id.in.includes(p.id)) },
    quizCode: { findMany: async () => [{ code: 'A' }] },
    researcherPack: { findFirst: async () => ({ id: 9, packId: 'economic', packName: 'Economic', quizCode: 'A', items }) },
  };
  const order = async () => { calls.orders++; return { id: 4, orderNumber: 'O-4' }; };
  const cart = { getCart: async () => ({ id: 3, items }), getCartTotal: async () => items.reduce((sum, i) => sum + i.quantity * i.supplement.price, 0) };
  const orders = { createOrderFromCart: order, create: order, addOrderItem: async () => ({}) };
  const payments = { upsertPaymentByOrderId: async () => { calls.payments++; } };
  t.mock.method(PaystackService, 'initializeTransaction', async ({ amount }) => { calls.charged.push(amount); return { data: { reference: 'r', authorization_url: 'u' } }; });
  // Dependencies are set by name so the test does not depend on constructor order.
  const controller = new PaystackController({}, prisma, {}, payments, {}, {}, {}, {}, {});
  Object.assign(controller, { prisma, cartService: cart, orderRepository: orders, paystackRepository: payments });
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await controller[method]({ user: { id: 2, email: 'b@example.com' }, body: { packId: 'economic', shippingAddress: '1 Test Street, Lagos' } }, res);
  t.mock.restoreAll();
  return { res, calls };
}

for (const method of ['checkoutFromCart', 'checkoutPack']) {
  test(`${method} refuses expired products before creating an order or payment`, async (t) => {
    for (const expired of [inDays(-1), new Date(Date.now() - 1000)]) {
      const { res, calls } = await checkout(t, method, [inDays(30), expired, null]);
      assert.equal(res.statusCode, 409);
      assert.match(res.body.message, /expired.*Product 2/i);
      assert.doesNotMatch(res.body.message, /Product [13]/);
      assert.deepEqual(calls, { orders: 0, payments: 0, charged: [] });
    }
  });

  test(`${method} refuses more than the stock before creating an order or payment`, async (t) => {
    const none = { orders: 0, payments: 0, charged: [] };
    for (const [stock, message] of [[1, /Product 2 \(1 left, 2 requested\)/], [0, /Product 2 \(0 left/], [-3, /Product 2 \(0 left/]]) {
      const { res, calls } = await checkout(t, method, [null, null], [2, stock]);
      assert.equal(res.statusCode, 409);
      assert.match(res.body.message, message);
      assert.doesNotMatch(res.body.message, /Product 1/); // exactly enough
      assert.deepEqual(calls, none);
    }
    // The same product on two lines counts together
    const twice = await checkout(t, method, [null], [3], 2);
    assert.match(twice.res.body.message, /3 left, 4 requested/);
    assert.deepEqual(twice.calls, none);
  });

  test(`${method} still accepts products in date or with no expiry date`, async (t) => {
    const { res, calls } = await checkout(t, method, [inDays(1), null]);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(calls, { orders: 1, payments: 1, charged: [200000] });
  });
}
