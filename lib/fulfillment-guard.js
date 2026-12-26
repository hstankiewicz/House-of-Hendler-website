'use strict';
// Read-only shipping readiness + rate selection. No label purchase API.
// A future purchase endpoint must acquire an atomic durable lock, persist
// the shipment ID, and verify provider status before releasing the lock.
const CHANNELS=new Set(['stripe-checkout','stripe-invoice','etsy','faire']);
function identity(order){
  if(!CHANNELS.has(order.channel)||typeof order.orderId!=='string'||!order.orderId.trim()) throw new Error('Invalid order identity');
  return order.channel+':'+order.orderId;
}
function readiness(order,evidence){
  const key=identity(order);
  if(order.channel==='etsy') return {key,status:'native-etsy'};
  if(order.cancelled||order.refunded||order.paymentOrAcceptanceConfirmed!==true) return {key,status:'hold-order'};
  if(!evidence||evidence.historyChecked!==true||evidence.mappingConfirmed!==true) return {key,status:'hold-unverified-history'};
  if(!Array.isArray(evidence.shipments)) throw new Error('Missing shipment history');
  // Even an unscanned or void-requested label is not a green light.
  // A confirmed void is insufficient if the package may have entered transit.
  if(evidence.shipments.some(s=>s.orderKey===key&&!(s.voidConfirmed===true&&s.notHandedToCarrierConfirmed===true))) return {key,status:'hold-existing-shipment'};
  if(evidence.purchaseAttemptUnresolved===true) return {key,status:'hold-unresolved-attempt'};
  return {key,status:'quote-only'};
}
function cents(value){
  if(typeof value!=='string'||!/^\d+(\.\d{1,2})?$/.test(value)) return null;
  const [whole,decimal='']=value.split('.');
  const n=Number(whole)*100+Number(decimal.padEnd(2,'0'));
  return Number.isSafeInteger(n)&&n>0?n:null;
}
function selectUspsRate(shipment,{mode='production'}={}){
  if(!shipment||shipment.mode!==mode||!Array.isArray(shipment.rates)||shipment.postage_label||shipment.tracking_code) throw new Error('Invalid unpurchased shipment quote');
  const eligible=shipment.rates.filter(r=>r.mode===mode&&r.carrier==='USPS'&&r.currency==='USD'&&typeof r.id==='string'&&r.id.startsWith('rate_')&&cents(r.rate)!==null);
  const normalized=s=>String(s).toLowerCase().replace(/[^a-z]/g,'');
  const ground=eligible.filter(r=>normalized(r.service).includes('groundadvantage'));
  const options=ground.length?ground:eligible;
  if(!options.length) throw new Error('No eligible USPS rate');
  const rate=[...options].sort((a,b)=>cents(a.rate)-cents(b.rate))[0];
  return {shipmentId:shipment.id,rateId:rate.id,carrier:rate.carrier,service:rate.service,amountCents:cents(rate.rate),currency:'USD',mode};
}
module.exports={readiness,selectUspsRate};
