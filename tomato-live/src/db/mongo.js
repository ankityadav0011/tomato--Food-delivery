const mongoose = require('mongoose');
const config = require('../config');

// Transactions need a replica set (MongoDB Atlas already is one).
async function connectMongo() {
  await mongoose.connect(config.mongoUrl, { maxPoolSize: 50 });
  // Build unique indexes BEFORE serving traffic: our safety rules depend on them.
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
}

// Runs fn inside a transaction. MongoDB retries it automatically on write conflicts.
async function inTransaction(fn) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

module.exports = { connectMongo, inTransaction, mongoose };
