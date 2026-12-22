const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const User = require('../src/models/User');
const Offer = require('../src/models/Offer');
const Order = require('../src/models/Order');
const { redis } = require('../src/db/redis');
const { offerOrder } = require('../src/modules/dispatch/service');

before(h.boot);
after(h.shutdown);
// Each test starts with no riders online and no leftover orders.
beforeEach(async () => {
  await Promise.all([Order.deleteMany({}), Offer.deleteMany({})]);
  await redis.del('riders:geo', 'riders:seen');
});

const north = (km) => ({ lat: h.near.lat + km / 111, lng: h.near.lng });
const firstOffer = (rider) => h.waitFor(async () => (await h.offers(rider))[0]);

test('M4: nearest rider first; after timeout the next one; late accept rejected', async () => {
  const a = await h.actors(2);
  const [close, far] = a.riders;
  await h.ping(close, north(0.2));
  await h.ping(far, north(2));
  const order = await h.readyOrder(a.customers[0], a.restaurants[0]);
  const offer = await firstOffer(close);
  assert.equal(offer.order_id, order.id);
  assert.equal((await h.offers(far)).length, 0);

  const second = await h.waitFor(async () => {
    await h.ping(far, north(2));
    return (await h.offers(far))[0];
  });
  const late = await h.accept(close, offer);
  assert.equal(late.status, 409);
  assert.equal(late.body.error.code, 'OFFER_EXPIRED');
  assert.equal((await h.accept(far, second)).status, 200);
  assert.equal((await h.accept(far, second)).status, 200); // double tap is harmless
  assert.equal((await User.findById(close.id)).load, 0);
  assert.equal((await User.findById(far.id)).load, 1);
});

test('M4: parallel dispatch of one order makes exactly one offer', async () => {
  const a = await h.actors(5);
  const order = await h.readyOrder(a.customers[0], a.restaurants[0]); // nobody online yet
  await Promise.all(a.riders.map((r) => h.ping(r)));
  await Promise.all(Array.from({ length: 25 }, () => offerOrder(order.id)));
  assert.equal(await Offer.countDocuments({ orderId: order.id, status: 'PENDING' }), 1);
  const loads = await User.find({ _id: { $in: a.riders.map((r) => r.id) } });
  assert.equal(loads.reduce((s, u) => s + u.load, 0), 1);
});

test('M4: capacity is never exceeded and parallel accepts have one winner', async () => {
  const a = await h.actors(2, 1, 1, 2);
  await Promise.all(a.riders.map((r) => h.ping(r)));
  const orders = await Promise.all(Array.from({ length: 10 }, () => h.readyOrder(a.customers[0], a.restaurants[0])));
  await h.waitFor(async () => (await Offer.countDocuments({ status: 'PENDING', riderId: { $in: a.riders.map((r) => r.id) } })) === 4);

  let accepted = 0;
  for (const rider of a.riders) {
    for (const offer of await h.offers(rider)) {
      const results = await Promise.all([h.accept(rider, offer), h.accept(rider, offer), h.accept(rider, offer)]);
      if (results.some((r) => r.status === 200)) accepted += 1;
    }
  }
  assert.equal(accepted, 4);
  for (const rider of a.riders) assert.equal((await User.findById(rider.id)).load, 2);
  const assigned = await Offer.find({ orderId: { $in: orders.map((o) => o.id) }, status: 'ACCEPTED' });
  assert.equal(new Set(assigned.map((o) => String(o.orderId))).size, assigned.length);

  // Delivering frees a slot, so a waiting order gets offered.
  const rider = a.riders[0];
  const mine = (await h.api('GET', `/api/riders/${rider.id}/orders`, { token: rider.token })).body.orders;
  await h.setStatus(rider, mine[0], 'PICKED_UP');
  assert.equal((await h.setStatus(rider, mine[0], 'DELIVERED')).status, 200);
  await h.waitFor(async () => {
    await h.ping(rider);
    return (await h.offers(rider)).length === 1;
  });
});

test('bonus: two orders on the same route are batched to one rider', async () => {
  const a = await h.actors(2);
  const [first, second] = a.riders;
  await h.ping(first, north(0.3));
  const one = await h.readyOrder(a.customers[0], a.restaurants[0]);
  await h.accept(first, await firstOffer(first));
  await h.ping(second, north(0.1)); // a little nearer, but empty
  await h.ping(first, north(0.3));
  const two = await h.readyOrder(a.customers[0], a.restaurants[0]);
  const offer = await firstOffer(first);
  assert.equal(offer.order_id, two.id);
  assert.notEqual(one.id, two.id);
});

test('M3: a silent rider goes offline', async () => {
  const a = await h.actors(1);
  await h.ping(a.riders[0]);
  assert.equal(await redis.zcard('riders:geo'), 1);
  await h.waitFor(async () => (await redis.zcard('riders:geo')) === 0, 8000);
});

test('M5: SSE sends snapshot, status, location and ETA', async () => {
  const a = await h.actors(1);
  const rider = a.riders[0];
  await h.ping(rider, north(1));
  const order = await h.readyOrder(a.customers[0], a.restaurants[0]);
  const stop = new AbortController();
  const res = await fetch(`${h.base()}/api/orders/${order.id}/track`, {
    headers: { Authorization: `Bearer ${a.customers[0].token}` },
    signal: stop.signal,
  });
  let text = '';
  const reading = (async () => {
    for await (const chunk of res.body) text += Buffer.from(chunk).toString();
  })().catch(() => {});

  await h.accept(rider, await firstOffer(rider));
  await h.waitFor(() => text.includes('"rider_id":"' + rider.id));
  await h.ping(rider, north(0.5));
  await h.waitFor(() => text.includes('event: location'));
  await h.setStatus(rider, order, 'PICKED_UP');
  await h.setStatus(rider, order, 'DELIVERED');
  await reading; // server closes the stream after delivery
  stop.abort();
  assert.match(text, /event: snapshot/);
  assert.match(text, /"status":"DELIVERED"/);
  assert.match(text, /"eta_seconds":\d+/);
});
