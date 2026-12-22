const { Schema, model } = require('mongoose');

const schema = new Schema({
  customerId: { type: Schema.Types.ObjectId, required: true },
  key: { type: String, required: true },
  requestHash: { type: String, required: true },
  orderId: { type: Schema.Types.ObjectId, required: true },
  createdAt: { type: Date, default: Date.now, expires: 86400 },
});
schema.index({ customerId: 1, key: 1 }, { unique: true });

module.exports = model('IdempotencyKey', schema);
