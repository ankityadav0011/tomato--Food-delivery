// Rider positions live only in Redis: fast to write, nothing to clean up in MongoDB.
const { redis } = require('../../db/redis');
const config = require('../../config');

const GEO = 'riders:geo'; // position of every online rider
const SEEN = 'riders:seen'; // rider -> time of last ping (ms)

async function savePing(riderId, lat, lng) {
  const event = JSON.stringify({ type: 'location', rider_id: riderId, lat, lng, at: new Date().toISOString() });
  // One network round trip for all four commands.
  await redis
    .multi()
    .geoadd(GEO, lng, lat, riderId) // longitude comes first
    .zadd(SEEN, Date.now(), riderId)
    .set(`rider:pos:${riderId}`, JSON.stringify({ lat, lng }), 'PX', config.riderSilentMs)
    .publish(`rider:${riderId}`, event)
    .exec();
}

async function getPosition(riderId) {
  const raw = await redis.get(`rider:pos:${riderId}`);
  return raw ? JSON.parse(raw) : null; // null = offline
}

// Online riders within radius, nearest first.
async function nearbyRiders({ lat, lng }, radiusKm) {
  const rows = await redis.geosearch(GEO, 'FROMLONLAT', lng, lat, 'BYRADIUS', radiusKm, 'km', 'ASC', 'COUNT', 500, 'WITHDIST');
  if (!rows.length) return [];
  const seen = await redis.zmscore(SEEN, ...rows.map((r) => r[0]));
  const cutoff = Date.now() - config.riderSilentMs;
  return rows.map(([id, dist], i) => ({ id, km: Number(dist), seen: Number(seen[i]) })).filter((r) => r.seen > cutoff);
}

// Removes riders silent for too long (GEO sets cannot expire single members).
// A Lua script runs atomically, so a fresh ping cannot slip in between read and delete.
const PRUNE = `
local stale = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1], 'LIMIT', 0, 1000)
for _, id in ipairs(stale) do
  redis.call('ZREM', KEYS[1], id)
  redis.call('ZREM', KEYS[2], id)
end
return #stale`;
const pruneOffline = () => redis.eval(PRUNE, 2, GEO, SEEN, Date.now() - config.riderSilentMs);

const onlineRiderIds = () => redis.zrangebyscore(SEEN, Date.now() - config.riderSilentMs, '+inf');

module.exports = { savePing, getPosition, nearbyRiders, pruneOffline, onlineRiderIds };
