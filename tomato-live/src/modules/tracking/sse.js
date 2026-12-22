// Server-Sent Events: one long HTTP response; the server writes "event:" + "data:" blocks.
const Order = require('../../models/Order');
const { AppError } = require('../../utils/errors');
const { subscribe } = require('./events');
const { estimate } = require('./eta');
const { getPosition } = require('../riders/location.service');
const { assertOwner } = require('../orders/service');
const { orderView } = require('../orders/view');

const DONE = ['DELIVERED', 'CANCELLED'];

async function streamOrder(req, res) {
  let order = await Order.findById(req.params.id);
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
  assertOwner(order, req.user);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // stop proxies from holding events back
  });
  const send = (event, data) => !res.writableEnded && res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const unsubs = [];
  let riderId = null;
  let position = null;
  let timer;
  let closed = false;
  const close = () => {
    closed = true;
    clearInterval(timer);
    unsubs.forEach((u) => u());
    if (!res.writableEnded) res.end();
  };
  res.on('close', close);

  const sendEta = () => send('eta', { eta_seconds: estimate(order, position) });

  const followRider = async () => {
    if (!order.riderId || riderId) return;
    riderId = String(order.riderId);
    unsubs.push(await subscribe(`rider:${riderId}`, (loc) => {
      if (DONE.includes(order.status)) return;
      position = { lat: loc.lat, lng: loc.lng };
      send('location', { ...loc, eta_seconds: estimate(order, position) });
    }));
    position = await getPosition(riderId);
  };

  const refresh = async () => {
    order = await Order.findById(req.params.id);
    await followRider();
    send('status', { status: order.status, rider_id: riderId, eta_seconds: estimate(order, position) });
    if (DONE.includes(order.status)) close();
  };

  // Subscribe first, then read the snapshot, so no change can be missed in between.
  unsubs.push(await subscribe(`order:${order._id}`, () => refresh().catch(close)));
  order = await Order.findById(req.params.id);
  await followRider();
  send('snapshot', { ...orderView(order), rider_location: position, eta_seconds: estimate(order, position) });
  if (closed || DONE.includes(order.status)) return close();
  timer = setInterval(sendEta, 5000); // ETA keeps updating even without new pings
}

module.exports = { streamOrder };
