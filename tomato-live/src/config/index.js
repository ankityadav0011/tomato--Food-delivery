require('dotenv').config({ quiet: true });

const num = (name, fallback) => Number(process.env[name] ?? fallback);
const bool = (name, fallback) => String(process.env[name] ?? fallback) === 'true';

if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production');
}

module.exports = {
  port: num('PORT', 3000),
  mongoUrl: process.env.MONGO_URL || 'mongodb://127.0.0.1:27017/tomato?replicaSet=rs0',
  redisUrl: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
  jwtSecret: process.env.JWT_SECRET || 'dev-only-secret-change-me',
  webhookSecret: process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test',
  webhookToleranceSec: num('WEBHOOK_TOLERANCE_SEC', 300),
  enableEvalHooks: bool('ENABLE_EVAL_HOOKS', false),
  adminEmail: process.env.ADMIN_EMAIL || '',
  adminPassword: process.env.ADMIN_PASSWORD || '',

  dispatchRadiusKm: num('DISPATCH_RADIUS_KM', 5),
  offerTimeoutMs: num('OFFER_TIMEOUT_MS', 30000),
  riderSilentMs: num('RIDER_SILENT_MS', 60000),
  sweepMs: num('SWEEP_MS', 3000),
  workerConcurrency: num('WORKER_CONCURRENCY', 8),
  batchingEnabled: bool('BATCHING_ENABLED', true),
  batchingExtraKm: num('BATCHING_EXTRA_KM', 0.5),
  batchingDropKm: num('BATCHING_DROP_KM', 2),
  dispatchMaxWaitMin: num('DISPATCH_MAX_WAIT_MIN', 20),

  rateLimitPerMin: num('RATE_LIMIT_PER_MIN', 1200),
  authRateLimitPerMin: num('AUTH_RATE_LIMIT_PER_MIN', 60),
  supportRateLimitPerMin: num('SUPPORT_RATE_LIMIT_PER_MIN', 20),

  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
};
