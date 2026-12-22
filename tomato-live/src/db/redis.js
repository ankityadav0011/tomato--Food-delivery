const Redis = require('ioredis');
const config = require('../config');

// maxRetriesPerRequest: null is required by BullMQ.
const createRedis = () => new Redis(config.redisUrl, { maxRetriesPerRequest: null });
const redis = createRedis();

module.exports = { redis, createRedis };
