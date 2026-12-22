const express = require('express');
const crypto = require('crypto');
const { z } = require('zod');
const { inTransaction } = require('../../db/mongo');
const Order = require('../../models/Order');
const WebhookEvent = require('../../models/WebhookEvent');
const config = require('../../config');
const { AppError } = require('../../utils/errors');
const { isId } = require('../../middleware/validate');
const { publishOrder } = require('../tracking/events');

const sign = (t, rawBody, secret = config.webhookSecret) =>
  crypto.createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest('hex');

// Header format: t=<unix seconds>,v1=<hex HMAC of "t.rawBody">
function verifySignature(header, rawBody) {
  const match = /^t=(\d+),v1=([a-f0-9]{64})$/i.exec(header || '');
  if (!match) throw new AppError(401, 'BAD_SIGNATURE', 'Missing or malformed X-Signature');
  const [, t, given] = match;
  const expected = sign(t, rawBody);
  // timingSafeEqual takes the same time for right and wrong guesses.
  if (!crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(given, 'hex'))) {
    throw new AppError(401, 'BAD_SIGNATURE', 'Signature does not match');
  }
  if (Math.abs(Date.now() / 1000 - Number(t)) > config.webhookToleranceSec) {
    throw new AppError(400, 'STALE_SIGNATURE', 'Timestamp too old: possible replay');
  }
}

const schema = z.object({
  id: z.string().min(1).max(200),
  type: z.string(),
  data: z.object({ order_id: z.string(), amount: z.number() }),
});

const router = express.Router();

// express.raw: the signature covers the exact bytes, so we must not parse first.
router.post('/webhook', express.raw({ type: () => true, limit: '100kb' }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  verifySignature(req.get('X-Signature'), raw);

  let body;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Body is not valid JSON');
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid webhook body');
  const { id, type, data } = parsed.data;
  if (type !== 'payment.succeeded') return res.json({ received: true, ignored: true });
  if (!isId(data.order_id)) throw new AppError(404, 'NOT_FOUND', 'Order not found');

  let order;
  try {
    order = await inTransaction(async (session) => {
      const found = await Order.findById(data.order_id).session(session);
      if (!found) throw new AppError(404, 'NOT_FOUND', 'Order not found');
      // Storing the event id and updating the order succeed or fail together.
      await WebhookEvent.create([{ _id: id, orderId: found._id, type }], { session });
      if (data.amount !== found.total) throw new AppError(422, 'AMOUNT_MISMATCH', 'Amount does not match order total');
      found.paymentStatus = found.status === 'CANCELLED' ? 'REFUND_DUE' : 'PAID';
      await found.save({ session });
      return found;
    });
  } catch (err) {
    if (err.code === 11000) return res.json({ received: true, duplicate: true }); // already processed: no effect
    throw err;
  }
  await publishOrder(order);
  res.json({ received: true });
});

module.exports = { router, sign, verifySignature };
