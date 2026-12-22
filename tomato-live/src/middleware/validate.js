const { AppError } = require('../utils/errors');

// Zod schema -> middleware. The cleaned data is placed on req.data.
const validate = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body ?? {});
  if (!result.success) {
    const details = result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    return next(new AppError(400, 'VALIDATION_ERROR', 'Invalid request body', details));
  }
  req.data = result.data;
  next();
};

const isId = (v) => /^[a-f\d]{24}$/i.test(String(v));
const checkId = (req, res, next, value) =>
  isId(value) ? next() : next(new AppError(404, 'NOT_FOUND', 'Resource not found'));

module.exports = { validate, isId, checkId };
