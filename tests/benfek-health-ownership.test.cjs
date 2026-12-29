require('reflect-metadata');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Container } = require('inversify');
const { QuizCodeController } = require('../src/controllers/quizcode.controller');
const { QuizCodeRepository } = require('../src/repositories/quizcode.repository');

// Benfek 1 belongs to principal 7, Benfek 2 to principal 8.
async function call(method, user, id, body = { allergies: ['Peanuts'], hasCurrentCondition: false }) {
  const rows = [{ id: 1, createdBy: 7, benfekName: 'Mine' }, { id: 2, createdBy: 8, benfekName: 'Theirs' }];
  const writes = [];
  const prisma = { quizCode: {
    findFirst: async ({ where }) => rows.find((row) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
    update: async ({ where, data }) => { writes.push([where.id, data]); return { ...rows.find((row) => row.id === where.id), ...data }; },
    delete: async ({ where }) => { writes.push([where.id, 'deleted']); return rows.find((row) => row.id === where.id); },
  } };
  const controller = new QuizCodeController(new Container(), new QuizCodeRepository(prisma), prisma, {}, {}, {}, {});
  const res = { statusCode: 200, headersSent: false, status(code) { this.statusCode = code; return this; }, json(payload) { this.body = payload; return this; }, setHeader() {}, getHeader() {} };
  await controller[method]({ user, params: { id }, body, query: {}, headers: {} }, res);
  return { res, writes };
}
const update = (...args) => call('updateBenfekHealthDetails', ...args);
const remove = (...args) => call('deleteQuizCode', ...args);
const me = { id: 7, role: 'principal' };

test('a principal can update their own Benfek, and cannot move it to someone else', async () => {
  const { res, writes } = await update(me, '1', { allergies: ['Peanuts'], hasCurrentCondition: false, createdBy: 8 });
  assert.equal(res.statusCode, 200);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], 1);
  assert.deepEqual(writes[0][1].allergies, ['Peanuts']);
  assert.equal(writes[0][1].hasCurrentCondition, false);
  assert.ok(!('createdBy' in writes[0][1]));
});

test("another principal's Benfek looks the same as a missing one and is not changed", async () => {
  const theirs = await update(me, '2');
  const missing = await update(me, '999');
  assert.equal(theirs.res.statusCode, 404);
  assert.equal(missing.res.statusCode, 404);
  assert.equal(theirs.res.body.message, missing.res.body.message);
  assert.ok(!JSON.stringify(theirs.res.body).includes('Theirs'));
  assert.deepEqual([...theirs.writes, ...missing.writes], []);
});

test('malformed ids and other roles are refused without a write', async () => {
  for (const id of ['1abc', '1.5', '-1', '0', '', 'abc']) {
    const { res, writes } = await update(me, id);
    assert.equal(res.statusCode, 400, id);
    assert.deepEqual(writes, []);
  }
  for (const role of ['benfek', 'wholesaler', 'researcher', 'admin']) {
    const { res, writes } = await update({ id: 7, role }, '1');
    assert.equal(res.statusCode, 403, role);
    assert.deepEqual(writes, []);
  }
});

test('a principal can delete only their own Benfek', async () => {
  const mine = await remove(me, '1');
  assert.equal(mine.res.statusCode, 200);
  assert.deepEqual(mine.writes, [[1, 'deleted']]);

  const theirs = await remove(me, '2');
  const missing = await remove(me, '999');
  assert.equal(theirs.res.statusCode, 404);
  assert.equal(missing.res.statusCode, 404);
  assert.equal(theirs.res.body.message, missing.res.body.message);
  assert.deepEqual([...theirs.writes, ...missing.writes], []);
});

test('deleting with a malformed id or another role is refused', async () => {
  for (const id of ['1abc', '1.5', '-1', '0', '', 'abc']) {
    const { res, writes } = await remove(me, id);
    assert.equal(res.statusCode, 400, id);
    assert.deepEqual(writes, []);
  }
  for (const role of ['benfek', 'wholesaler', 'researcher', 'admin']) {
    const { res, writes } = await remove({ id: 7, role }, '1');
    assert.equal(res.statusCode, 403, role);
    assert.deepEqual(writes, []);
  }
});
