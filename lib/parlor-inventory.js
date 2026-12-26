const PARLOR_LIMITS = require('./parlor-allocation.json');
const EXIT_ZERO_ID = 'exit-zero';

function configuredLimits() {
  const allocation = Number(process.env.EXIT_ZERO_WEBSITE_ALLOCATION);
  return Number.isSafeInteger(allocation) && allocation > 0
    ? { ...PARLOR_LIMITS, [EXIT_ZERO_ID]: allocation }
    : PARLOR_LIMITS;
}

function central() {
  return process.env.ORDERDESK_WEBSITE_STOCK === 'true' && process.env.ORDERDESK_LIVE_WRITE === 'true';
}
const skuByProduct = {
  green:'HOH-BUN-GRN-01', pink:'HOH-BUN-PNK', blue:'HOH-BUN-BLU',
  'tortoise-blonde':'HH-TO-BT', 'tortoise-classic':'HH-TO-CT',
  'exit-zero':'HOH-EXIT-ZERO','parlor-bamboo-chair':'HOH-CHAIR',
  'parlor-curio-cabinet':'HOH-CAB','parlor-accent-lamp':'HOH-LAMP'
};
for(const [color,suffix] of Object.entries({green:'GRN',navy:'BLU',pink:'PNK'})){
  skuByProduct['parlor-lantern-'+color]='HOH-LAN-'+suffix;
  skuByProduct['parlor-pagoda-frame-'+color]='HOH-PAG-'+suffix;
}
function components(items) {
  return items.flatMap(({productId,quantity})=>(productId==='trio'?['green','blue','pink']:[productId]).map(id=>({productId:id,quantity})));
}
async function sellable(){
  const env=process.env;
  if(env.ORDERDESK_STORE_ID!=='136099'||!env.ORDERDESK_API_KEY)throw new Error('Store unavailable');
  const response=await fetch('https://app.orderdesk.me/api/v2/inventory-items',{
    headers:{'ORDERDESK-STORE-ID':env.ORDERDESK_STORE_ID,'ORDERDESK-API-KEY':env.ORDERDESK_API_KEY},
    cache:'no-store',signal:AbortSignal.timeout(8000)
  });
  if(!response.ok)throw new Error('Stock read failed');
  const rows=(await response.json()).inventory_items;
  if(!Array.isArray(rows))throw new Error('Missing stock');
  const limits=configuredLimits();
  return Object.fromEntries(Object.entries(skuByProduct).map(([id,sku])=>{
    const matches=rows.filter(row=>row.code===sku);
    if(matches.length!==1 || !/^-?\d+$/.test(String(matches[0].stock)) || !Number.isSafeInteger(Number(matches[0].stock)))throw new Error('Ambiguous stock');
    // Bamboo Chair is governed by Order Desk in central mode; retain the legacy zero cap only for fallback mode.
    const cap=id==='parlor-bamboo-chair'&&central()?Number.MAX_SAFE_INTEGER:(limits[id]??Number.MAX_SAFE_INTEGER);
    return [id,Math.max(0,Math.min(Number(matches[0].stock),cap))];
  }));
}
// Store only outstanding reservations in this namespace. Order Desk owns paid sales.
// Reject a stale snapshot if a paid hold cleared during the inventory read.
const HOLD=`
if redis.call('EXISTS',KEYS[4])==1 then return -3 end
if redis.call('HEXISTS',KEYS[2],ARGV[3])==1 then return 1 end
if (redis.call('GET',KEYS[3]) or '0')~=ARGV[4] then return -2 end
local caps=cjson.decode(ARGV[1]);local items=cjson.decode(ARGV[2])
for _,i in ipairs(items) do
 if not caps[i.productId] or caps[i.productId]-tonumber(redis.call('HGET',KEYS[1],i.productId) or '0')<i.quantity then return 0 end
end
for _,i in ipairs(items) do redis.call('HINCRBY',KEYS[1],i.productId,i.quantity) end
redis.call('HSET',KEYS[2],ARGV[3],ARGV[2]);return 1`;
const CLEAR=`
local raw=redis.call('HGET',KEYS[2],ARGV[1]);if not raw then return 0 end
if ARGV[2]~='' and redis.call('HGET',KEYS[3],ARGV[1])~=ARGV[2] then return -1 end
for _,i in ipairs(cjson.decode(raw)) do redis.call('HINCRBY',KEYS[1],i.productId,-i.quantity) end
redis.call('HDEL',KEYS[2],ARGV[1]);redis.call('HDEL',KEYS[3],ARGV[1]);redis.call('INCR',KEYS[4]);return 1`;
async function clearHold(id,session=''){
  const n=namespace();
  const result=await command(['EVAL',CLEAR,4,n+':pending',n+':holds',n+':sessions',n+':revision',id,session]);
  if(result!==0 && result!==1) throw new Error('Reservation mismatch');
}
function namespace() {
  if(central())return 'hoh:orderdesk:136099:'+ (process.env.VERCEL_ENV==='production'?'production':'preview');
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
  const limits = central()?skuByProduct:configuredLimits();
  const merged = new Map();
  for (const item of items) {
    if (!Object.hasOwn(limits, item.productId) || !Number.isInteger(item.quantity) || item.quantity < 1) throw new Error('Invalid inventory item');
    merged.set(item.productId, (merged.get(item.productId) || 0) + item.quantity);
  }
  const selected = [...merged].map(([productId, quantity]) => ({productId, quantity}));
  const n = namespace();
  if(central()){
    const revision=String(await command(['GET',n+':revision'])??0);
    const stock=await sellable();
    const result=await command(['EVAL',HOLD,4,n+':pending',n+':holds',n+':revision','hoh:inventory:replacement:v2:live:control',JSON.stringify(stock),JSON.stringify(selected),id,revision]);
    if(result===1)return;
    if(result===0)throw Object.assign(new Error('Insufficient stock'),{code:'OUT_OF_STOCK'});
    throw new Error('Inventory changed; retry');
  }
  const result = await command(['EVAL', RESERVE, 2, `${n}:stock`, `${n}:holds`, JSON.stringify(limits), JSON.stringify(selected), id]);
  if (result !== 1) { const error = new Error('Insufficient stock'); error.code = 'OUT_OF_STOCK'; throw error; }
}
async function release(id) {
  if(central())return clearHold(id);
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
    else if (!central() && session.status === 'complete') await command(['HDEL', `${n}:sessions`, id]);
  }
}
async function inventory(secret) {
  if (secret) await reconcile(secret);
  if(central()){
    const n=namespace(), revision=await command(['GET',n+':revision']);
    const stock=await sellable(), ids=Object.keys(stock);
    const pending=await command(['HMGET',n+':pending',...ids]);
    if(!Array.isArray(pending)||pending.length!==ids.length||revision!==await command(['GET',n+':revision']))throw new Error('Stock changed');
    return Object.fromEntries(ids.map((id,i)=>[id,{limit:stock[id],available:Math.max(0,stock[id]-Number(pending[i]??0))}]));
  }
  const limits = configuredLimits();
  const n=namespace();
  const args=['EVAL',"local limits=cjson.decode(ARGV[1]);for id,qty in pairs(limits) do redis.call('HSETNX',KEYS[1],id,qty) end;return redis.call('HGETALL',KEYS[1])",1,`${n}:stock`,JSON.stringify(limits)];
  const raw=await command(args);
  const values=Array.isArray(raw)?Object.fromEntries(Array.from({length:raw.length/2},(_,i)=>[raw[i*2],Number(raw[i*2+1])])):raw;
  return Object.fromEntries(Object.keys(limits).map(id=>[id,{limit:limits[id],available:limits[id] === 0 ? 0 : Number(values[id])}]));
}
const replacement=require('./replacement-checkout');
const selected=replacement.mode(process.env);
const legacy={central,components,clearHold,sellable,inventory,reserve,release,attach,reconcile,EXIT_ZERO_ID,command};
module.exports=selected?{...legacy,...replacement.adapter(replacement.storeFor(command,process.env),process.env),replacementMode:selected,command}:legacy;
