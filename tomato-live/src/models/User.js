const { Schema, model } = require('mongoose');

const point = { lat: Number, lng: Number };

const userSchema = new Schema(
  {
    role: { type: String, enum: ['customer', 'restaurant', 'rider', 'admin'], required: true },
    name: String,
    email: { type: String, lowercase: true },
    passwordHash: String,
    location: point,
    menu: [{ _id: false, itemId: String, name: String, price: Number }],
    // Riders only. load = pending offers + orders being carried. Never exceeds capacity.
    capacity: { type: Number, default: 2 },
    load: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);
userSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });

module.exports = model('User', userSchema);
