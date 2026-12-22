// The only ways the AI can read data. Both are locked to the logged-in customer.
const Order = require('../../models/Order');
const { isId } = require('../../middleware/validate');
const { etaFor } = require('../tracking/eta');
const { classifyDelay } = require('./delay');

async function getOrder(customerId, orderId) {
  if (!isId(orderId)) return null;
  const order = await Order.findOne({ _id: orderId, customerId });
  if (!order) return null;
  const delay = classifyDelay(order);
  return {
    order_id: order.id,
    status: order.status,
    payment_status: order.paymentStatus,
    rider_assigned: Boolean(order.riderId),
    eta_minutes: order.status === 'CANCELLED' ? null : Math.ceil((await etaFor(order)) / 60),
    delay_reason: delay.reason,
    is_late: delay.late,
    explanation: delay.explanation,
  };
}

async function listMyOrders(customerId) {
  const orders = await Order.find({ customerId }).sort({ createdAt: -1 }).limit(5).lean();
  return orders.map((o) => ({ order_id: String(o._id), status: o.status, total: o.total, created_at: o.createdAt }));
}

module.exports = { getOrder, listMyOrders };
