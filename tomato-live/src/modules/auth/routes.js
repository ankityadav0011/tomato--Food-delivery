const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const User = require('../../models/User');
const config = require('../../config');
const { validate } = require('../../middleware/validate');
const { signToken } = require('../../middleware/auth');
const { rateLimit } = require('../../middleware/rateLimit');
const { AppError } = require('../../utils/errors');
const { defaultMenu } = require('./menu');

const location = z.object({ lat: z.number().min(-85).max(85), lng: z.number().min(-180).max(180) });
// Admin cannot self-register: it is seeded from environment variables.
const registerSchema = z.object({
  name: z.string().min(1).max(80),
  email: z.email(),
  password: z.string().min(8).max(72),
  role: z.enum(['customer', 'restaurant', 'rider']),
  location: location.optional(),
});
const loginSchema = z.object({ email: z.email(), password: z.string().min(1) });
const limit = rateLimit('auth', config.authRateLimitPerMin);
const view = (u) => ({ user: { id: u.id, role: u.role, name: u.name }, token: signToken(u) });

router.post('/register', limit, validate(registerSchema), async (req, res) => {
  const { password, ...data } = req.data;
  try {
    const user = await User.create({
      ...data,
      passwordHash: await bcrypt.hash(password, 10),
      menu: data.role === 'restaurant' ? defaultMenu : [],
    });
    res.status(201).json(view(user));
  } catch (err) {
    if (err.code === 11000) throw new AppError(409, 'EMAIL_TAKEN', 'Email already registered');
    throw err;
  }
});

router.post('/login', limit, validate(loginSchema), async (req, res) => {
  const user = await User.findOne({ email: req.data.email.toLowerCase() });
  if (!user || !(await bcrypt.compare(req.data.password, user.passwordHash))) {
    throw new AppError(401, 'BAD_CREDENTIALS', 'Wrong email or password');
  }
  res.json(view(user));
});

async function seedAdmin() {
  if (!config.adminEmail || !config.adminPassword) return;
  await User.updateOne(
    { email: config.adminEmail.toLowerCase() },
    { $setOnInsert: { role: 'admin', name: 'Admin', passwordHash: await bcrypt.hash(config.adminPassword, 10) } },
    { upsert: true },
  );
}

module.exports = { router, seedAdmin, location };
