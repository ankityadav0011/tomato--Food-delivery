// Endpoints for the operations team.
const router = require('express').Router();
const Order = require('../../models/Order');
const { auth } = require('../../middleware/auth');
const { classifyDelay } = require('../support/delay');
const { surgeInfo } = require('../dispatch/service');

router.use(auth('admin'));

router.get('/delays', async (req, res) => {
  const orders = await Order.find({ status: { $nin: ['DELIVERED', 'CANCELLED'] } }).sort({ createdAt: 1 }).limit(500);
  const rows = orders.map((o) => ({ order_id: o.id, status: o.status, ...classifyDelay(o) }));
  const summary = rows.reduce((acc, r) => ({ ...acc, [r.reason]: (acc[r.reason] || 0) + 1 }), {});
  res.json({ summary, late: rows.filter((r) => r.late) });
});

router.get('/surge', async (req, res) => res.json(await surgeInfo()));

module.exports = router;
