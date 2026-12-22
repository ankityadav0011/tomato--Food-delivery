// The single shape in which an order leaves the API.
const orderView = (o) => ({
  id: String(o._id),
  status: o.status,
  total: o.total,
  payment_status: o.paymentStatus,
  customer_id: String(o.customerId),
  restaurant_id: String(o.restaurantId),
  rider_id: o.riderId ? String(o.riderId) : null,
  items: o.items.map((i) => ({ name: i.name, qty: i.qty, price: i.price })),
  pickup: o.pickup,
  drop: o.drop,
  history: o.history.map((h) => ({ status: h.status, at: h.at, by: h.by })),
  created_at: o.createdAt,
});
module.exports = { orderView };
