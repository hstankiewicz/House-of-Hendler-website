'use strict';
// Converts authoritative Stripe and Faire orders to EasyPost quote requests.
// Never purchases labels, accepts Faire orders, or touches native Etsy shipping.
const {readiness,selectUspsRate}=require('./fulfillment-guard');
function address(name,a){
 if(!name||!a?.line1||!a.city||!a.state||!a.postal_code||a.country!=='US')throw Error('shipping-address-review');
 return {name,street1:a.line1,street2:a.line2||undefined,city:a.city,state:a.state,zip:a.postal_code,country:'US'};
}
function stripeOrder(s,{mode='production'}={}){
 const isTest=mode==='test';
 if(s?.livemode!==!isTest||!s.id?.startsWith(isTest?'cs_test_':'cs_live_')||s.status!=='complete'||s.payment_status!=='paid'||s.currency!=='usd')throw Error('not-eligible');
 if(isTest&&s.metadata?.hoh_test_record!=='inventory-replacement')throw Error('not-test-order');
 const a=s.collected_information?.shipping_details||s.shipping_details;
 const postage=s.total_details?.amount_shipping;
 if(!Number.isSafeInteger(postage)||postage<=0)throw Error('shipping-charge-review');
 if(!/^pi_[A-Za-z0-9_]+$/.test(s.payment_intent||''))throw Error('payment-identity-review');
 return {channel:'stripe-checkout',paymentId:s.payment_intent,orderId:s.id,reference:s.metadata?.order_reference,address:address(a?.name,a?.address),chargedPostageCents:postage,paid:true,paymentOrAcceptanceConfirmed:true,mode};
}
function packageDetails(p){
 if(!p||['length','width','height','weight'].some(k=>typeof p[k]!=='number'||!Number.isFinite(p[k])||p[k]<=0))throw Error('package-measurement-required');
 if(p.weight>1120||p.length>108||p.width>108||p.height>108)throw Error('package-measurement-review');
 return {length:p.length,width:p.width,height:p.height,weight:p.weight};
}
async function quote({order,evidence,parcel,from,apiKey,fetchImpl=fetch}){
 const gate=readiness(order,evidence);
 if(gate.status!=='quote-only')return {status:gate.status};
 if(!apiKey||!from?.street1||!from?.city||!from?.state||!from?.zip||from.country!=='US')throw Error('sender-address-review');
 const body={shipment:{from_address:from,to_address:order.address,parcel:packageDetails(parcel),reference:gate.key}};
 const r=await fetchImpl('https://api.easypost.com/v2/shipments',{method:'POST',headers:{Authorization:'Basic '+Buffer.from(apiKey+':').toString('base64'),'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error('quote-provider-error');
 const shipment=await r.json();
 const selected=selectUspsRate(shipment,{mode:order.mode});
 return {status:'quote-ready',...selected,chargedPostageCents:order.chargedPostageCents,postageDifferenceCents:order.chargedPostageCents==null?null:selected.amountCents-order.chargedPostageCents,requiresLabelApproval:true};
}
function faireOrder(o){
 if(!/^bo_[A-Za-z0-9_-]+$/.test(o?.id||'')||o.state!=='PROCESSING'||!Array.isArray(o.shipments)||o.shipments.length||!o.address)throw Error('faire-order-not-ready-or-existing-shipment');
 const a=o.address;
 if(!['US','USA'].includes(a.country_code))throw Error('shipping-address-review');
 return {channel:'faire',orderId:o.id,reference:o.display_id,address:address(a.name||a.company_name,{line1:a.address1,line2:a.address2,city:a.city,state:a.state_code||a.state,postal_code:a.postal_code,country:'US'}),chargedPostageCents:null,paymentOrAcceptanceConfirmed:true,mode:'production'};
}
module.exports={stripeOrder,faireOrder,packageDetails,quote};
