const json = (properties, required) => ({ content: { 'application/json': { schema: { type: 'object', properties, required } } } });
const str = { type: 'string' };
const num = { type: 'number' };
const point = { type: 'object', properties: { lat: num, lng: num }, required: ['lat', 'lng'] };
const param = (name, where = 'path', required = true) => ({ name, in: where, required, schema: str });

const route = (tag, summary, { body, params = [], open = false } = {}) => ({
  tags: [tag],
  summary,
  security: open ? [] : [{ bearer: [] }],
  parameters: params,
  requestBody: body,
  responses: {
    200: { description: 'Success' },
    default: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
  },
});

module.exports = {
  openapi: '3.0.3',
  info: { title: 'Tomato Live API', version: '1.0.0', description: 'Order dispatch and live tracking backend' },
  components: {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      Error: { type: 'object', properties: { error: { type: 'object', properties: { code: str, message: str, details: {} } } } },
    },
  },
  paths: {
    '/api/auth/register': { post: route('Auth', 'Register', { open: true, body: json({ name: str, email: str, password: str, role: { type: 'string', enum: ['customer', 'restaurant', 'rider'] }, location: point }, ['name', 'email', 'password', 'role']) }) },
    '/api/auth/login': { post: route('Auth', 'Login', { open: true, body: json({ email: str, password: str }, ['email', 'password']) }) },
    '/api/orders': {
      post: route('Orders', 'Create order (customer)', { params: [param('Idempotency-Key', 'header')], body: json({ restaurant_id: str, items: { type: 'array', items: { type: 'object', properties: { id: str, name: str, qty: num, price: num } } }, drop: point }, ['restaurant_id', 'items']) }),
      get: route('Orders', 'List my orders'),
    },
    '/api/orders/{id}': { get: route('Orders', 'Get one order with ETA', { params: [param('id')] }) },
    '/api/orders/{id}/status': { post: route('Orders', 'Change status', { params: [param('id')], body: json({ status: { type: 'string', enum: ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] } }, ['status']) }) },
    '/api/orders/{id}/track': { get: route('Tracking', 'SSE stream: snapshot, status, location, eta events', { params: [param('id'), param('token', 'query', false)] }) },
    '/api/riders/{id}/location': { post: route('Riders', 'Location ping (every 5s)', { params: [param('id')], body: json({ lat: num, lng: num }, ['lat', 'lng']) }) },
    '/api/riders/{id}/offers': { get: route('Riders', 'Pending offers', { params: [param('id')] }) },
    '/api/riders/{id}/offers/{offerId}/accept': { post: route('Riders', 'Accept an offer within 30s', { params: [param('id'), param('offerId')] }) },
    '/api/riders/{id}/orders': { get: route('Riders', 'Orders I am carrying', { params: [param('id')] }) },
    '/api/payments/webhook': { post: route('Payments', 'Signed payment webhook', { open: true, params: [param('X-Signature', 'header')], body: json({ id: str, type: str, data: { type: 'object', properties: { order_id: str, amount: num } } }, ['id', 'type', 'data']) }) },
    '/api/support/ask': { post: route('Support', 'AI support (customer)', { body: json({ question: str, order_id: str }, ['question']) }) },
    '/api/admin/delays': { get: route('Admin', 'Delay reasons for ops') },
    '/api/admin/surge': { get: route('Admin', 'Surge status') },
    '/api/eval/actors': { post: route('Eval', 'Create test actors (needs ENABLE_EVAL_HOOKS=true)', { open: true, body: json({ riders: num, restaurants: num, customers: num, near: point, rider_capacity: num }, ['near']) }) },
  },
};
