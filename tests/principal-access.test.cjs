require('reflect-metadata');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Container } = require('inversify');
const { PrincipalController } = require('../src/controllers/principal.controller');

const account = (id) => ({ id, email: `p${id}@example.com`, accountNumber: `000${id}`, licenseNumber: `LIC-${id}` });

function harness() {
  const calls = [];
  const service = {
    getPrincipalById: async (id) => { calls.push(['get', id]); return account(id); },
    updatePrincipal: async (id) => { calls.push(['update', id]); return account(id); },
    deletePrincipal: async (id) => { calls.push(['delete', id]); return account(id); },
  };
  return { calls, controller: new PrincipalController(new Container(), service, {}, {}) };
}
async function call(controller, method, user, params = {}, body = {}) {
  const res = { statusCode: 200, headersSent: false, status(code) { this.statusCode = code; return this; }, json(payload) { this.body = payload; return this; }, setHeader() {}, getHeader() {} };
  await controller[method]({ user, params, body, query: { limit: '50' }, headers: {} }, res);
  return res;
}
const me = { id: 7, role: 'principal' };

test('DEF-0002: the principal list holds only the caller', async () => {
  const { controller } = harness();
  const res = await call(controller, 'getPrincipals', me);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.data.principals.map((p) => p.id), [7]);
});

test("DEF-0002: another principal's record cannot be read, changed or deleted", async () => {
  for (const method of ['getPrincipalById', 'updatePrincipal', 'deletePrincipal']) {
    for (const id of ['8', '7abc', '07', '']) {
      const { controller, calls } = harness();
      const res = await call(controller, method, me, { id });
      assert.equal(res.statusCode, 403, `${method} ${id}`);
      assert.deepEqual(calls, []);
      assert.ok(!JSON.stringify(res.body).includes('LIC-'));
    }
  }
});

test('DEF-0002: a principal can still use their own record, and other roles cannot', async () => {
  for (const [method, action] of [['getPrincipalById', 'get'], ['updatePrincipal', 'update'], ['deletePrincipal', 'delete']]) {
    const { controller, calls } = harness();
    assert.equal((await call(controller, method, me, { id: '7' })).statusCode, 200, method);
    assert.deepEqual(calls, [[action, 7]]);
    assert.equal((await call(controller, method, { id: 7, role: 'benfek' }, { id: '7' })).statusCode, 403);
  }
});

test('POST /principals creates an account only for a signed-in admin', async () => {
  const express = require('express');
  const { sign } = require('jsonwebtoken');
  const { config } = require('../src/config/config');
  const { AuthGuard } = require('../src/middlewares/auth.guard');
  const { createPrincipalRoutes } = require('../src/routes/principal.routes');
  const created = [];
  const controller = new PrincipalController(new Container(), { createPrincipal: async (data) => { created.push(data.email); return account(9); } }, {}, {});
  const container = { get: (key) => (key === AuthGuard ? new AuthGuard() : key === PrincipalController ? controller : {}) };
  const app = express().use(express.json()).use('/principals', createPrincipalRoutes(container));
  const server = await new Promise((done) => { const s = app.listen(0, '127.0.0.1', () => done(s)); });
  const secret = config.jwtSecret;
  config.jwtSecret = 'test-only-secret';
  try {
    const post = async (authorization) => (await fetch(`http://127.0.0.1:${server.address().port}/principals`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(authorization && { authorization }) },
      body: JSON.stringify({ email: 'new@example.com', password: 'Strong@123', firstName: 'New', lastName: 'Principal', phone: '08000000001' }),
    })).status;
    const as = (role) => `Bearer ${sign({ userId: 1, role, email: 'a@example.com' }, 'test-only-secret')}`;
    assert.equal(await post(), 401);
    assert.equal(await post('Bearer forged'), 401);
    for (const role of ['principal', 'benfek', 'wholesaler', 'researcher']) assert.equal(await post(as(role)), 403, role);
    assert.deepEqual(created, []);
    assert.equal(await post(as('admin')), 201);
    assert.deepEqual(created, ['new@example.com']);
  } finally {
    config.jwtSecret = secret;
    server.closeAllConnections(); server.close();
  }
});
