/*
 * Load test: moving riders, many orders, and checks for double assignment and over-capacity.
 *   BASE_URL=http://localhost:3000 ORDERS=300 RIDERS=100 DURATION=120 npm run simulate
 * The target server needs ENABLE_EVAL_HOOKS=true.
 */
const crypto = require('crypto');

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const SECRET = process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test';
const ORDERS = Number(process.env.ORDERS || 200);
const RIDERS = Number(process.env.RIDERS || 100);
const DURATION = Number(process.env.DURATION || 120);
const CENTER = { lat: 28.6139, lng: 77.209 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = { created: 0, accepted: 0, delivered: 0, rejectedAccepts: 0, errors: {} };
const winners = new Map(); // orderId -> set of riders whose accept succeeded
let maxCarried = 0;
let overCapacity = 0;
let running = true;

async function call(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    body: typeof body === 'string' || body === undefined ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const fail = (where, res) => {
  const key = `${where}: ${res.status || ''} ${res.body?.error?.code || res.message || ''}`;
  stats.errors[key] = (stats.errors[key] || 0) + 1;
};

async function rider(actor) {
  const pos = { lat: CENTER.lat + (Math.random() - 0.5) * 0.01, lng: CENTER.lng + (Math.random() - 0.5) * 0.01 };
  const carried = new Set();
  let lastPing = 0;
  const jobs = [];

  const deliver = async (orderId) => {
    for (const status of ['PICKED_UP', 'DELIVERED']) {
      await sleep(4000 + Math.random() * 6000);
      if (status === 'DELIVERED') carried.delete(orderId); // the slot frees once delivery is sent
      const res = await call('POST', `/api/orders/${orderId}/status`, { token: actor.token, body: { status } });
      if (res.status !== 200) return fail(status, res);
    }
    stats.delivered += 1;
  };

  while (running) {
    try {
      if (Date.now() - lastPing >= 5000) {
        lastPing = Date.now();
        pos.lat += (Math.random() - 0.5) * 0.001;
        pos.lng += (Math.random() - 0.5) * 0.001;
        const res = await call('POST', `/api/riders/${actor.id}/location`, { token: actor.token, body: pos });
        if (res.status !== 200) fail('ping', res);
      }
      const list = await call('GET', `/api/riders/${actor.id}/offers`, { token: actor.token });
      for (const offer of list.body.offers || []) {
        const res = await call('POST', `/api/riders/${actor.id}/offers/${offer.offer_id}/accept`, { token: actor.token });
        if (res.status !== 200) {
          stats.rejectedAccepts += 1;
          continue;
        }
        if (!winners.has(offer.order_id)) winners.set(offer.order_id, new Set());
        winners.get(offer.order_id).add(actor.id);
        carried.add(offer.order_id);
        stats.accepted += 1;
        maxCarried = Math.max(maxCarried, carried.size);
        if (carried.size > actor.capacity) overCapacity += 1;
        jobs.push(deliver(offer.order_id).catch((e) => fail('deliver', e)));
      }
    } catch (err) {
      fail('rider', err);
    }
    await sleep(1000 + Math.random() * 300);
  }
  await Promise.all(jobs);
}

async function order(customer, restaurant, n) {
  try {
    const created = await call('POST', '/api/orders', {
      token: customer.token,
      headers: { 'Idempotency-Key': `sim-${Date.now()}-${n}` },
      body: { restaurant_id: restaurant.id, items: [{ name: 'Biryani', qty: 1 }] },
    });
    if (created.status !== 201) return fail('create', created);
    stats.created += 1;
    const { id, total } = created.body;
    const raw = JSON.stringify({ id: `evt_${id}`, type: 'payment.succeeded', data: { order_id: id, amount: total } });
    const t = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
    const paid = await call('POST', '/api/payments/webhook', { body: raw, headers: { 'X-Signature': `t=${t},v1=${v1}` } });
    if (paid.status !== 200) return fail('webhook', paid);
    for (const status of ['ACCEPTED', 'READY']) {
      const res = await call('POST', `/api/orders/${id}/status`, { token: restaurant.token, body: { status } });
      if (res.status !== 200) return fail(status, res);
    }
  } catch (err) {
    fail('order', err);
  }
}

async function main() {
  const res = await call('POST', '/api/eval/actors', {
    body: { riders: RIDERS, restaurants: 20, customers: 50, near: CENTER, rider_capacity: 2 },
  });
  if (res.status !== 201) throw new Error(`Cannot create actors (${res.status}). Is ENABLE_EVAL_HOOKS=true?`);
  const { riders, restaurants, customers } = res.body;
  const riderLoops = riders.map(rider);
  await sleep(2000);

  const started = Date.now();
  const report = setInterval(() => console.log(`t=${Math.round((Date.now() - started) / 1000)}s`, stats.created, 'created', stats.accepted, 'assigned', stats.delivered, 'delivered'), 10000);
  const pending = [];
  for (let n = 0; n < ORDERS; n += 1) {
    pending.push(order(customers[n % customers.length], restaurants[n % restaurants.length], n));
    await sleep((DURATION * 1000) / ORDERS);
  }
  await Promise.all(pending);
  const deadline = Date.now() + 120000;
  while (stats.delivered < stats.created && Date.now() < deadline) await sleep(1000);
  running = false;
  await Promise.all(riderLoops);
  clearInterval(report);

  const doubles = [...winners.values()].filter((s) => s.size > 1).length;
  console.log('\nRESULT', { ...stats, doubleAssignments: doubles, maxCarriedByOneRider: maxCarried, overCapacity });
  process.exit(doubles || overCapacity ? 1 : 0);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
