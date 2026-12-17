require('reflect-metadata');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SupplementController } = require('../src/controllers/supplement.controller');
const { SupplementService } = require('../src/services/supplement.service');
const { SupplementRepository } = require('../src/repositories/supplement.repository');

function createController(items) {
  const prisma = {
    supplement: {
      findMany: async ({ where, skip = 0, take } = {}) => {
        const filtered = items
          .filter((item) => (where?.userId ? item.userId === where.userId : true))
          .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
        return typeof take === 'number' ? filtered.slice(skip, skip + take) : filtered;
      },
      count: async ({ where } = {}) =>
        items.filter((item) => (where?.userId ? item.userId === where.userId : true)).length,
    },
  };

  const repository = new SupplementRepository(prisma);
  const service = new SupplementService(repository);
  const container = {
    get: (token) => {
      if (token === SupplementService) return service;
      throw new Error(`Unexpected token: ${String(token)}`);
    },
  };

  return new SupplementController(container);
}

function createResponse() {
  const response = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.payload = body;
      return this;
    },
  };
  return response;
}

function buildSupplements(count, userId) {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    userId,
    name: `Medication ${index + 1}`,
    price: 1500,
    stock: 20,
    createdAt: new Date(Date.UTC(2026, 0, index + 1)),
    user: { id: userId, firstName: 'Jane', lastName: 'Doe', email: 'jane@example.com', role: 'principal' },
  }));
}

test('getUserSupplements returns all medications for a principal beyond 10 items', async () => {
  const items = [...buildSupplements(15, 42), ...buildSupplements(3, 99).map((item) => ({ ...item, id: item.id + 100 }))];
  const controller = createController(items);
  const res = createResponse();

  await controller.getUserSupplements(
    { user: { id: 42, role: 'Principal' }, query: {} },
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.success, true);
  assert.equal(res.payload.data.supplements.length, 15);
  assert.equal(res.payload.data.supplements[0].id, 15);
  assert.equal(res.payload.data.supplements[14].id, 1);
});

test('getUserSupplements rejects non-principal and non-wholesaler roles', async () => {
  const controller = createController(buildSupplements(3, 42));
  const res = createResponse();

  await controller.getUserSupplements(
    { user: { id: 42, role: 'benfek' }, query: {} },
    res,
  );

  assert.equal(res.statusCode, 403);
  assert.equal(res.payload.success, false);
});

test('getSupplements normalizes invalid pagination params and caps limit at 100', async () => {
  const controller = createController(buildSupplements(25, 42));
  const res = createResponse();

  await controller.getSupplements(
    { user: { id: 42, role: 'principal' }, query: { page: 'bad', limit: '999' } },
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.data.supplements.length, 25);
  assert.equal(res.payload.data.meta.page, 1);
  assert.equal(res.payload.data.meta.limit, 100);
  assert.equal(res.payload.data.meta.total, 25);
});
