const { AppError } = require('../utils/errors');

const notFound = (req, res, next) => next(new AppError(404, 'NOT_FOUND', `No route ${req.method} ${req.path}`));

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  let { status = 500, code = 'INTERNAL_ERROR', message, details } = err;
  if (err.type === 'entity.parse.failed') [status, code, message] = [400, 'INVALID_JSON', 'Body is not valid JSON'];
  else if (err.type === 'entity.too.large') [status, code] = [413, 'PAYLOAD_TOO_LARGE'];
  else if (!(err instanceof AppError)) {
    console.error(err);
    [status, code, message, details] = [500, 'INTERNAL_ERROR', 'Something went wrong', undefined];
  }
  res.status(status).json({ error: { code, message, details } });
}

module.exports = { notFound, errorHandler };
