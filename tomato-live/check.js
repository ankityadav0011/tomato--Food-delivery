// Checks every requirement against a running backend.  Run: node check.js
// Other server: set BASE_URL=https://your-app.onrender.com
const crypto = require('crypto');

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const SECRET = process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;

const check = (name, ok, info = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && info ? `  -> ${info}` : ''}`);
};

async function api(method, path, { as, body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(as && { Authorization: `Bearer ${as.token}` }), ...headers },
    body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: data, code: data.error?.code };
}

// A random spot, so riders and orders from earlier runs do not interfere.
const spot = () => ({ lat: 8 + Math.random() * 20, lng: 70 + Math.random() * 15 });
const north = (p, km) => ({ lat: p.lat + km / 111, lng: p.lng });

async function world(riders = 2) {
  const near = spot();
  const res = await api('POST', '/api/eval/actors', { body: { riders, restaurants: 1, customers: 2, near, rider_capacity: 2 } });
  if (res.status !== 201) throw new Error('Cannot create test users. Is ENABLE_EVAL_HOOKS=true in .env?');
  const w = res.body;
  return { near, riders: w.riders, restaurant: w.restaurants[0], customer: w.customers[0], other: w.customers[1] };
}

const create = (w, key = crypto.randomUUID()) =>
  api('POST', '/api/orders', { as: w.customer, headers: { 'Idempotency-Key': key }, body: { restaurant_id: w.restaurant.id, items: [{ name: 'Biryani', qty: 1 }] } });

function pay(order, { id = `evt_${crypto.randomUUID()}`, secret = SECRET, t = Math.floor(Date.now() / 1000) } = {}) {
  const raw = JSON.stringify({ id, type: 'payment.succeeded', data: { order_id: order.id, amount: order.total } });
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return api('POST', '/api/payments/webhook', { body: raw, headers: { 'X-Signature': `t=${t},v1=${v1}` } });
}

const status = (as, order, value) => api('POST', `/api/orders/${order.id}/status`, { as, body: { status: value } });
const ping = (rider, at) => api('POST', `/api/riders/${rider.id}/location`, { as: rider, body: at });
const accept = (rider, offer) => api('POST', `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, { as: rider });

async function offerFor(rider, order, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const res = await api('GET', `/api/riders/${rider.id}/offers`, { as: rider });
    const found = res.body.offers?.find((o) => o.order_id === order.id);
    if (found) return found;
    await sleep(500);
  }
  return null;
}

async function ready(w) {
  const order = (await create(w)).body;
  await pay(order);
  await status(w.restaurant, order, 'ACCEPTED');
  await status(w.restaurant, order, 'READY');
  return order;
}

async function main() {
  console.log(`Checking ${BASE} (takes about 2 minutes)\n`);
  const w = await world(2);

  console.log('M1 Auth and errors');
  check('docs page opens', (await fetch(`${BASE}/docs/`)).ok);
  const email = `t${Date.now()}@test.com`;
  const account = { name: 'T', email, password: 'password123', role: 'customer' };
  check('register', (await api('POST', '/api/auth/register', { body: account })).status === 201);
  check('login', Boolean((await api('POST', '/api/auth/login', { body: { email, password: 'password123' } })).body.token));
  check('wrong password rejected', (await api('POST', '/api/auth/login', { body: { email, password: 'nope' } })).status === 401);
  check('no token rejected', (await api('GET', '/api/orders')).code === 'UNAUTHENTICATED');
  check('wrong role rejected', (await create({ ...w, customer: w.restaurant })).status === 403);
  check('bad input rejected', (await api('POST', '/api/auth/register', { body: {} })).code === 'VALIDATION_ERROR');

  console.log('\nM2 Orders and state machine');
  const key = crypto.randomUUID();
  const same = await Promise.all([1, 2, 3, 4, 5].map(() => create(w, key)));
  check('same Idempotency-Key gives one order', new Set(same.map((r) => r.body.id)).size === 1 && Boolean(same[0].body.id));
  const order = same[0].body;
  check('order has id, status, total', order.status === 'PLACED' && order.total > 0);
  check('skipping a state is rejected', (await status(w.restaurant, order, 'READY')).code === 'ILLEGAL_TRANSITION');
  check('cannot accept before payment', (await status(w.restaurant, order, 'ACCEPTED')).code === 'PAYMENT_REQUIRED');
  check('another customer cannot see it', (await api('GET', `/api/orders/${order.id}`, { as: w.other })).status === 403);

  console.log('\nM6 Payment webhook');
  check('forged signature rejected', (await pay(order, { secret: 'wrong' })).status === 401);
  check('old timestamp rejected', (await pay(order, { t: Math.floor(Date.now() / 1000) - 3600 })).status === 400);
  check('valid payment accepted', (await pay(order, { id: `evt_${order.id}` })).status === 200);
  check('replayed event has no effect', (await pay(order, { id: `evt_${order.id}` })).body.duplicate === true);

  console.log('\nM7 AI support');
  const ai = await api('POST', '/api/support/ask', { as: w.customer, body: { question: 'where is my order?', order_id: order.id } });
  check('answers with the real status', ai.body.order?.status === 'PLACED', JSON.stringify(ai.body));
  check('gives a delay reason', Boolean(ai.body.delay_reason));
  console.log(`      answer source: ${ai.body.source} (llm = Gemini works, template = no AI used)`);

  console.log('\nM4 Dispatch (includes a 30 second timeout)');
  const [close, far] = w.riders;
  await ping(close, north(w.near, 0.2));
  await ping(far, north(w.near, 2));
  await status(w.restaurant, order, 'ACCEPTED');
  await status(w.restaurant, order, 'READY');
  const first = await offerFor(close, order);
  check('nearest rider gets the offer', Boolean(first));
  const keepAlive = setInterval(() => ping(far, north(w.near, 2)), 5000);
  const second = await offerFor(far, order, 45000);
  clearInterval(keepAlive);
  check('after timeout the next rider gets it', Boolean(second));
  if (first) check('late accept rejected', (await accept(close, first)).status === 409);

  console.log('\nM5 Live tracking');
  const stop = new AbortController();
  const stream = await fetch(`${BASE}/api/orders/${order.id}/track`, { headers: { Authorization: `Bearer ${w.customer.token}` }, signal: stop.signal });
  let events = '';
  (async () => { for await (const chunk of stream.body) events += Buffer.from(chunk).toString(); })().catch(() => {});
  check('rider can accept', Boolean(second) && (await accept(far, second)).status === 200);
  await sleep(1000);
  await ping(far, north(w.near, 1));
  await sleep(1500);
  await status(far, order, 'PICKED_UP');
  await status(far, order, 'DELIVERED');
  await sleep(1500);
  stop.abort();
  check('snapshot event', events.includes('event: snapshot'));
  check('rider location event', events.includes('event: location'));
  check('status event reaches DELIVERED', events.includes('"status":"DELIVERED"'));
  check('ETA included', /"eta_seconds":\d+/.test(events));

  console.log('\nM4 Capacity');
  const c = await world(1);
  await ping(c.riders[0], c.near);
  const orders = [await ready(c), await ready(c), await ready(c)];
  await sleep(6000);
  const held = (await api('GET', `/api/riders/${c.riders[0].id}/offers`, { as: c.riders[0] })).body.offers || [];
  check('rider with capacity 2 never gets 3', held.length === 2, `got ${held.length} of ${orders.length}`);

  console.log('\nBonus');
  const b = await world(2);
  const [one, two] = b.riders;
  await ping(one, north(b.near, 0.3));
  const o1 = await ready(b);
  const f1 = await offerFor(one, o1);
  if (f1) await accept(one, f1);
  await ping(two, north(b.near, 0.1));
  await ping(one, north(b.near, 0.3));
  const o2 = await ready(b);
  check('batching: second order goes to the same rider', Boolean(await offerFor(one, o2)));
  const codes = [];
  for (let i = 0; i < 25; i += 1) codes.push((await api('POST', '/api/support/ask', { as: b.other, body: {} })).status);
  check('rate limiting returns 429', codes.includes(429));
  const admin = await api('POST', '/api/auth/login', { body: { email: process.env.ADMIN_EMAIL || 'admin@example.com', password: process.env.ADMIN_PASSWORD || 'change-me-please' } });
  if (admin.body.token) {
    check('admin delay report', (await api('GET', '/api/admin/delays', { as: admin.body })).status === 200);
    check('surge report', (await api('GET', '/api/admin/surge', { as: admin.body })).status === 200);
  } else console.log('SKIP  admin checks (set ADMIN_EMAIL and ADMIN_PASSWORD to your .env values)');

  console.log('\nM3 Offline riders (waits 65 seconds)');
  const s = await world(1);
  await ping(s.riders[0], s.near);
  await sleep(65000);
  const late = await ready(s);
  check('silent rider gets no offer', !(await offerFor(s.riders[0], late, 6000)));

  console.log(failed ? `\n${failed} check(s) FAILED` : '\nALL CHECKS PASSED');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(`Stopped: ${err.message}. Is the backend running at ${BASE}?`);
  process.exit(1);
});