// Delay reasons are computed from timestamps in code, so they can never be invented.
const LIMITS_MIN = { PLACED: 3, ACCEPTED: 20, NO_RIDER: 3, PICKUP: 10, TRANSIT: 30 };

function classifyDelay(order, now = Date.now()) {
  const since = (status) => {
    const h = order.history.find((x) => x.status === status);
    return h ? (now - new Date(h.at).getTime()) / 60000 : 0;
  };
  const result = (reason, late, explanation) => ({ reason, late, explanation });

  switch (order.status) {
    case 'PLACED':
      if (order.paymentStatus !== 'PAID') return result('PAYMENT_PENDING', since('PLACED') > LIMITS_MIN.PLACED, 'We have not received a successful payment yet.');
      return since('PLACED') > LIMITS_MIN.PLACED
        ? result('RESTAURANT_NOT_ACCEPTING', true, 'The restaurant has not accepted the order yet.')
        : result('ON_TIME', false, 'The order is waiting for the restaurant to accept it.');
    case 'ACCEPTED':
      return since('ACCEPTED') > LIMITS_MIN.ACCEPTED
        ? result('KITCHEN_DELAY', true, 'The restaurant is taking longer than usual to prepare the food.')
        : result('ON_TIME', false, 'The restaurant is preparing the food.');
    case 'READY':
      if (!order.riderId) return result('NO_RIDER_AVAILABLE', since('READY') > LIMITS_MIN.NO_RIDER, 'The food is ready and we are still finding a rider.');
      return since('READY') > LIMITS_MIN.PICKUP
        ? result('RIDER_SLOW_PICKUP', true, 'A rider is assigned but has not picked up the food yet.')
        : result('ON_TIME', false, 'A rider is assigned and heading to the restaurant.');
    case 'PICKED_UP':
      return since('PICKED_UP') > LIMITS_MIN.TRANSIT
        ? result('TRANSIT_DELAY', true, 'The rider is taking longer than usual on the road.')
        : result('ON_TIME', false, 'The rider is on the way to you.');
    case 'CANCELLED':
      return result('CANCELLED', false, 'This order was cancelled.');
    default:
      return result('COMPLETED', false, 'This order has been delivered.');
  }
}

module.exports = { classifyDelay };
