const jwt = require('jsonwebtoken');
const config = require('../config');
const { AppError } = require('../utils/errors');

const signToken = (user) => jwt.sign({ sub: String(user._id), role: user.role }, config.jwtSecret, { expiresIn: '7d' });

// auth('rider','admin') = must be logged in AND have one of these roles.
// allowQueryToken exists only for SSE, because the browser EventSource cannot set headers.
const auth = (...roles) => (req, res, next) => auth.check(req, roles, false, next);
const authStream = (req, res, next) => auth.check(req, [], true, next);

auth.check = (req, roles, allowQueryToken, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : allowQueryToken && req.query.token;
  if (!token) return next(new AppError(401, 'UNAUTHENTICATED', 'Missing bearer token'));
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    req.user = { id: payload.sub, role: payload.role };
  } catch {
    return next(new AppError(401, 'UNAUTHENTICATED', 'Invalid or expired token'));
  }
  if (roles.length && !roles.includes(req.user.role)) {
    return next(new AppError(403, 'FORBIDDEN', `This action needs role: ${roles.join(' or ')}`));
  }
  next();
};

module.exports = { auth, authStream, signToken };
