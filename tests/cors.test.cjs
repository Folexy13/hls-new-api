const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const express = require('express');
const cors = require('cors');

// Read the actual middleware options without booting database connections or scheduled workers.
const source = fs.readFileSync(path.join(__dirname, '../src/app.ts'), 'utf8');
const ast = ts.createSourceFile('app.ts', source, ts.ScriptTarget.Latest, true);
let options;
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(ast) === 'cors')
    options = vm.runInNewContext(`(${node.arguments[0].getText(ast)})`);
  ts.forEachChild(node, visit);
}
visit(ast);

test('voucher cross-origin preflight permits idempotency, without allowing arbitrary origins or headers', async () => {
  assert.ok(options);
  const app = express(); app.use(cors(options)); app.use(express.json());
  let submissions = 0;
  app.post('/api/v2/voucher/tasks/1/submit', (req, res) => {
    submissions++;
    res.json({ key: req.get('Idempotency-Key') });
  });
  const server = await new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
  const url = `http://127.0.0.1:${server.address().port}/api/v2/voucher/tasks/1/submit`;
  try {
    for (const origin of ['http://localhost:7000', 'https://testing.hlsnigeria.com', 'https://hlsnigeria.com']) {
      const preflight = await fetch(url, { method: 'OPTIONS', headers: { Origin: origin,
        'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type,idempotency-key' } });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
      assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
      const allowed = preflight.headers.get('access-control-allow-headers').toLowerCase().split(',').map(value => value.trim());
      for (const header of ['authorization', 'content-type', 'idempotency-key']) assert.ok(allowed.includes(header));
      assert.ok(!allowed.includes('x-unapproved-header'));
      assert.equal(submissions, 0);
    }
    const denied = await fetch(url, { method: 'OPTIONS', headers: { Origin: 'https://untrusted.example',
      'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'idempotency-key' } });
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
    const sent = await fetch(url, { method: 'POST', headers: { Origin: 'http://localhost:7000',
      'Content-Type': 'application/json', 'Idempotency-Key': 'test-idempotency-key' }, body: '{}' });
    assert.equal(sent.status, 200); assert.equal((await sent.json()).key, 'test-idempotency-key');
    assert.equal(submissions, 1);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
