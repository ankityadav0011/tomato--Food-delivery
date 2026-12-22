const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

let a;
before(async () => {
  await h.boot();
  a = await h.actors(0, 1, 2);
});
after(h.shutdown);

test('M1: auth, roles, validation and one error format', async () => {
  const reg = await h.api('POST', '/api/auth/register', { body: { name: 'A', email: 'a@x.com', password: 'password123', role: 'customer' } });
  assert.equal(reg.status, 201);
  assert.equal((await h.api('POST', '/api/auth/login', { body: { email: 'a@x.com', password: 'password123' } })).status, 200);
  const admin = await h.api('POST', '/api/auth/register', { body: { name: 'B', email: 'b@x.com', password: 'password123', role: 'admin' } });
  assert.equal(admin.status, 400);
  assert.equal(admin.body.error.code, 'VALIDATION_ERROR');
  assert.equal((await h.api('GET', '/api/orders/000000000000000000000000')).body.error.code, 'UNAUTHENTICATED');
  assert.equal((await h.createOrder(a.restaurants[0], a.restaurants[0])).status, 403);
  assert.equal((await h.api('POST', '/api/auth/login', { body: '{bad' })).body.error.code, 'INVALID_JSON');
  assert.equal((await h.api('GET', '/docs/')).status, 200);
});

test('M2: 20 parallel requests with one key create exactly one order', async () => {
  const results = await Promise.all(Array.from({ length: 20 }, () => h.createOrder(a.customers[0], a.restaurants[0], 'same-key')));
  assert.deepEqual([...new Set(results.map((r) => r.status))], [201]);
  assert.equal(new Set(results.map((r) => r.body.id)).size, 1);
  assert.equal(results[0].body.total, 440);
  const changed = await h.api('POST', '/api/orders', {
    token: a.customers[0].token,
    headers: { 'Idempotency-Key': 'same-key' },
    body: { restaurant_id: a.restaurants[0].id, items: [{ name: 'Masala Dosa' }] },
  });
  assert.equal(changed.status, 422);
});

test('M2 + M6: illegal moves rejected; unpaid orders cannot be accepted', async () => {
  const [customer, other] = a.customers;
  const restaurant = a.restaurants[0];
  const order = (await h.createOrder(customer, restaurant)).body;
  assert.equal((await h.setStatus(restaurant, order, 'READY')).body.error.code, 'ILLEGAL_TRANSITION');
  assert.equal((await h.setStatus(restaurant, order, 'ACCEPTED')).body.error.code, 'PAYMENT_REQUIRED');
  assert.equal((await h.setStatus(other, order, 'CANCELLED')).status, 403);
  assert.equal((await h.api('GET', `/api/orders/${order.id}`, { token: other.token })).status, 403);
  await h.webhook(order);
  assert.equal((await h.setStatus(restaurant, order, 'ACCEPTED')).status, 200);
  assert.equal((await h.setStatus(customer, order, 'CANCELLED')).status, 403);
  const cancelled = await h.setStatus(restaurant, order, 'CANCELLED');
  assert.equal(cancelled.body.payment_status, 'REFUND_DUE');
  assert.equal((await h.setStatus(restaurant, order, 'ACCEPTED')).status, 409);
});

test('M6: forged, stale, replayed and wrong-amount webhooks', async () => {
  const order = (await h.createOrder(a.customers[0], a.restaurants[0])).body;
  const read = async () => (await h.api('GET', `/api/orders/${order.id}`, { token: a.customers[0].token })).body;
  assert.equal((await h.webhook(order, { secret: 'wrong' })).status, 401);
  assert.equal((await h.webhook(order, { t: Math.floor(Date.now() / 1000) - 3600 })).status, 400);
  assert.equal((await h.webhook(order, { amount: 1 })).status, 422);
  assert.equal((await read()).payment_status, 'PENDING');
  const both = await Promise.all([h.webhook(order, { id: 'evt_1' }), h.webhook(order, { id: 'evt_1' })]);
  assert.deepEqual(both.map((r) => r.body.duplicate === true).sort(), [false, true]);
  assert.equal((await read()).payment_status, 'PAID');
});

test('M7: support answers from real data only', async () => {
  const [me, other] = a.customers;
  const order = (await h.createOrder(me, a.restaurants[0])).body;
  const ask = (who, body) => h.api('POST', '/api/support/ask', { token: who.token, body });
  const res = await ask(me, { question: 'why is it late?', order_id: order.id });
  assert.equal(res.body.order.status, 'PLACED');
  assert.equal(res.body.delay_reason, 'PAYMENT_PENDING');
  assert.doesNotMatch(res.body.answer, /delivered|picked/i);
  assert.equal((await ask(other, { question: 'where is it?', order_id: order.id })).status, 404);
  const { isGrounded } = require('../src/modules/support/service');
  assert.equal(isGrounded('Your food was delivered!', 'ACCEPTED'), false);
  assert.equal(isGrounded('Your order is on the way.', 'PICKED_UP'), true);
  const login = await h.api('POST', '/api/auth/login', { body: { email: 'admin@test.local', password: 'admin-password-1' } });
  const delays = await h.api('GET', '/api/admin/delays', { token: login.body.token });
  assert.ok(delays.body.summary.PAYMENT_PENDING >= 1);
});

test('bonus: rate limiting returns 429', async () => {
  const [me] = a.customers;
  const codes = [];
  for (let i = 0; i < 12; i += 1) codes.push((await h.api('POST', '/api/support/ask', { token: me.token, body: { question: 'where?' } })).status);
  assert.ok(codes.includes(429));
});
