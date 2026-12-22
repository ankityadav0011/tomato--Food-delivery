// Frontend server: serves the page and forwards /api calls to the backend.
// No packages to install. Run with: node server.js
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 5173;
const BACKEND = new URL(process.env.BACKEND_URL || 'http://localhost:3000');
const SECRET = process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

// Forward a request to the backend and stream the answer back (works for live tracking too).
function proxy(req, res) {
  const lib = BACKEND.protocol === 'https:' ? https : http;
  const upstream = lib.request(
    new URL(req.url, BACKEND),
    { method: req.method, headers: { ...req.headers, host: BACKEND.host } },
    (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    },
  );
  upstream.on('error', () => (res.headersSent ? res.end() : json(res, 502, { error: { message: `Backend is not reachable at ${BACKEND.origin}` } })));
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}

// Mock payment provider: signs the event here, so the secret never reaches the browser.
function pay(req, res) {
  let text = '';
  req.on('data', (chunk) => { text += chunk; });
  req.on('end', async () => {
    try {
      const { order_id: orderId, amount } = JSON.parse(text);
      const raw = JSON.stringify({ id: `evt_demo_${orderId}`, type: 'payment.succeeded', data: { order_id: orderId, amount } });
      const t = Math.floor(Date.now() / 1000);
      const v1 = crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
      const answer = await fetch(new URL('/api/payments/webhook', BACKEND), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Signature': `t=${t},v1=${v1}` },
        body: raw,
      });
      json(res, answer.status, await answer.json());
    } catch (err) {
      json(res, 502, { error: { message: `Payment failed: ${err.message}` } });
    }
  });
}

http
  .createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname.startsWith('/api/')) return proxy(req, res);
    if (pathname === '/demo/pay' && req.method === 'POST') return pay(req, res);
    // Only these files are served, so nothing else on disk can be read.
    const file = { '/': 'index.html', '/app.js': 'app.js', '/styles.css': 'styles.css' }[pathname];
    if (!file) return json(res, 404, { error: { message: 'Not found' } });
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] });
    fs.createReadStream(path.join(__dirname, 'public', file)).pipe(res);
  })
  .listen(PORT, () => console.log(`Frontend on http://localhost:${PORT}  ->  backend ${BACKEND.origin}`));
