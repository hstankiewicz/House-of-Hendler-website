const { createHash, randomUUID, timingSafeEqual } = require('node:crypto');
const { central, inventory } = require('./parlor-inventory');
const products = {
  pink:'Palm Bunny Pink', green:'Palm Bunny Green', blue:'Palm Bunny Blue', trio:'The Palm Bunny Trio',
  'tortoise-blonde':'Tortoise Scallop Thread Organizer — Blonde Tortoise',
  'tortoise-classic':'Tortoise Scallop Thread Organizer — Classic Tortoise',
  'exit-zero':'Exit Zero Needle Minder',
  'parlor-bamboo-chair':'Bamboo Chair','parlor-curio-cabinet':'Curio Cabinet','parlor-accent-lamp':'Accent Lamp'
};
for(const color of ['green','navy','pink']){
  products['parlor-lantern-'+color]='Chinoiserie Lantern — '+color;
  products['parlor-pagoda-frame-'+color]='Pagoda Frame — '+color;
}
const prefix=()=> 'hoh:restock:v1:'+(process.env.VERCEL_ENV==='production'?'production':'preview')+':';
const ttl=90*24*60*60;
const hash=value=>createHash('sha256').update(value).digest('hex');
function ready(){
  return process.env.VERCEL_ENV === 'production' && central() && process.env.RESTOCK_NOTIFICATIONS_ENABLED==='true' &&
    Boolean(process.env.RESEND_API_KEY && process.env.RESTOCK_FROM_EMAIL && process.env.CRON_SECRET &&
      (process.env.UPSTASH_REDIS_REST_URL||process.env.KV_REST_API_URL) && (process.env.UPSTASH_REDIS_REST_TOKEN||process.env.KV_REST_API_TOKEN));
}
function validEmail(email){return typeof email==='string' && email.length<=254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email);}
function purchasable(id, stock){
  // Preserve current manual sold-out checkout restrictions until separately lifted.
  if (id==='parlor-bamboo-chair'||id==='tortoise-classic') return false;
  const ids=id==='trio'?['pink','green','blue']:[id];
  const counts=ids.map(i=>stock[i]?.available);
  if(counts.some(n=>n===0)) return false;
  return counts.every(n=>Number.isSafeInteger(n)&&n>0)?true:null;
}
async function command(args){
  const url=process.env.UPSTASH_REDIS_REST_URL||process.env.KV_REST_API_URL;
  const token=process.env.UPSTASH_REDIS_REST_TOKEN||process.env.KV_REST_API_TOKEN;
  const res=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(args),signal:AbortSignal.timeout(5000)});
  const data=await res.json();
  if(!res.ok||data.error)throw new Error('Waitlist unavailable');
  return data.result;
}
const signupScript=`
if redis.call('EXISTS',KEYS[1])==1 then return 1 end
local rate=redis.call('INCR',KEYS[3]); if rate==1 then redis.call('EXPIRE',KEYS[3],3600) end
if rate>10 then return 0 end
redis.call('SET',KEYS[1],ARGV[1],'EX',ARGV[2])
redis.call('ZADD',KEYS[2],ARGV[3],ARGV[4]);return 1`;
async function signup(id,email,ip){
  const key=hash(id+'\0'+email);
  const now=Date.now();
  const record={id,email,notificationId:randomUUID(),createdAt:now};
  return await command(['EVAL',signupScript,3,prefix()+'record:'+key,prefix()+'queue:'+id,prefix()+'rate:'+hash(ip),JSON.stringify(record),ttl,now,key])===1;
}
async function getStock(){if(!central())throw new Error('Central stock unavailable');return inventory();}
function authorized(header){
  const actual=Buffer.from(String(header||'')), expected=Buffer.from('Bearer '+String(process.env.CRON_SECRET||''));
  return !!process.env.CRON_SECRET && actual.length===expected.length && timingSafeEqual(actual,expected);
}
const removeScript=`if redis.call('GET',KEYS[1])==ARGV[1] then redis.call('DEL',KEYS[1]);redis.call('ZREM',KEYS[2],ARGV[2]);return 1 end return 0`;
async function processQueue(stock){
  let sent=0, failed=0;
  const lock=prefix()+'worker-lock', owner=randomUUID();
  if(await command(['SET',lock,owner,'NX','EX',300])!=='OK')return {sent,failed,busy:true};
  try{
    for(const [id,name] of Object.entries(products)){
      const queue=prefix()+'queue:'+id;
      await command(['ZREMRANGEBYSCORE',queue,'-inf',Date.now()-ttl*1000]);
      if(purchasable(id,stock)!==true)continue;
      const candidates=await command(['ZRANGE',queue,0,9]);
      for(const key of candidates||[]){
        if(sent+failed>=10)return {sent,failed};
        const recordKey=prefix()+'record:'+key;
        let raw=await command(['GET',recordKey]);
        if(!raw){await command(['ZREM',queue,key]);continue;}
        const record=JSON.parse(raw);
        // Persist a first-attempt timestamp. Do not retry uncertain deliveries beyond the
        // provider's idempotency window; leave them for an operator to reconcile.
        if(record.firstAttempt && Date.now()-record.firstAttempt>23*60*60*1000){failed++;continue;}
        if(!record.firstAttempt){
          record.firstAttempt=Date.now();raw=JSON.stringify(record);
          await command(['SET',recordKey,raw,'KEEPTTL']);
        }
        try{
          const result=await fetch('https://api.resend.com/emails',{
            method:'POST', headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'hoh-restock-'+record.notificationId},
            body:JSON.stringify({from:process.env.RESTOCK_FROM_EMAIL,to:[record.email],subject:name+' is back in stock!',
              text:'Worth the wait! '+name+' is available again at House of Hendler. Shop while supplies last: https://houseofhendler.com/shop.html\n\nYou received this one-time email because you requested a restock notification for this product.'}),signal:AbortSignal.timeout(4000)
          });
          if(!result.ok)throw new Error('Notification delivery failed');
          await command(['EVAL',removeScript,2,recordKey,queue,raw,key]);sent++;
        }catch(_){failed++;}
      }
    }
    return {sent,failed};
  }finally{await command(['EVAL',"if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",1,lock,owner]);}
}
module.exports={ready,products,validEmail,purchasable,signup,getStock,authorized,processQueue};
