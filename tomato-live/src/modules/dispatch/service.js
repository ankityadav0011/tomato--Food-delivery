/*
 * The heart of the system. Safety rules:
 *  1. A rider's `load` only goes up through a conditional update (load < capacity).
 *  2. An order gets a rider only through a conditional update (riderId is null).
 *  3. Related writes happen in one MongoDB transaction: all succeed or none do.
 *  4. Unique partial indexes on Offer are the last line of defence.
 */
const { inTransaction } = require('../../db/mongo');
const Order = require('../../models/Order');
const Offer = require('../../models/Offer');
const User = require('../../models/User');
const config = require('../../config');
const { AppError } = require('../../utils/errors');
const { nearbyRiders, onlineRiderIds } = require('../riders/location.service');
const { distanceKm } = require('../../utils/geo');
const { publishOrder } = require('../tracking/events');
const { enqueueDispatch, enqueueExpiry } = require('./queue');

// Orders that became READY recently enough to still be dispatched.
const waitingFilter = () => ({
  status: 'READY',
  riderId: null,
  history: { $elemMatch: { status: 'READY', at: { $gt: new Date(Date.now() - config.dispatchMaxWaitMin * 60000) } } },
});

// Surge = more waiting orders than free slots on ONLINE riders.
async function surgeInfo() {
  const [waiting, online] = await Promise.all([Order.countDocuments(waitingFilter()), onlineRiderIds()]);
  const riders = await User.find({ _id: { $in: online }, role: 'rider' }, 'capacity load').lean();
  const free = riders.reduce((sum, r) => sum + Math.max(0, r.capacity - r.load), 0);
  return { waiting_orders: waiting, online_riders: riders.length, free_slots: free, surge: waiting > free };
}

// Nearest first. Batching: a rider already collecting from this restaurant, for a drop close
// to this one, may go first if they are only slightly farther than the nearest rider.
async function rankCandidates(order, candidates, surge) {
  if (!config.batchingEnabled || candidates.length < 2) return candidates;
  const carrying = await Order.find({ restaurantId: order.restaurantId, status: 'READY', riderId: { $ne: null } }, 'riderId drop').lean();
  const sameRoute = new Set(
    carrying.filter((o) => distanceKm(o.drop, order.drop) <= config.batchingDropKm).map((o) => String(o.riderId)),
  );
  // In a surge riders are scarce, so we accept a longer detour to batch.
  const limit = candidates[0].km + config.batchingExtraKm * (surge ? 3 : 1);
  const batch = candidates.filter((c) => sameRoute.has(c.id) && c.km <= limit);
  return [...batch, ...candidates.filter((c) => !batch.includes(c))];
}

async function findCandidates(order) {
  const { surge } = await surgeInfo();
  let found = await nearbyRiders(order.pickup, config.dispatchRadiusKm);
  // In a surge, if nobody is close enough, look twice as far.
  if (!found.length && surge) found = await nearbyRiders(order.pickup, config.dispatchRadiusKm * 2);
  if (!found.length) return [];
  const free = await User.find(
    { _id: { $in: found.map((c) => c.id) }, role: 'rider', $expr: { $lt: ['$load', '$capacity'] } },
    '_id',
  ).lean();
  const freeIds = new Set(free.map((u) => String(u._id)));
  return rankCandidates(order, found.filter((c) => freeIds.has(c.id)), surge);
}

// Run by the queue worker. Safe to call any number of times, in parallel.
async function offerOrder(orderId) {
  const order = await Order.findOne({ _id: orderId, status: 'READY', riderId: null }).lean();
  if (!order) return null;
  if (await Offer.exists({ orderId, status: 'PENDING' })) return null;

  let candidates = await findCandidates(order);
  const tried = new Set((order.triedRiders || []).map(String));
  const untried = candidates.filter((c) => !tried.has(c.id));
  const newRound = !untried.length && candidates.length > 0; // everyone was asked: start over
  if (!newRound) candidates = untried;
  if (!candidates.length) return null; // the sweeper will retry

  let offer;
  try {
    offer = await inTransaction(async (session) => {
      // Writing to the order locks it: two dispatchers for the same order now conflict.
      const locked = await Order.findOneAndUpdate(
        { _id: orderId, status: 'READY', riderId: null },
        { $inc: { dispatchSeq: 1 } },
        { session, returnDocument: 'after' },
      );
      if (!locked || (await Offer.exists({ orderId, status: 'PENDING' }).session(session))) return null;

      for (const candidate of candidates) {
        // Reserve one slot, only if the rider still has room.
        const rider = await User.findOneAndUpdate(
          { _id: candidate.id, $expr: { $lt: ['$load', '$capacity'] } },
          { $inc: { load: 1 } },
          { session, returnDocument: 'after' },
        );
        if (!rider) continue;
        const [created] = await Offer.create(
          [{ orderId, riderId: rider._id, expiresAt: new Date(Date.now() + config.offerTimeoutMs) }],
          { session },
        );
        const update = newRound ? { $set: { triedRiders: [rider._id] } } : { $addToSet: { triedRiders: rider._id } };
        await Order.updateOne({ _id: orderId }, update, { session });
        return created;
      }
      return null;
    });
  } catch (err) {
    if (err.code === 11000) return null; // another dispatcher created the offer first
    throw err;
  }
  if (offer) await enqueueExpiry(offer._id, config.offerTimeoutMs);
  return offer;
}

async function expireOffer(offerId) {
  const offer = await inTransaction(async (session) => {
    const expired = await Offer.findOneAndUpdate(
      { _id: offerId, status: 'PENDING' },
      { status: 'EXPIRED' },
      { session, returnDocument: 'after' },
    );
    if (expired) await User.updateOne({ _id: expired.riderId }, { $inc: { load: -1 } }, { session });
    return expired;
  });
  if (offer) await enqueueDispatch(offer.orderId); // move to the next rider
}

async function acceptOffer(riderId, offerId) {
  const offer = await Offer.findOne({ _id: offerId, riderId }).lean();
  if (!offer) throw new AppError(404, 'OFFER_NOT_FOUND', 'No such offer for this rider');

  const order = await inTransaction(async (session) => {
    // Checking expiresAt here means a late accept fails even if the timeout job is delayed.
    const won = await Offer.findOneAndUpdate(
      { _id: offerId, riderId, status: 'PENDING', expiresAt: { $gt: new Date() } },
      { status: 'ACCEPTED' },
      { session, returnDocument: 'after' },
    );
    if (!won) return null;
    const assigned = await Order.findOneAndUpdate(
      { _id: won.orderId, status: 'READY', riderId: null },
      { riderId },
      { session, returnDocument: 'after' },
    );
    // Throwing aborts the transaction, so the offer update is undone too.
    if (!assigned) throw new AppError(409, 'ORDER_UNAVAILABLE', 'Order is no longer available');
    return assigned;
  });

  if (order) {
    await publishOrder(order);
    return order;
  }
  // The same rider pressing accept twice gets the same success.
  const current = await Offer.findById(offerId).lean();
  if (current.status === 'ACCEPTED') return Order.findById(current.orderId);
  throw new AppError(409, 'OFFER_EXPIRED', 'This offer has expired or was withdrawn');
}

// Safety net: catches lost jobs and retries orders that found no rider.
async function sweep() {
  const overdue = await Offer.find({ status: 'PENDING', expiresAt: { $lt: new Date() } }, '_id').limit(200).lean();
  for (const o of overdue) await expireOffer(o._id);
  // Oldest first, so during a surge nobody waits forever.
  const waiting = await Order.find(waitingFilter(), '_id').sort({ createdAt: 1 }).limit(500).lean();
  if (!waiting.length) return;
  const offered = await Offer.distinct('orderId', { status: 'PENDING', orderId: { $in: waiting.map((o) => o._id) } });
  const busy = new Set(offered.map(String));
  for (const o of waiting) if (!busy.has(String(o._id))) await enqueueDispatch(o._id);
}

module.exports = { offerOrder, expireOffer, acceptOffer, sweep, surgeInfo };
