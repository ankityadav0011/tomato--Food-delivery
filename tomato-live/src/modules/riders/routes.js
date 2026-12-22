const router = require('express').Router();
const { z } = require('zod');
const { auth } = require('../../middleware/auth');
const { validate, checkId } = require('../../middleware/validate');
const { AppError } = require('../../utils/errors');
const Offer = require('../../models/Offer');
const Order = require('../../models/Order');
const { location } = require('../auth/routes');
const { savePing } = require('./location.service');
const { acceptOffer } = require('../dispatch/service');
const { orderView } = require('../orders/view');

router.param('id', checkId);
router.param('offerId', checkId);

// A rider can only act as themselves (admin may read).
const self = (req) => {
  if (req.user.role !== 'admin' && req.user.id !== req.params.id) {
    throw new AppError(403, 'FORBIDDEN', 'You can only access your own rider account');
  }
};

// No database call here: the JWT proves identity and Redis stores the position.
router.post('/:id/location', auth('rider'), validate(location), async (req, res) => {
  self(req);
  await savePing(req.params.id, req.data.lat, req.data.lng);
  res.json({ ok: true });
});

router.get('/:id/offers', auth('rider', 'admin'), async (req, res) => {
  self(req);
  const offers = await Offer.find({ riderId: req.params.id, status: 'PENDING', expiresAt: { $gt: new Date() } }).lean();
  res.json({ offers: offers.map((o) => ({ offer_id: String(o._id), order_id: String(o.orderId), expires_at: o.expiresAt })) });
});

router.get('/:id/orders', auth('rider', 'admin'), async (req, res) => {
  self(req);
  const orders = await Order.find({ riderId: req.params.id, status: { $in: ['READY', 'PICKED_UP'] } });
  res.json({ orders: orders.map(orderView) });
});

router.post('/:id/offers/:offerId/accept', auth('rider'), validate(z.object({}).loose()), async (req, res) => {
  self(req);
  const order = await acceptOffer(req.params.id, req.params.offerId);
  res.json({ offer_id: req.params.offerId, status: 'ACCEPTED', order: orderView(order) });
});

module.exports = router;
