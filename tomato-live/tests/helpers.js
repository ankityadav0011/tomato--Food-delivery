// Environment must be set BEFORE the app is required.
Object.assign(process.env, {
  PORT: '0',
  MONGO_URL: process.env.TEST_MONGO_URL || 'mongodb://127.0.0.1:27017/tomato_test?replicaSet=rs0',
  REDIS_URL: process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6379/1',
  ENABLE_EVAL_HOOKS: 'true',
  OFFER_TIMEOUT_MS: '2000',
  SWEEP_MS: '300',
  RIDER_SILENT_MS: '4000',
  SUPPORT_RATE_LIMIT_PER_MIN: '8',
  ADMIN_EMAIL: 'admin@test.local',
  ADMIN_PASSWORD: 'admin-password-1',
  GEMINI_API_KEY: '',
});
const { start } = require('../src/server');
const { redis } = require('../src/db/redis');
const { mongoose } = require('../src/db/mongo');
const { sign } = require('../src/modules/payments/routes');

let app;
let base;
async function boot() {
  await redis.flushdb();
  app = await start();
  if (!app.server.listening) await new Promise((r) => app.server.once('listening', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
}
async function shutdown() {
  await mongoose.connection.dropDatabase();
  await app.stop();
}

async function api(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text && text.startsWith('{') ? JSON.parse(text) : text };
}

const near = { lat: 28.6139, lng: 77.209 };
const actors = async (riders, restaurants = 1, customers = 1, capacity = 2, at = near) =>
  (await api('POST', '/api/eval/actors', { body: { riders, restaurants, customers, near: at, rider_capacity: capacity } })).body;

const createOrder = (customer, restaurant, key = `k-${Math.random()}`) =>
  api('POST', '/api/orders', {
    token: customer.token,
    headers: { 'Idempotency-Key': key },
    body: { restaurant_id: restaurant.id, items: [{ name: 'Biryani', qty: 2 }] },
  });

function webhook(order, { id = `evt_${Math.random()}`, amount = order.total, t = Math.floor(Date.now() / 1000), secret } = {}) {
  const raw = JSON.stringify({ id, type: 'payment.succeeded', data: { order_id: order.id, amount } });
  return api('POST', '/api/payments/webhook', { body: raw, headers: { 'X-Signature': `t=${t},v1=${sign(t, raw, secret)}` } });
}

const setStatus = (actor, order, status) => api('POST', `/api/orders/${order.id}/status`, { token: actor.token, body: { status } });
const ping = (rider, at = near) => api('POST', `/api/riders/${rider.id}/location`, { token: rider.token, body: at });
const offers = async (rider) => (await api('GET', `/api/riders/${rider.id}/offers`, { token: rider.token })).body.offers;
const accept = (rider, offer) => api('POST', `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, { token: rider.token });

async function readyOrder(customer, restaurant) {
  const order = (await createOrder(customer, restaurant)).body;
  await webhook(order);
  await setStatus(restaurant, order, 'ACCEPTED');
  await setStatus(restaurant, order, 'READY');
  return order;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await sleep(100);
  }
  throw new Error('waitFor timed out');
}

module.exports = { boot, shutdown, api, actors, createOrder, webhook, setStatus, ping, offers, accept, readyOrder, sleep, waitFor, near, base: () => base };
