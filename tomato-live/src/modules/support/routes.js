const router = require('express').Router();
const { z } = require('zod');
const config = require('../../config');
const { auth } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { rateLimit } = require('../../middleware/rateLimit');
const { ask } = require('./service');

const schema = z.object({ question: z.string().min(2).max(500), order_id: z.string().optional() });

router.post('/ask', auth('customer'), rateLimit('support', config.supportRateLimitPerMin), validate(schema), async (req, res) => {
  res.json(await ask(req.user.id, req.data.question, req.data.order_id));
});

module.exports = router;
