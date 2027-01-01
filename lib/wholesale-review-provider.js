'use strict';
const W=require('./wholesale-checkout-plan');
const {change}=require('./wholesale-review-store');
const crypto=require('node:crypto');
const id=(prefix,key)=>prefix+crypto.createHash('sha256').update(key).digest('hex').slice(0,30);
const clone=x=>JSON.parse(JSON.stringify(x));
const makeError=c=>Object.assign(Error(c),{code:c});
// A realistic process boundary, with test parcels and fake USPS rate responses.
// Persists only inside review store and cannot call Stripe, EasyPost or mail.
function provider(store,{clock=Date.now}={}){
 if(store.kind!=='review')throw makeError('REVIEW_ONLY');
 return {
  kind:'review',
  async shippingQuote({lines,dest}){
   const pieces=lines.reduce((n,x)=>n+x.quantity,0);
   // Fictional measured 18-piece and 36-piece packing profiles; NOT live rates.
   if(pieces>36)throw makeError('PACKING_PROFILE_REQUIRED');
   const parcel=pieces<=18?{length:10,width:8,height:4,weight:32}:{length:12,width:10,height:6,weight:64};
   const amountCents=pieces<=18?(dest.state==='PA'?895:1295):(dest.state==='PA'?1295:1895);
   return {kind:'review',id:id('shp_test_',JSON.stringify({lines,dest,parcel})),amountCents,parcel,service:'USPS Ground Advantage — TEST'};
  },
  async createCheckout(order){
   const p=order.plan,sessionId=id('cs_test_',p.holdId),paymentId=id('pi_test_',p.holdId);
   return change(store,s=>{
    s.provider||={};if(s.provider[sessionId])return clone(s.provider[sessionId].session);
    const tax=p.taxTreatment==='exempt'?0:Math.round((p.merchandiseCents+p.shippingCents)*.08); // fictional QA, not a jurisdiction decision
    const params=W.checkoutParams(p,{successUrl:'https://example.com/confirmed',cancelUrl:'https://example.com/canceled',mode:'test'});
    const session={id:sessionId,livemode:false,customer:p.customerId,payment_intent:paymentId,status:'open',payment_status:'unpaid',currency:'usd',
      created:Math.floor(clock()/1000)+1,metadata:params.metadata,collected_information:{shipping_details:{name:'Test buyer',address:order.shipTo}},
      automatic_tax:{enabled:true,status:'complete'},amount_subtotal:p.merchandiseCents,amount_total:p.merchandiseCents+p.shippingCents+tax,total_details:{amount_shipping:p.shippingCents,amount_tax:tax,amount_discount:0}};
    s.provider[sessionId]={session,lines:p.lines.map(x=>({description:x.name,quantity:x.quantity,amount_subtotal:x.unitCents*x.quantity})),intent:{id:paymentId,livemode:false,status:'requires_payment_method',amount:session.amount_total,amount_capturable:0,currency:'usd'}};
    return clone(session);
   });
  },
  async readCheckout(sessionId){const s=JSON.parse(await store.read());const rec=s.provider?.[sessionId];if(!rec)throw makeError('PAYMENT_SESSION_NOT_FOUND');return clone(rec);},
  async simulateCard(sessionId,result,overrideAddress){
   return change(store,s=>{const p=s.provider?.[sessionId];if(!p)throw makeError('PAYMENT_SESSION_NOT_FOUND');
    if(p.session.status==='expired'||p.intent.status==='succeeded')throw makeError('SESSION_CLOSED');
    if(result==='declined'){p.intent.status='requires_payment_method';return {status:'declined'};}
    if(result==='expired'){p.session.status='expired';p.intent.status='canceled';return {status:'expired'};}
    if(result!=='authorized')throw makeError('INVALID_TEST_PAYMENT');
    p.session.status='complete';p.intent.status='requires_capture';p.intent.amount_capturable=p.session.amount_total;
    if(overrideAddress)p.session.collected_information.shipping_details.address=overrideAddress;
    return {status:'authorized'};
   });
  },
  async capture(sessionId,expectedAmount){
   return change(store,s=>{const p=s.provider?.[sessionId];if(!p||p.intent.amount!==expectedAmount)throw makeError('CAPTURE_MISMATCH');
    if(p.intent.status==='succeeded')return {status:'already-captured'};
    if(p.intent.status!=='requires_capture'||p.intent.amount_capturable!==expectedAmount)throw makeError('CAPTURE_NOT_AUTHORIZED');
    p.intent.status='succeeded';p.intent.amount_capturable=0;p.session.payment_status='paid';return {status:'captured'};
   });
  },
  async cancelAuthorization(sessionId){
   return change(store,s=>{const p=s.provider?.[sessionId];if(p?.intent.status!=='requires_capture')throw makeError('CANCEL_NOT_AUTHORIZED');
    p.intent.status='canceled';p.intent.amount_capturable=0;p.session.status='expired';p.session.payment_status='unpaid';return {status:'canceled'};
   });
  }
 };
}
module.exports={provider};
