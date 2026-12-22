const express = require('express');
const swaggerUi = require('swagger-ui-express');
const config = require('./config');
const spec = require('./docs/openapi');
const { notFound, errorHandler } = require('./middleware/error');
const { auth } = require('./middleware/auth');
const { rateLimit } = require('./middleware/rateLimit');

function createApp() {
  const app = express();
  app.set('trust proxy', 1); // real client IP behind the host's proxy
  app.disable('x-powered-by');

  app.get('/health', (req, res) => res.json({ ok: true }));
  app.get('/', (req, res) => res.redirect('/docs'));
  app.get('/openapi.json', (req, res) => res.json(spec));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(spec));

  // Must come BEFORE express.json(): the webhook needs the raw bytes.
  app.use('/api/payments', require('./modules/payments/routes').router);
  app.use(express.json({ limit: '100kb' }));

  app.use('/api/auth', require('./modules/auth/routes').router);
  if (config.enableEvalHooks) app.use('/api/eval', require('./modules/eval/routes'));

  // General per-user limit, applied after we know who is calling.
  const general = rateLimit('api', config.rateLimitPerMin);
  const limited = (req, res, next) => {
    if (!req.headers.authorization) return general(req, res, next);
    auth()(req, res, (err) => (err ? next(err) : general(req, res, next)));
  };
  app.use('/api/orders', limited, require('./modules/orders/routes'));
  app.use('/api/riders', limited, require('./modules/riders/routes'));
  app.use('/api/support', require('./modules/support/routes'));
  app.use('/api/admin', require('./modules/admin/routes'));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
