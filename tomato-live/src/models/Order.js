const { Schema, model } = require('mongoose');

const STATUSES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'];
const point = { _id: false, lat: Number, lng: Number };

const orderSchema = new Schema(
  {
    customerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    restaurantId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    riderId: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    items: [{ _id: false, name: String, qty: Number, price: Number }],
    total: { type: Number, required: true },
    status: { type: String, enum: STATUSES, default: 'PLACED' },
    paymentStatus: { type: String, enum: ['PENDING', 'PAID', 'REFUND_DUE'], default: 'PENDING' },
    pickup: point,
    drop: point,
    history: [{ _id: false, status: String, at: Date, by: String }],
    triedRiders: [Schema.Types.ObjectId],
    dispatchSeq: { type: Number, default: 0 }, // bumped to lock the order during dispatch
  },
  { timestamps: true },
);
orderSchema.index({ status: 1, riderId: 1, createdAt: 1 });

module.exports = model('Order', orderSchema);
