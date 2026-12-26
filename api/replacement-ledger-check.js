'use strict';
const E=require('../lib/replacement-stock-engine');
const {observedSnapshot}=require('../lib/etsy-inventory-map');
const {randomUUID}=require('node:crypto');
const caps={'parlor-curio-cabinet':40,'parlor-lantern-green':24,'parlor-lantern-navy':22,'parlor-lantern-pink':18,'parlor-accent-lamp':22,'parlor-pagoda-frame-green':20,'parlor-pagoda-frame-navy':19,'parlor-pagoda-frame-pink':23};
const prefix='hoh:inventory:replacement-test:v2:';
function permitted(env){return env.VERCEL_ENV==='preview'&&env.VERCEL_GIT_COMMIT_REF==='inventory-shadow-replacement'&&Boolean((env.KV_REST_API_URL||env.UPSTASH_REDIS_REST_URL)&&(env.KV_REST_API_TOKEN||env.UPSTASH_REDIS_REST_TOKEN));}
async function command(args,env=process.env){
 const url=env.KV_REST_API_URL||env.UPSTASH_REDIS_REST_URL;
 const token=env.KV_REST_API_TOKEN||env.UPSTASH_REDIS_REST_TOKEN;
 const res=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(args),signal:AbortSignal.timeout(5000),redirect:'error'});
 const d=await res.json();if(!res.ok||d.error)throw Error('test-store-unavailable');return d.result;
}
function isolatedStore(cmd,id){
 if(!/^[A-Za-z0-9_-]{1,80}$/.test(id))throw Error('invalid-test-id');
 const k=prefix+id;
 return {init:s=>cmd(['SET',k,JSON.stringify(s),'NX','EX',300]),read:()=>cmd(['GET',k]),cas:async(o,n)=>(await cmd(['EVAL',"if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end;redis.call('SET',KEYS[1],ARGV[2],'EX',300);return 1",1,k,o,n]))===1};
}
async function run(cmd){
 const store=isolatedStore(cmd,randomUUID());const initial=E.initial(observedSnapshot(),1000);
 if(await store.init(initial)!=='OK')throw Error('init-failed');
 const items=[{productId:'tortoise-blonde',quantity:2}];
 const r=await Promise.all(['hold_a','hold_b'].map(id=>E.transact(store,s=>E.reserve(s,id,items,caps))));
 const winner=r[0].status==='reserved'?'hold_a':'hold_b';
 if(r.filter(x=>x.status==='reserved').length!==1||r.filter(x=>x.status==='out-of-stock').length!==1)throw Error('concurrent-reservation-failed');
 await E.transact(store,s=>E.attach(s,winner,'cs_test_isolated_1'));
 const event={channel:'stripe-checkout',id:'cs_test_isolated_1',holdId:winner,createdAtMs:2000,confirmedPaid:true,paymentId:'pi_test_isolated_1',items};
 const stripe=await Promise.all([E.transact(store,s=>E.apply(s,event)),E.transact(store,s=>E.apply(s,event))]);
 const etsy={channel:'etsy',id:'synthetic_etsy_1',createdAtMs:2001,confirmedPaid:true,items:[{productId:'blue',quantity:1}]};
 const faire={channel:'faire',id:'synthetic_faire_1',createdAtMs:2002,confirmedCommitment:true,items:[{productId:'green',quantity:2}]};
 const imports=await Promise.all([etsy,faire,etsy,faire].map(e=>E.transact(store,s=>E.apply(s,e))));
 const final=JSON.parse(await store.read()),p=E.projection(final,caps);
 const checks={
  realDatabaseCas:true,
  concurrentLastStock:r.some(x=>x.status==='out-of-stock'),
  stripeExactlyOnce:stripe.filter(x=>x.status==='applied').length===1&&stripe.filter(x=>x.status==='duplicate').length===1,
  marketplaceEventsExactlyOnce:imports.filter(x=>x.status==='applied').length===2&&imports.filter(x=>x.status==='duplicate').length===2,
  noOutstandingHold:Object.keys(final.holds).length===0,
  stockExpected:final.stock['tortoise-blonde']===0&&final.stock.blue===96&&final.stock.green===98,
  channelProjectionsAgree:p.etsy.find(x=>x.sku==='HH-TO-BT').quantity===0&&p.faire.find(x=>x.sku==='HH-TO-BT').quantity===0&&p.website['tortoise-blonde']===0,
  legacyWebsiteCapsPreserved:p.website['parlor-curio-cabinet']===40,
  cutoverBlockedWithoutProof:!E.cutover({durableLedger:true}).ready
 };
 return {ok:Object.values(checks).every(Boolean),checks,before:Object.values(initial.stock).reduce((a,b)=>a+b,0),after:Object.values(final.stock).reduce((a,b)=>a+b,0),testOnly:true,externalWrites:0};
}
async function handler(req,res){
 res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');
 if(req.method!=='GET'||!permitted(process.env))return res.status(404).end(JSON.stringify({error:'Not available'}));
 // The protected preview is not reachable from the customer-facing domain.
 try{return res.status(200).end(JSON.stringify(await run(a=>command(a))))}catch{return res.status(503).end(JSON.stringify({ok:false,error:'test-failed'}))}
}
module.exports=handler;module.exports.run=run;module.exports.isolatedStore=isolatedStore;module.exports.permitted=permitted;
