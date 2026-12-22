const { distanceKm } = require('../../utils/geo');
const { getPosition } = require('../riders/location.service');

const SPEED_KMPH = 20; // average city bike speed
const ROAD_FACTOR = 1.3; // roads are longer than a straight line
const PREP_SEC = 15 * 60;
const ASSIGN_SEC = 3 * 60;

const travelSec = (a, b) => ((distanceKm(a, b) * ROAD_FACTOR) / SPEED_KMPH) * 3600;

function estimate(order, riderPos, now = Date.now()) {
  if (order.status === 'DELIVERED') return 0;
  if (order.status === 'CANCELLED') return null;
  if (order.status === 'PICKED_UP') return Math.round(travelSec(riderPos || order.pickup, order.drop));

  // Before pickup: food and rider must both arrive at the restaurant.
  const accepted = order.history.find((h) => h.status === 'ACCEPTED');
  let prepLeft = 0;
  if (order.status === 'PLACED') prepLeft = PREP_SEC;
  if (order.status === 'ACCEPTED') prepLeft = Math.max(60, PREP_SEC - (now - new Date(accepted.at).getTime()) / 1000);
  const riderSec = riderPos ? travelSec(riderPos, order.pickup) : ASSIGN_SEC;
  return Math.round(Math.max(prepLeft, riderSec) + travelSec(order.pickup, order.drop));
}

async function etaFor(order) {
  const pos = order.riderId ? await getPosition(String(order.riderId)) : null;
  return estimate(order, pos);
}

module.exports = { estimate, etaFor };
