'use strict';
const W=require('./wholesale-checkout-plan'),{packageDetails}=require('./shipping-order');
const crypto=require('node:crypto');
const digest=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const fail=c=>{throw Error(c)};
function measurement({items,parcel,measuredBy,measuredAt,source},clock=Date.now){
 const lines=W.normalizeCart(items),p=packageDetails(parcel);
 if(!['owner-packed','verified-shipment'].includes(source)||typeof measuredBy!=='string'||!measuredBy||!Number.isSafeInteger(measuredAt)||measuredAt<=0||measuredAt>clock())fail('MEASURED_PARCEL_REQUIRED');
 // Exact SKU composition rather than a count-only guess. Packing materials and
 // total packed weight must have been included in the actual measurement.
 const data={verified:true,cartKey:W.cartKey(lines),parcel:p,source,measuredBy,measuredAt};
 return {...data,id:digest(data)};
}
function select(items,records,{clock=Date.now,maxAgeMs=90*86400000}={}){
 const cartKey=W.cartKey(W.normalizeCart(items));
 const matches=(Array.isArray(records)?records:[]).filter(r=>r?.verified===true&&r.cartKey===cartKey&&['owner-packed','verified-shipment'].includes(r.source)&&Number.isSafeInteger(r.measuredAt)&&r.measuredAt>0&&r.measuredAt<=clock()&&clock()-r.measuredAt<maxAgeMs);
 const matched=matches.sort((a,b)=>b.measuredAt-a.measuredAt)[0];
 if(!matched)fail('PACKING_MEASUREMENT_REQUIRED');
 const {id,...data}=matched;if(id!==digest(data))fail('PACKING_MEASUREMENT_REVIEW');
 return {measurementId:id,parcel:packageDetails(matched.parcel)};
}
module.exports={measurement,select};
