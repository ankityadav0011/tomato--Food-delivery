// Test hook used by the automated evaluator. Mounted only if ENABLE_EVAL_HOOKS=true.
const router = require('express').Router();
const { z } = require('zod');
const User = require('../../models/User');
const { validate } = require('../../middleware/validate');
const { signToken } = require('../../middleware/auth');
const { location } = require('../auth/routes');
const { defaultMenu } = require('../auth/menu');

const count = z.number().int().min(0).max(1000).default(0);
const schema = z.object({
  riders: count,
  restaurants: count,
  customers: count,
  near: location,
  rider_capacity: z.number().int().min(1).max(10).default(2),
});

router.post('/actors', validate(schema), async (req, res) => {
  const { near, rider_capacity: capacity } = req.data;
  // Scatter within roughly 500 m of "near".
  const jitter = () => ({ lat: near.lat + (Math.random() - 0.5) * 0.009, lng: near.lng + (Math.random() - 0.5) * 0.009 });
  const make = (role, n, extra = {}) =>
    User.insertMany(Array.from({ length: n }, (_, i) => ({ role, name: `${role}-${i + 1}`, location: jitter(), ...extra })));

  const [riders, restaurants, customers] = await Promise.all([
    make('rider', req.data.riders, { capacity }),
    make('restaurant', req.data.restaurants, { menu: defaultMenu }),
    make('customer', req.data.customers),
  ]);
  const actor = (u) => ({ id: u.id, token: signToken(u) });
  res.status(201).json({
    riders: riders.map((u) => ({ ...actor(u), capacity: u.capacity })),
    restaurants: restaurants.map(actor),
    customers: customers.map(actor),
  });
});

module.exports = router;
