// Dispatch never runs inside an HTTP request: this worker pulls jobs from the queue.
const { Worker } = require('bullmq');
const { createRedis } = require('../../db/redis');
const config = require('../../config');
const { QUEUE } = require('./queue');
const { offerOrder, expireOffer, sweep } = require('./service');
const { pruneOffline } = require('../riders/location.service');

function startWorker() {
  const connection = createRedis();
  const worker = new Worker(
    QUEUE,
    async (job) => (job.name === 'expire' ? expireOffer(job.data.offerId) : void (await offerOrder(job.data.orderId))),
    { connection, concurrency: config.workerConcurrency },
  );
  worker.on('error', (err) => console.error('worker error', err.message));
  worker.on('failed', (job, err) => console.error('job failed', job?.name, err.message));

  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await pruneOffline();
      await sweep();
    } catch (err) {
      console.error('sweep failed', err.message);
    } finally {
      running = false;
    }
  }, config.sweepMs);

  return async () => {
    clearInterval(timer);
    await worker.close();
    connection.disconnect();
  };
}

module.exports = { startWorker };
