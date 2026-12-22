const { redis } = require('../db/redis');
const { AppError } = require('../utils/errors');

// Fixed-window counter in Redis, so the limit is shared by all server instances.
const rateLimit = (name, limit, windowSec = 60) => async (req, res, next) => {
  const who = req.user?.id || req.ip;
  const window = Math.floor(Date.now() / 1000 / windowSec);
  const key = `rl:${name}:${who}:${window}`;
  const [[, count]] = await redis.multi().incr(key).expire(key, windowSec).exec();
  res.set('X-RateLimit-Limit', String(limit));
  res.set('X-RateLimit-Remaining', String(Math.max(0, limit - count)));
  if (count > limit) {
    res.set('Retry-After', String(windowSec));
    return next(new AppError(429, 'RATE_LIMITED', 'Too many requests, slow down'));
  }
  next();
};

module.exports = { rateLimit };
