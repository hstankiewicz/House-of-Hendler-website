'use strict';
// Review-only data boundary. These adapters never read or write a production
// stock key. The non-production fixture is deliberately fictional.
const E=require('./replacement-stock-engine');
const W=require('./wholesale-checkout-plan');
const crypto=require('node:crypto');
const BRANCH='wholesale-portal-review-20270101';
const PREFIX='hoh:wholesale:review:v1:';
const privateKey=()=>crypto.randomBytes(32).toString('hex');
const clone=x=>JSON.parse(JSON.stringify(x));
function initial(now=Date.now()){
 const stock=Object.fromEntries(Object.keys(W.catalog).map(id=>[id,id.startsWith('tortoise-')?0:30]));
 return {schema:'wholesale-review-v1',revision:0,inventory:E.initial(stock,now-1000),
  accounts:{},tokens:{},sessions:{},limits:{},quotes:{},orders:{},outbox:{},marketplaceEvents:{},alerts:{},tracker:{},fulfillment:{},marketplaces:{website:{},etsy:{},faire:{},revision:-1}};
}
function memory(seed=initial()){
 let raw=JSON.stringify(seed);
 return {kind:'review',read:async()=>raw,cas:async(old,next)=>{if(raw!==old)return false;raw=next;return true}};
}
function assertReview(env){
 if(env.VERCEL_ENV!=='preview'||env.VERCEL_GIT_COMMIT_REF!==BRANCH||env.HOH_WHOLESALE_REVIEW_ENABLED!=='true')throw Error('REVIEW_DISABLED');
}
function redis(env,namespace,fetchImpl=fetch){
 assertReview(env);
 if(!/^[a-f0-9]{32,64}$/.test(namespace)||!env.KV_REST_API_URL||!env.KV_REST_API_TOKEN)throw Error('REVIEW_STORE_NOT_CONFIGURED');
 const key=PREFIX+namespace;
 // Allowlisted commands constructed here. No arbitrary key, no production prefix.
 const command=async(args)=>{
  const response=await fetchImpl(env.KV_REST_API_URL,{method:'POST',headers:{Authorization:'Bearer '+env.KV_REST_API_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(args),redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error('REVIEW_STORE_UNAVAILABLE');
  const obj=await response.json();if(obj.error)throw Error('REVIEW_STORE_UNAVAILABLE');return obj.result;
 };
 return {kind:'review',read:async()=>{
  let s=await command(['GET',key]);if(s==null){await command(['SET',key,JSON.stringify(initial()),'NX','EX',86400]);s=await command(['GET',key]);}
  return s;
 },cas:async(old,next)=>await command(['EVAL',"if redis.call('GET',KEYS[1]) ~= ARGV[1] then return 0 end; redis.call('SET',KEYS[1],ARGV[2],'EX',86400); return 1",1,key,old,next])===1};
}
async function change(store,fn){
 if(store.kind!=='review')throw Error('REVIEW_STORE_REQUIRED');
 for(let tries=0;tries<15;tries++){
  const raw=await store.read(),s=JSON.parse(raw);
  if(s?.schema!=='wholesale-review-v1')throw Error('WRONG_REVIEW_SCHEMA');
  const next=clone(s),answer=fn(next);
  next.revision=s.revision+1;
  if(await store.cas(raw,JSON.stringify(next)))return answer;
 }
 throw Error('REVIEW_CONTENTION');
}
module.exports={BRANCH,PREFIX,initial,memory,redis,change,privateKey,assertReview};
