'use strict';
const {createHmac,timingSafeEqual,createHash}=require('node:crypto');
const {normalizeReceipt}=require('./etsy-inventory-map');
const {get}=require('./etsy-readonly');
const events=new Set(['order.paid','order.canceled']);
function verified(raw,headers,secret,now=Math.floor(Date.now()/1000)){
 const id=headers['webhook-id'],t=headers['webhook-timestamp'],sig=headers['webhook-signature'];
 if(!Buffer.isBuffer(raw)||raw.length>65536||typeof id!=='string'||! /^[A-Za-z0-9_-]{1,160}$/.test(id)||typeof t!=='string'||! /^\d{1,12}$/.test(t)||Math.abs(Number(t)-now)>300||typeof sig!=='string'||sig.length>4096||typeof secret!=='string'||! /^whsec_[A-Za-z0-9+/=]+$/.test(secret))return false;
 const key=Buffer.from(secret.slice(6),'base64');if(key.length<16)return false;
 const calculated=createHmac('sha256',key).update(id+'.'+t+'.').update(raw).digest();
 return sig.split(/\s+/).some(entry=>{
  const m=entry.match(/^v1,([A-Za-z0-9+/=]+)$/);if(!m)return false;
  const b=Buffer.from(m[1],'base64');return b.length===calculated.length&&timingSafeEqual(b,calculated);
 });
}
function resource(event,shopId){
 if(!events.has(event?.event_type)||String(event.shop_id)!==String(shopId)||! /^[1-9][0-9]{0,19}$/.test(String(shopId)))throw Error('invalid-event');
 const prefix='https://api.etsy.com/v3/application/shops/'+shopId+'/receipts/';
 if(typeof event.resource_url!=='string'||!event.resource_url.startsWith(prefix))throw Error('invalid-resource');
 const id=event.resource_url.slice(prefix.length);if(! /^[1-9][0-9]{0,19}$/.test(id))throw Error('invalid-resource');
 return id;
}
function normalized(receipt,kind,id){
 if(String(receipt?.receipt_id)!==id)throw Error('receipt-mismatch');
 const hash=createHash('sha256').update(id).digest('hex');
 if(kind==='order.canceled')return {order:hash,kind,review:true,reason:'cancellation-review'};
 const order=normalizeReceipt(receipt);
 if(order.status!=='requires-baseline-and-payment-time'||!Number.isSafeInteger(receipt.create_timestamp)||receipt.create_timestamp<=0)return {order:hash,kind,review:true,reason:order.reason||'unverified-creation'};
 return {order:hash,kind,review:false,createdAtMs:receipt.create_timestamp*1000,confirmedPaid:true,items:order.items};
}
// Record immutable evidence (not a stock write). Receipt + event kind is the
// durable idempotency key. A payload change gets a separate conflict marker.
async function record(command,evidence){
 const key='hoh:inventory:etsy-shadow:v1:'+evidence.order+':'+evidence.kind;
 const data=JSON.stringify(evidence);
 const result=await command(['EVAL',"local p=redis.call('GET',KEYS[1]);if not p then redis.call('SET',KEYS[1],ARGV[1]);return 1 end;if p==ARGV[1] then return 0 end;redis.call('SET',KEYS[2],'1');return -1",2,key,key+':conflict',data]);
 if(result===1)return 'recorded';if(result===0)return 'duplicate';if(result===-1)return 'review';throw Error('shadow-storage-failed');
}
async function ingest({event,credentials,command,fetchReceipt=get}){
 const id=resource(event,credentials.tokens.shopId);
 const receipt=await fetchReceipt('shops/'+credentials.tokens.shopId+'/receipts/'+id,{credentials});
 return record(command,normalized(receipt,event.event_type,id));
}
module.exports={verified,resource,normalized,record,ingest};
