// Redis pub/sub carries events, so it works even with several server instances.
const { EventEmitter } = require('events');
const { redis, createRedis } = require('../../db/redis');

const emitter = new EventEmitter().setMaxListeners(0);
let subscriber;
const counts = new Map();

function getSubscriber() {
  if (!subscriber) {
    subscriber = createRedis(); // a subscribing connection cannot run other commands
    subscriber.on('message', (channel, message) => emitter.emit(channel, JSON.parse(message)));
  }
  return subscriber;
}

async function subscribe(channel, listener) {
  emitter.on(channel, listener);
  counts.set(channel, (counts.get(channel) || 0) + 1);
  await getSubscriber().subscribe(channel);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    emitter.off(channel, listener);
    counts.set(channel, counts.get(channel) - 1);
    if (!counts.get(channel)) {
      counts.delete(channel);
      subscriber.unsubscribe(channel).catch(() => {});
    }
  };
}

const publishOrder = (order) =>
  redis.publish(`order:${order._id}`, JSON.stringify({ type: 'status', status: order.status, rider_id: order.riderId ? String(order.riderId) : null }));

const closeEvents = () => subscriber?.disconnect();

module.exports = { subscribe, publishOrder, closeEvents };
