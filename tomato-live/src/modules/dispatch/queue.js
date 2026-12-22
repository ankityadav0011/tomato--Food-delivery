const { Queue } = require('bullmq');
const { redis } = require('../../db/redis');

const QUEUE = 'dispatch';
const queue = new Queue(QUEUE, {
  connection: redis,
  defaultJobOptions: { removeOnComplete: true, removeOnFail: true, attempts: 3, backoff: { type: 'fixed', delay: 500 } },
});

// jobId stops the same order from being queued twice at once.
const enqueueDispatch = (orderId) => queue.add('dispatch', { orderId: String(orderId) }, { jobId: `dispatch-${orderId}` });
const enqueueExpiry = (offerId, delay) => queue.add('expire', { offerId: String(offerId) }, { jobId: `expire-${offerId}`, delay });

module.exports = { QUEUE, queue, enqueueDispatch, enqueueExpiry };
