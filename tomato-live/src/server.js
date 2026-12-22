const config = require('./config');
const { connectMongo, mongoose } = require('./db/mongo');
const { redis } = require('./db/redis');
const { createApp } = require('./app');
const { seedAdmin } = require('./modules/auth/routes');
const { startWorker } = require('./modules/dispatch/worker');
const { closeEvents } = require('./modules/tracking/events');
const { queue } = require('./modules/dispatch/queue');

async function start() {
  const app = createApp(); // loads all models before indexes are built
  await connectMongo();
  await seedAdmin();
  const stopWorker = startWorker();
  const server = app.listen(config.port, () => console.log(`Tomato Live on :${config.port}  (docs at /docs)`));

  const stop = async () => {
    server.closeAllConnections();
    server.close();
    await stopWorker();
    await queue.close();
    closeEvents();
    redis.disconnect();
    await mongoose.disconnect();
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop().then(() => process.exit(0)));
  return { server, stop };
}

if (require.main === module) {
  start().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { start };
