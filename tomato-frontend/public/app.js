// Demo client: one browser tab plays customer, restaurant and rider.
const $ = (id) => document.getElementById(id);
const CENTER = { lat: 28.6139, lng: 77.209 };
const STEPS = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'];
const PING_MS = 5000;

const users = {};
let order = null; // the current order, as the server last described it
let offer = null; // pending offer for our rider
let stream = null; // EventSource for live tracking
let riderPos = { lat: CENTER.lat + 0.012, lng: CENTER.lng + 0.012 };
let map;
let markers = {};

async function api(method, path, { as, body, headers = {} } = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(as && { Authorization: `Bearer ${users[as].token}` }), ...headers },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message || `Request failed (${res.status})`);
  return data;
}

// Run a click handler and show any error in one place.
const on = (id, handler) => $(id).addEventListener('click', async () => {
  $('message').textContent = '';
  $(id).disabled = true;
  try {
    await handler();
  } catch (err) {
    $('message').textContent = err.message;
  }
  $(id).disabled = false;
  render();
});

async function register(role, location) {
  const email = `${role}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@demo.test`;
  const data = await api('POST', '/api/auth/register', {
    body: { name: `Demo ${role}`, email, password: crypto.getRandomValues(new Uint32Array(4)).join('-'), role, location },
  });
  users[role] = { id: data.user.id, token: data.token };
}

function pin(name, at, color) {
  if (!map) return; // the page still works without the map
  if (!markers[name]) {
    markers[name] = L.circleMarker(at, { radius: 9, color, fillOpacity: 0.8 }).addTo(map).bindTooltip(name, { permanent: true });
  } else markers[name].setLatLng(at);
}

function render() {
  const status = order?.status;
  const open = status && !['DELIVERED', 'CANCELLED'].includes(status);
  $('place').disabled = Boolean(open);
  $('pay').disabled = !(status === 'PLACED' && order.payment_status !== 'PAID');
  $('cancel').disabled = !(status === 'PLACED');
  $('ask').disabled = !order;
  $('accept-order').disabled = !(status === 'PLACED' && order.payment_status === 'PAID');
  $('ready').disabled = status !== 'ACCEPTED';
  $('accept-offer').disabled = !offer;
  $('picked').disabled = !(status === 'READY' && order.rider_id === users.rider?.id);
  $('delivered').disabled = !(status === 'PICKED_UP' && order.rider_id === users.rider?.id);
  $('offer').textContent = offer
    ? `New offer. Accept before ${new Date(offer.expires_at).toLocaleTimeString()}.`
    : order?.rider_id ? 'You are carrying this order.' : 'No offer yet.';
  $('steps').replaceChildren(...STEPS.map((step) => {
    const li = document.createElement('li');
    li.textContent = step.replace('_', ' ');
    if (STEPS.indexOf(status) >= STEPS.indexOf(step)) li.className = 'done';
    return li;
  }));
}

function showFacts(eta) {
  if (!order) return;
  const time = order.status === 'DELIVERED' ? 'Delivered' : eta == null ? '' : `ETA about ${Math.ceil(eta / 60)} min`;
  const rider = order.rider_id ? 'rider assigned' : 'no rider yet';
  $('facts').textContent = `${order.status} · ₹${order.total} · payment ${order.payment_status} · ${rider} · ${time}`;
}

async function refresh() {
  order = await api('GET', `/api/orders/${order.id}`, { as: 'customer' });
  showFacts(order.eta_seconds);
  render();
}

// Live tracking over Server-Sent Events.
function track() {
  stream?.close();
  stream = new EventSource(`/api/orders/${order.id}/track?token=${users.customer.token}`);
  stream.addEventListener('snapshot', (e) => {
    const data = JSON.parse(e.data);
    order = data;
    if (data.rider_location) pin('Rider', data.rider_location, '#1565c0');
    showFacts(data.eta_seconds);
    render();
  });
  stream.addEventListener('status', (e) => {
    const data = JSON.parse(e.data);
    if (['DELIVERED', 'CANCELLED'].includes(data.status)) stream.close();
    refresh().catch(() => {});
  });
  stream.addEventListener('location', (e) => {
    const data = JSON.parse(e.data);
    pin('Rider', data, '#1565c0');
    showFacts(data.eta_seconds);
  });
  stream.addEventListener('eta', (e) => showFacts(JSON.parse(e.data).eta_seconds));
}

// The rider "drives": each tick moves towards the restaurant, then the customer.
function move() {
  if (!order?.rider_id || order.rider_id !== users.rider.id) return;
  const target = order.status === 'PICKED_UP' ? order.drop : order.status === 'READY' ? order.pickup : null;
  if (!target) return;
  riderPos = { lat: riderPos.lat + (target.lat - riderPos.lat) * 0.3, lng: riderPos.lng + (target.lng - riderPos.lng) * 0.3 };
}

async function riderTick() {
  try {
    move();
    await api('POST', `/api/riders/${users.rider.id}/location`, { as: 'rider', body: riderPos });
    pin('Rider', riderPos, '#1565c0');
  } catch (err) {
    $('message').textContent = err.message;
  }
}

async function pollOffers() {
  try {
    const { offers } = await api('GET', `/api/riders/${users.rider.id}/offers`, { as: 'rider' });
    offer = offers.find((o) => o.order_id === order?.id) || null;
    render();
  } catch { /* try again on the next poll */ }
}

on('start', async () => {
  const restaurantAt = CENTER;
  const home = { lat: CENTER.lat - 0.012, lng: CENTER.lng - 0.01 };
  await register('restaurant', restaurantAt);
  await register('customer', home);
  await register('rider');
  $('panels').hidden = false;
  $('tracking').hidden = false;
  $('start').hidden = true;
  if (window.L) {
    map = L.map('map').setView(CENTER, 14);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap contributors' }).addTo(map);
  } else $('map').textContent = 'Map could not be loaded.';
  pin('Restaurant', restaurantAt, '#c62828');
  pin('Customer', home, '#2e7d32');
  await riderTick();
  setInterval(riderTick, PING_MS);
  setInterval(pollOffers, 1500);
});

on('place', async () => {
  offer = null;
  order = await api('POST', '/api/orders', {
    as: 'customer',
    headers: { 'Idempotency-Key': `demo-${Date.now()}` },
    body: { restaurant_id: users.restaurant.id, items: [{ name: $('dish').value, qty: Number($('qty').value) }] },
  });
  $('answer').textContent = '';
  showFacts();
  track();
});

on('pay', async () => {
  await api('POST', '/demo/pay', { as: 'customer', body: { order_id: order.id, amount: order.total } });
  await refresh();
});

const setStatus = (as, status) => async () => {
  await api('POST', `/api/orders/${order.id}/status`, { as, body: { status } });
  await refresh();
};
on('cancel', setStatus('customer', 'CANCELLED'));
on('accept-order', setStatus('restaurant', 'ACCEPTED'));
on('ready', setStatus('restaurant', 'READY'));
on('picked', setStatus('rider', 'PICKED_UP'));
on('delivered', setStatus('rider', 'DELIVERED'));

on('accept-offer', async () => {
  await api('POST', `/api/riders/${users.rider.id}/offers/${offer.offer_id}/accept`, { as: 'rider' });
  offer = null;
  await refresh();
});

on('ask', async () => {
  const res = await api('POST', '/api/support/ask', { as: 'customer', body: { question: $('question').value, order_id: order.id } });
  $('answer').textContent = res.answer;
});
