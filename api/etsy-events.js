'use strict';
const E=require('../lib/etsy-event-shadow'),{session}=require('../lib/etsy-session');
const config={api:{bodyParser:false}};
async function rawBody(req){
 if(typeof req[Symbol.asyncIterator]!=='function'){if(Buffer.isBuffer(req.body))return req.body;throw Error('raw-body-unavailable')}
 const chunks=[];let size=0;
 for await(const part of req){const b=Buffer.isBuffer(part)?part:Buffer.from(part);size+=b.length;if(size>65536)throw Error('body-too-large');chunks.push(b)}
 return Buffer.concat(chunks);
}
async function command(args,env=process.env){
 const url=env.KV_REST_API_URL||env.UPSTASH_REDIS_REST_URL,token=env.KV_REST_API_TOKEN||env.UPSTASH_REDIS_REST_TOKEN;
 if(!url||!token)throw Error('storage-unavailable');
 const r=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(args),signal:AbortSignal.timeout(5000),redirect:'error'});
 const b=await r.json();if(!r.ok||b.error)throw Error('storage-unavailable');return b.result;
}
async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 const env=process.env;
 if(req.method==='GET'&&env.VERCEL_ENV==='production'&&env.CRON_SECRET&&req.headers.authorization==='Bearer '+env.CRON_SECRET){
  if(env.HOH_REPLACEMENT_MODE!=='live')return res.status(204).end();
  try{await require('../lib/replacement-marketplaces').reconcileAll(command,env);return res.status(204).end()}catch{console.warn('HOH_MARKETPLACES reconciliation-hold');return res.status(503).end()}
 }
 if(env.VERCEL_ENV!=='production'||env.HOH_ETSY_SHADOW_EVENTS!=='true'||!env.ETSY_WEBHOOK_SIGNING_SECRET)return res.status(404).end();
 if(req.method!=='POST')return res.status(405).end();
 let raw,event;
 try{raw=await rawBody(req);if(![env.ETSY_WEBHOOK_SIGNING_SECRET,env.ETSY_WEBHOOK_CANCELED_SECRET].filter(Boolean).some(secret=>E.verified(raw,req.headers,secret)))return res.status(401).end();event=JSON.parse(raw);if(event.event_type==='order.canceled'&&env.ETSY_WEBHOOK_CANCELED_SECRET&&!E.verified(raw,req.headers,env.ETSY_WEBHOOK_CANCELED_SECRET))return res.status(401).end();if(event.event_type==='order.paid'&&!E.verified(raw,req.headers,env.ETSY_WEBHOOK_SIGNING_SECRET))return res.status(401).end()}catch{return res.status(400).end()}
 if(!['order.paid','order.canceled'].includes(event?.event_type))return res.status(204).end();
 try{
  const credentials=await session(env,{command});
  const status=await E.ingest({event,credentials,command});
  if(env.HOH_REPLACEMENT_MODE==='live'){
   const {storeFor}=require('../lib/replacement-checkout'),{transact,apply}=require('../lib/replacement-stock-engine'),{get}=require('../lib/etsy-readonly');
   const id=E.resource(event,credentials.tokens.shopId),store=storeFor(command,env);
   const receipt=await get('shops/'+credentials.tokens.shopId+'/receipts/'+id,{credentials});
   const ev=E.normalized(receipt,event.event_type,id);
   if(ev.review&&event.event_type!=='order.canceled')throw Error('etsy-order-review');
   const r=await transact(store,s=>apply(s,{channel:'etsy',id,createdAtMs:ev.createdAtMs,confirmedPaid:ev.confirmedPaid,items:ev.items,cancelled:event.event_type==='order.canceled'}));
   if(!['applied','duplicate'].includes(r.status))throw Error('etsy-order-review');
   await require('../lib/replacement-marketplaces').ingestFaire(command,env,{syncAfter:false});
   await require('../lib/replacement-marketplaces').sync(command,env);
  }
  console.info('HOH_ETSY_SHADOW '+status);
  return res.status(204).end();
 }catch{console.warn('HOH_ETSY_SHADOW intake-failed');return res.status(503).end()}
}
module.exports=handler;module.exports.config=config;
