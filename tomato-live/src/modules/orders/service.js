const crypto = require('crypto');
const { inTransaction, mongoose } = require('../../db/mongo');
const Order = require('../../models/Order');
const Offer = require('../../models/Offer');
const User = require('../../models/User');
const IdempotencyKey = require('../../models/IdempotencyKey');
const { AppError } = require('../../utils/errors');
const { canTransition, roleCan } = require('./stateMachine');
const { publishOrder } = require('../tracking/events');
const { enqueueDispatch } = require('../dispatch/queue');

const DEFAULT_PRICE = 100;
const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function findReplay(customerId, key, requestHash) {
  const record = await IdempotencyKey.findOne({ customerId, key }).lean();
  if (!record) return null;
  if (record.requestHash !== requestHash) {
    throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This key was already used with a different request');
  }
  return Order.findById(record.orderId);
}

async function createOrder(customerId, key, input) {
  const requestHash = hash(input);
  const existing = await findReplay(customerId, key, requestHash);
  if (existing) return { order: existing, replayed: true };

  const [restaurant, customer] = await Promise.all([
    User.findOne({ _id: input.restaurantId, role: 'restaurant' }).lean(),
    User.findById(customerId).lean(),
  ]);
  if (!restaurant?.location) throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found or has no location');
  const drop = input.drop || customer?.location;
  if (!drop) throw new AppError(400, 'VALIDATION_ERROR', 'Send a drop location {lat, lng}');

  // The menu price always wins. The client price is used only for items not on the menu.
  const items = input.items.map((item) => {
    const listed = restaurant.menu.find((m) => m.itemId === item.id || m.name === item.name);
    return { name: listed?.name || item.name || item.id || 'item', qty: item.qty, price: listed?.price ?? item.price ?? DEFAULT_PRICE };
  });
  const total = Math.round(items.reduce((sum, i) => sum + i.price * i.qty, 0) * 100) / 100;

  const _id = new mongoose.Types.ObjectId();
  try {
    const order = await inTransaction(async (session) => {
      // The unique index on (customerId, key) lets only one of two parallel requests commit.
      await IdempotencyKey.create([{ customerId, key, requestHash, orderId: _id }], { session });
      const [created] = await Order.create(
        [{
          _id,
          customerId,
          restaurantId: restaurant._id,
          items,
          total,
          pickup: restaurant.location,
          drop,
          history: [{ status: 'PLACED', at: new Date(), by: 'customer' }],
        }],
        { session },
      );
      return created;
    });
    return { order, replayed: false };
  } catch (err) {
    if (err.code !== 11000) throw err;
    return { order: await findReplay(customerId, key, requestHash), replayed: true };
  }
}

function assertOwner(order, user) {
  if (user.role === 'admin') return;
  const owner = { customer: order.customerId, restaurant: order.restaurantId, rider: order.riderId }[user.role];
  if (String(owner) !== user.id) throw new AppError(403, 'FORBIDDEN', 'This order is not yours');
}

async function changeStatus(orderId, to, user) {
  const order = await inTransaction(async (session) => {
    const current = await Order.findById(orderId).session(session);
    if (!current) throw new AppError(404, 'NOT_FOUND', 'Order not found');
    assertOwner(current, user);
    const from = current.status;
    if (!canTransition(from, to)) throw new AppError(409, 'ILLEGAL_TRANSITION', `Cannot go from ${from} to ${to}`);
    if (!roleCan(from, to, user.role)) throw new AppError(403, 'FORBIDDEN', `A ${user.role} cannot move ${from} to ${to}`);
    if (to === 'ACCEPTED' && current.paymentStatus !== 'PAID') {
      throw new AppError(409, 'PAYMENT_REQUIRED', 'Order can be accepted only after payment succeeds');
    }
    if (to === 'PICKED_UP' && !current.riderId) throw new AppError(409, 'NO_RIDER', 'No rider is assigned yet');

    const set = { status: to };
    if (to === 'CANCELLED' && current.paymentStatus === 'PAID') set.paymentStatus = 'REFUND_DUE';
    // "status: from" makes the write conditional: a parallel change makes it match nothing.
    const updated = await Order.findOneAndUpdate(
      { _id: orderId, status: from },
      { $set: set, $push: { history: { status: to, at: new Date(), by: user.role } } },
      { session, returnDocument: 'after' },
    );
    if (!updated) throw new AppError(409, 'ILLEGAL_TRANSITION', 'Order changed, please retry');

    // Free rider capacity when an order finishes.
    if (to === 'DELIVERED' || to === 'CANCELLED') {
      if (updated.riderId) await User.updateOne({ _id: updated.riderId }, { $inc: { load: -1 } }, { session });
      const offer = await Offer.findOneAndUpdate({ orderId, status: 'PENDING' }, { status: 'CANCELLED' }, { session });
      if (offer) await User.updateOne({ _id: offer.riderId }, { $inc: { load: -1 } }, { session });
    }
    return updated;
  });

  await publishOrder(order);
  if (to === 'READY') await enqueueDispatch(order._id);
  return order;
}

module.exports = { createOrder, changeStatus, assertOwner };
