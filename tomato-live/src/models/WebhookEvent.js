const { Schema, model } = require('mongoose');

// _id is the provider's event id, so the same event can only be stored once.
const schema = new Schema({ _id: String, orderId: Schema.Types.ObjectId, type: String }, { timestamps: true });

module.exports = model('WebhookEvent', schema);
