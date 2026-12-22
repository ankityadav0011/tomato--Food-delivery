const router = require('express').Router();
const { z } = require('zod');
const Order = require('../../models/Order');
const { auth, authStream } = require('../../middleware/auth');
const { validate, checkId, isId } = require('../../middleware/validate');
const { AppError } = require('../../utils/errors');
const { location } = require('../auth/routes');
const { createOrder, changeStatus, assertOwner } = require('./service');
const { orderView } = require('./view');
const { streamOrder } = require('../tracking/sse');
const { etaFor } = require('../tracking/eta');

router.param('id', checkId);

const item = z
  .object({
    id: z.string().max(60).optional(),
    name: z.string().max(100).optional(),
    qty: z.number().int().min(1).max(50).optional(),
    quantity: z.number().int().min(1).max(50).optional(),
    price: z.number().positive().max(100000).optional(),
  })
  .transform(({ quantity, qty, ...rest }) => ({ ...rest, qty: qty ?? quantity ?? 1 }));

const createSchema = z
  .object({
    restaurant_id: z.string().optional(),
    restaurantId: z.string().optional(),
    items: z.array(item).min(1).max(50),
    drop: location.optional(),
  })
  .transform((v) => ({ restaurantId: v.restaurant_id || v.restaurantId, items: v.items, drop: v.drop }))
  .refine((v) => isId(v.restaurantId), { message: 'restaurant_id is required', path: ['restaurant_id'] });

const statusSchema = z.object({ status: z.enum(['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']) });

router.post('/', auth('customer'), validate(createSchema), async (req, res) => {
  const key = req.get('Idempotency-Key');
  if (!key || key.length > 200) throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header');
  const { order, replayed } = await createOrder(req.user.id, key, req.data);
  if (replayed) res.set('Idempotent-Replayed', 'true');
  res.status(201).json(orderView(order));
});

router.get('/', auth(), async (req, res) => {
  const field = { customer: 'customerId', restaurant: 'restaurantId', rider: 'riderId' }[req.user.role];
  const orders = await Order.find(field ? { [field]: req.user.id } : {}).sort({ createdAt: -1 }).limit(50);
  res.json({ orders: orders.map(orderView) });
});

router.get('/:id', auth(), async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
  assertOwner(order, req.user);
  res.json({ ...orderView(order), eta_seconds: await etaFor(order) });
});

router.post('/:id/status', auth(), validate(statusSchema), async (req, res) => {
  const order = await changeStatus(req.params.id, req.data.status, req.user);
  res.json(orderView(order));
});

router.get('/:id/track', authStream, streamOrder);

module.exports = router;
