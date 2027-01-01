'use strict';
// Durable account storage, separate from inventory and the review namespace.
// No stock or order commands can be constructed here. The production feature
// remains disabled unless explicitly configured after the launch review.
const crypto=require('node:crypto');
const KEY='hoh:wholesale:accounts:v1';
const initial=()=>({schema:1,revision:0,accounts:{},tokens:{},sessions:{},limits:{},outbox:{}});
function codec(key){
 if(!Buffer.isBuffer(key)||key.length!==32)throw Error('ACCOUNT_ENCRYPTION_REQUIRED');
 const aad=Buffer.from(KEY);
 return {
  encode(state){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);c.setAAD(aad);
   const data=Buffer.concat([c.update(JSON.stringify(state)),c.final()]);
   return [iv,c.getAuthTag(),data].map(x=>x.toString('base64url')).join('.');},
  decode(raw){const parts=String(raw).split('.');if(parts.length!==3)throw Error('ACCOUNT_DATA_REVIEW');
   const [iv,tag,data]=parts.map(x=>Buffer.from(x,'base64url'));const c=crypto.createDecipheriv('aes-256-gcm',key,iv);c.setAAD(aad);c.setAuthTag(tag);
   const s=JSON.parse(Buffer.concat([c.update(data),c.final()]).toString('utf8'));
   if(s.schema!==1||!Number.isSafeInteger(s.revision)||!s.accounts||!s.tokens||!s.sessions||!s.limits||!s.outbox)throw Error('ACCOUNT_DATA_REVIEW');return s;}
 };
}
function memory(key){
 const c=codec(key);let raw=c.encode(initial());
 return {readRaw:async()=>raw,decode:c.decode,encode:c.encode,cas:async(expected,next)=>{if(raw!==expected)return false;raw=next;return true}};
}
function production(env=process.env,{fetchImpl=fetch}={}){
 if(env.VERCEL_ENV!=='production'||env.HOH_WHOLESALE_LIVE_ENABLED!=='true')throw Error('WHOLESALE_DISABLED');
 const rawKey=env.HOH_WHOLESALE_ACCOUNT_ENCRYPTION_KEY;
 if(!/^[a-f0-9]{64}$/i.test(rawKey||'')||!env.KV_REST_API_URL||!env.KV_REST_API_TOKEN)throw Error('ACCOUNT_STORAGE_REQUIRED');
 const c=codec(Buffer.from(rawKey,'hex'));
 const command=async(args)=>{
  const r=await fetchImpl(env.KV_REST_API_URL,{method:'POST',headers:{Authorization:'Bearer '+env.KV_REST_API_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(args),redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!r.ok)throw Error('ACCOUNT_STORAGE_UNAVAILABLE');const d=await r.json();if(d.error)throw Error('ACCOUNT_STORAGE_UNAVAILABLE');return d.result;
 };
 return {readRaw:async()=>{
  let raw=await command(['GET',KEY]);if(raw===null){await command(['SET',KEY,c.encode(initial()),'NX']);raw=await command(['GET',KEY]);}
  if(typeof raw!=='string')throw Error('ACCOUNT_STORAGE_UNAVAILABLE');return raw;
 },decode:c.decode,encode:c.encode,cas:async(expected,next)=>await command(['EVAL',"if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end;redis.call('SET',KEYS[1],ARGV[2]);return 1",1,KEY,expected,next])===1};
}
async function change(store,fn){
 for(let attempt=0;attempt<12;attempt++){
  const raw=await store.readRaw(),s=store.decode(raw),result=fn(s);s.revision++;
  const next=store.encode(s);
  // A bounded encrypted record fails closed instead of dropping existing account data.
  // Move to per-record storage before this limit is reached.
  if(Buffer.byteLength(next)>4*1024*1024)throw Error('ACCOUNT_STORAGE_CAPACITY');
  if(await store.cas(raw,next))return result;
 }throw Error('ACCOUNT_STORAGE_BUSY');
}
module.exports={KEY,codec,memory,production,change};
