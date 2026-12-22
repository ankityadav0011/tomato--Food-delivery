const { Schema, model } = require('mongoose');

const offerSchema = new Schema(
  {
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
    riderId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: ['PENDING', 'ACCEPTED', 'EXPIRED', 'CANCELLED'], default: 'PENDING' },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);
// The database itself refuses a second live offer or a second winner for one order.
offerSchema.index({ orderId: 1 }, { unique: true, name: 'one_pending_per_order', partialFilterExpression: { status: 'PENDING' } });
offerSchema.index({ orderId: 1, status: 1 }, { unique: true, name: 'one_accepted_per_order', partialFilterExpression: { status: 'ACCEPTED' } });
offerSchema.index({ riderId: 1, status: 1 });
offerSchema.index({ status: 1, expiresAt: 1 });

module.exports = model('Offer', offerSchema);
