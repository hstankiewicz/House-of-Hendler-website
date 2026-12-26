'use strict';
const {createHash,randomBytes}=require('node:crypto');
const {quote}=require('./shipping-order');
const keyFor=o=>{
 const id=o.channel==='stripe-checkout'||o.channel==='stripe-invoice'?o.paymentId:o.channel==='faire'?o.orderId:null;
 if(!id||! /^(pi|bo)_[A-Za-z0-9_-]+$/.test(id))throw Error('unsupported-order');
 return 'hoh:shipping:v1:'+createHash('sha256').update(id).digest('hex');
};
const orderHash=o=>createHash('sha256').update(JSON.stringify([o.channel,o.orderId,o.address,o.chargedPostageCents])).digest('hex');
function workflow({command,apiKey,fetchImpl=fetch,now=Date.now}){
 const get=async k=>JSON.parse(await command(['GET',k])||'null');
 const cas=async(k,old,next)=>(await command(['EVAL',"local v=redis.call('GET',KEYS[1]);if (not v and ARGV[1]~='') or (v and v~=ARGV[1]) then return 0 end;redis.call('SET',KEYS[1],ARGV[2]);return 1",1,k,old?JSON.stringify(old):'',JSON.stringify(next)]))===1;
 async function provider(path,body){
  if(!apiKey||!/^shp_[A-Za-z0-9]+(?:\/buy)?$/.test(path))throw Error('invalid-shipment');
  const r=await fetchImpl('https://api.easypost.com/v2/shipments/'+path,{method:body?'POST':'GET',headers:{Authorization:'Basic '+Buffer.from(apiKey+':').toString('base64'),'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw Error('easypost-provider-error');return r.json();
 }
 function paid(s,q){
  const url=s?.postage_label?.label_url;
  if(s?.id!==q.shipmentId||s.mode!=='production'||s.selected_rate?.id!==q.rateId||Math.round(Number(s.selected_rate.rate)*100)!==q.amountCents||!s.tracking_code||typeof url!=='string'||!url.startsWith('https://'))throw Error('purchase-status-uncertain');
  return {...q,status:'purchased',labelUrl:url,tracking:s.tracking_code,purchasedAt:now()};
 }
 return {
  get:async o=>get(keyFor(o)),
  async prepare(order,evidence,parcel,from){
   if(order.mode!=='production'||evidence?.historyChecked!==true||evidence?.mappingConfirmed!==true)throw Error('history-check-required');
   const k=keyFor(order),old=await get(k);
   if(old&&old.orderHash!==orderHash(order))throw Error('order-identity-conflict');
   if(old&&['purchased','purchase-pending','quote-pending','external-label','external-shipped'].includes(old.status))return old;
   const pending={status:'quote-pending',nonce:randomBytes(16).toString('hex'),orderHash:orderHash(order)};
   if(!await cas(k,old,pending))throw Error('order-busy');
   let result;
   try{result=await quote({order,evidence,parcel,from,apiKey,fetchImpl});if(result.status!=='quote-ready')throw Error(result.status);}
   catch(e){await cas(k,pending,{...pending,status:'quote-failed'});throw e;}
   const ready={...pending,...result,quoteAt:now()};
   if(!await cas(k,pending,ready))throw Error('quote-storage-conflict');
   return ready;
  },
  async buy(order,nonce,amountCents){
   const k=keyFor(order),q=await get(k);
   if(!q||q.orderHash!==orderHash(order))throw Error('order-identity-conflict');
   if(q.status==='purchased'||q.status==='purchase-pending')return q;
   if(q.status!=='quote-ready'||q.nonce!==nonce||q.amountCents!==amountCents||now()-q.quoteAt>20*60*1000)throw Error('quote-expired-or-approval-mismatch');
   const s=await provider(q.shipmentId);
   if(s.postage_label||s.tracking_code){const done=paid(s,q);if(!await cas(k,q,done))throw Error('order-busy');return done;}
   const r=s.rates?.find(r=>r.id===q.rateId);
   if(s.id!==q.shipmentId||s.mode!=='production'||r?.mode!=='production'||r.currency!=='USD'||r.carrier!==q.carrier||r.service!==q.service||Math.round(Number(r.rate)*100)!==amountCents)throw Error('rate-changed');
   const pending={...q,status:'purchase-pending',attemptedAt:now()};
   if(!await cas(k,q,pending))throw Error('order-busy');
   // Only one permitted buy call, after exact owner approval and durable lock.
   // An ambiguous response leaves the lock forever; never automatically retry.
   const purchased=paid(await provider(q.shipmentId+'/buy',{rate:{id:q.rateId}}),q);
   if(!await cas(k,pending,purchased))throw Error('purchase-storage-review');return purchased;
  },
  async refreshTracking(order){
   const k=keyFor(order),q=await get(k);
   if(q?.status!=='purchased'||q.orderHash!==orderHash(order))return q;
   const s=await provider(q.shipmentId);
   if(s.id!==q.shipmentId||s.mode!=='production'||s.tracking_code!==q.tracking)throw Error('tracking-identity-review');
   const status=s.tracker?.status||s.status;
   if(!['unknown','pre_transit','in_transit','out_for_delivery','delivered','available_for_pickup','return_to_sender','failure','cancelled','error'].includes(status))return q;
   const next={...q,carrierStatus:status,trackingCheckedAt:now()};
   if(!await cas(k,q,next))throw Error('tracking-storage-conflict');return next;
  },
  async recordExisting(order,tracking,shipped){
   if(typeof tracking!=='string'||! /^[A-Za-z0-9-]{8,80}$/.test(tracking))throw Error('tracking-number-required');
   const k=keyFor(order),old=await get(k);
   if(old&&old.orderHash!==orderHash(order))throw Error('order-identity-conflict');
   if(old&&['purchased','purchase-pending','quote-pending','external-shipped'].includes(old.status))throw Error('existing-shipment-review');
   if(old?.status==='external-label'&&old.tracking!==tracking)throw Error('existing-tracking-conflict');
   const next={status:shipped?'external-shipped':'external-label',tracking,orderHash:orderHash(order),recordedAt:now()};
   if(!await cas(k,old,next))throw Error('order-busy');return next;
  },
  async recover(order){
   const k=keyFor(order),q=await get(k);
   if(!q||q.orderHash!==orderHash(order))throw Error('order-identity-conflict');
   if(q.status!=='purchase-pending')return q;
   const s=await provider(q.shipmentId);
   if(!s.postage_label||!s.tracking_code)return q;
   const done=paid(s,q);if(!await cas(k,q,done))throw Error('order-busy');return done;
  }
 };
}
module.exports={workflow,keyFor};
