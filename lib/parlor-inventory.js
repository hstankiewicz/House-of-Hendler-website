const PARLOR_LIMITS = require('./parlor-allocation.json');
const EXIT_ZERO_ID = 'exit-zero';

function configuredLimits() {
  const allocation = Number(process.env.EXIT_ZERO_WEBSITE_ALLOCATION);
  return Number.isSafeInteger(allocation) && allocation > 0
    ? { ...PARLOR_LIMITS, [EXIT_ZERO_ID]: allocation }
    : PARLOR_LIMITS;
}
function namespace() {
  const branch = process.env.VERCEL_GIT_COMMIT_REF;
  // A staged production build of the review branch uses real services with its own ledger.
  if (branch === 'homepage-review-exit-zero') return 'hoh:exit-zero:review';
  return `hoh:parlor:website:20261009:${process.env.VERCEL_ENV === 'production' ? 'production' : 'preview'}`;
}
async function command(args) {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) throw new Error('Inventory storage is not configured');
  const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args), signal: AbortSignal.timeout(10000) });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error('Inventory storage unavailable');
  return data.result;
}
const RESERVE = `
local limits=cjson.decode(ARGV[1]);local items=cjson.decode(ARGV[2])
for id,qty in pairs(limits) do redis.call('HSETNX',KEYS[1],id,qty) end
if redis.call('HEXISTS',KEYS[2],ARGV[3])==1 then return 1 end
for _,item in ipairs(items) do
 if not limits[item.productId] or item.quantity<1 or item.quantity~=math.floor(item.quantity) then return -1 end
 if limits[item.productId]==0 or tonumber(redis.call('HGET',KEYS[1],item.productId))<item.quantity then return 0 end
end
for _,item in ipairs(items) do redis.call('HINCRBY',KEYS[1],item.productId,-item.quantity) end
redis.call('HSET',KEYS[2],ARGV[3],ARGV[2]);return 1`;
const RELEASE = `
local raw=redis.call('HGET',KEYS[2],ARGV[1]);if not raw then return 0 end
for _,item in ipairs(cjson.decode(raw)) do redis.call('HINCRBY',KEYS[1],item.productId,item.quantity) end
redis.call('HDEL',KEYS[2],ARGV[1]);redis.call('HDEL',KEYS[3],ARGV[1]);return 1`;
async function reserve(id, items) {
  const limits = configuredLimits();
  const merged = new Map();
  for (const item of items) {
    if (!Object.hasOwn(limits, item.productId) || !Number.isInteger(item.quantity) || item.quantity < 1) throw new Error('Invalid inventory item');
    merged.set(item.productId, (merged.get(item.productId) || 0) + item.quantity);
  }
  const selected = [...merged].map(([productId, quantity]) => ({productId, quantity}));
  const n = namespace();
  const result = await command(['EVAL', RESERVE, 2, `${n}:stock`, `${n}:holds`, JSON.stringify(limits), JSON.stringify(selected), id]);
  if (result !== 1) { const error = new Error('Insufficient stock'); error.code = 'OUT_OF_STOCK'; throw error; }
}
async function release(id) {
  const n = namespace();
  await command(['EVAL', RELEASE, 3, `${n}:stock`, `${n}:holds`, `${n}:sessions`, id]);
}
async function attach(id, sessionId) { await command(['HSET', `${namespace()}:sessions`, id, sessionId]); }
async function reconcile(secret) {
  const n = namespace(), raw = await command(['HGETALL', `${n}:sessions`]);
  const entries = Array.isArray(raw) ? Array.from({length:raw.length/2},(_,i)=>[raw[i*2],raw[i*2+1]]) : Object.entries(raw || {});
  for (const [id, sessionId] of entries) {
    const response = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {headers:{Authorization:`Bearer ${secret}`},signal:AbortSignal.timeout(10000)});
    const session = await response.json();
    if (!response.ok) throw new Error('Unable to reconcile inventory');
    if (session.status === 'expired') await release(id);
    // Completed checkouts retain their deduction permanently. No automatic restock.
    else if (session.status === 'complete') await command(['HDEL', `${n}:sessions`, id]);
  }
}
async function inventory(secret) {
  if (secret) await reconcile(secret);
  const limits = configuredLimits();
  const n=namespace();
  const args=['EVAL',"local limits=cjson.decode(ARGV[1]);for id,qty in pairs(limits) do redis.call('HSETNX',KEYS[1],id,qty) end;return redis.call('HGETALL',KEYS[1])",1,`${n}:stock`,JSON.stringify(limits)];
  const raw=await command(args);
  const values=Array.isArray(raw)?Object.fromEntries(Array.from({length:raw.length/2},(_,i)=>[raw[i*2],Number(raw[i*2+1])])):raw;
  return Object.fromEntries(Object.keys(limits).map(id=>[id,{limit:limits[id],available:limits[id] === 0 ? 0 : Number(values[id])}]));
}
module.exports = { inventory, reserve, release, attach, reconcile, EXIT_ZERO_ID };
