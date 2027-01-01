'use strict';
// Replacement inventory transaction model. Does not contact any marketplace.
// The live writer is deliberately absent until a verified baseline and cutover.
const {expand,validateStock,quantities}=require('./inventory-sync-plan');
const {rows:etsy}=require('./etsy-inventory-map');
const {map:faire}=require('./faire-inventory-map');
const CHANNELS=new Set(['etsy','faire','stripe-checkout','stripe-invoice']);
const TYPED=/^[A-Za-z0-9_-]{1,160}$/;
const safeInt=n=>Number.isSafeInteger(n)&&n>=0;
const lineMap=items=>Object.fromEntries(Object.entries(expand(items)).sort(([a],[b])=>a.localeCompare(b)));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const key=(channel,id)=>{if(!CHANNELS.has(channel)||typeof id!=='string'||!TYPED.test(id))throw Error('invalid-order');return channel+':'+id};
function initial(stock,cutoffMs,baselineOrders=[]){
 if(!safeInt(cutoffMs)||cutoffMs===0)throw Error('invalid-cutoff');
 const state={version:2,revision:0,cutoffMs,stock:validateStock(stock),holds:{},orders:{},paymentAliases:{},reviews:{}};
 for(const order of baselineOrders){
  const k=key(order.channel,order.id),lines=lineMap(order.items);
  if(state.orders[k]||order.accounted!==true)throw Error('unverified-baseline-order');
  state.orders[k]={lines,baseline:true};
  if(order.paymentId){if(!TYPED.test(order.paymentId)||state.paymentAliases[order.paymentId])throw Error('conflicting-baseline-payment');state.paymentAliases[order.paymentId]=k;}
 }
 return state;
}
function available(s){
 const result=validateStock(s.stock);
 for(const h of Object.values(s.holds))for(const [id,n] of Object.entries(h.lines))result[id]-=n;
 if(Object.values(result).some(n=>!safeInt(n)))throw Error('oversubscribed');
 return result;
}
function update(s,patch,status){return {state:{...s,...patch,revision:s.revision+1},status};}
function unchanged(s,status){return {state:s,status};}
function review(s,k,reason){return s.reviews[k]===reason?unchanged(s,'review'):update(s,{reviews:{...s.reviews,[k]:reason}},'review')}
function remove(o,k){let n={...o};delete n[k];return n;}
function reserve(s,id,items,caps={}){
 if(typeof id!=='string'||!TYPED.test(id))throw Error('invalid-hold');
 const lines=lineMap(items),current=s.holds[id];
 if(current)return same(current.lines,lines)?unchanged(s,'duplicate-hold'):review(s,'hold:'+id,'conflicting-hold');
 // Website cap applies to projected physical availability, with all outstanding holds subtracted.
 const a=available(s);
 for(const [p,n] of Object.entries(lines)){
  const cap=Object.hasOwn(caps,p)?caps[p]:Number.MAX_SAFE_INTEGER;
  if(!Object.hasOwn(a,p)||!safeInt(cap)||Math.min(a[p],Math.max(0,cap-(s.stock[p]-a[p])))<n)return unchanged(s,'out-of-stock');
 }
 return update(s,{holds:{...s.holds,[id]:{lines,session:null}}},'reserved');
}
function attach(s,id,session){
 if(!/^cs_(?:live|test)_[A-Za-z0-9_]+$/.test(session)||!s.holds[id])throw Error('invalid-session');
 if(Object.entries(s.holds).some(([other,h])=>other!==id&&h.session===session))return review(s,'hold:'+id,'session-already-attached');
 const h=s.holds[id];if(h.session)return h.session===session?unchanged(s,'already-attached'):review(s,'hold:'+id,'session-mismatch');
 return update(s,{holds:{...s.holds,[id]:{...h,session}}},'attached');
}
function release(s,id,{session,verifiedStatus}={}){
 const h=s.holds[id];if(!h)return unchanged(s,'already-released');
 // Only a definitive provider rejection before session creation, or a verified expired session / canceled uncaptured authorization.
 if(!((verifiedStatus==='definitive-rejection'&&!h.session&&!session)||(['expired','canceled-authorization'].includes(verifiedStatus)&&h.session&&h.session===session)))return review(s,'hold:'+id,'uncertain-release');
 return update(s,{holds:remove(s.holds,id),reviews:remove(s.reviews,'hold:'+id)},'released');
}
function apply(s,event){
 const k=key(event.channel,event.id);
 if(event.cancelled===true||event.refunded===true)return review(s,k,'return-or-cancellation-review');
 if(s.reviews[k]==='return-or-cancellation-review')return unchanged(s,'review');
 let lines;try{lines=lineMap(event.items)}catch{return review(s,k,'unmapped-lines')}
 const prev=s.orders[k];
 if(prev)return same(prev.lines,lines)?unchanged(s,'duplicate'):review(s,k,'conflicting-duplicate');
 if(event.paymentId!=null){
  if(typeof event.paymentId!=='string'||!TYPED.test(event.paymentId))return review(s,k,'invalid-payment-identity');
  const owner=s.paymentAliases[event.paymentId];
  if(owner&&owner!==k)return review(s,k,'shared-payment-identity-confirm-required');
 }
 if(!safeInt(event.createdAtMs)||event.createdAtMs<=s.cutoffMs)return review(s,k,'unknown-prebaseline-order');
 // New order created after cutoff and source-confirmed paid/committed status.
 // A receipt creation date alone never proves payment; adapter must check status.
 if(event.channel==='faire'?event.confirmedCommitment!==true:event.confirmedPaid!==true)return unchanged(s,'not-confirmed');
 if(event.channel==='stripe-invoice'&&event.newUnreserved!==true)return review(s,k,'invoice-reservation-review');
 if((event.channel==='stripe-checkout'||event.channel==='stripe-invoice')&&!event.paymentId)return review(s,k,'missing-stripe-payment-identity');
 let holds=s.holds;
 if(event.channel==='stripe-checkout'){
  const h=s.holds[event.holdId];
  if(!h||h.session!==event.id||!same(h.lines,lines))return review(s,k,'missing-or-mismatched-website-hold');
  holds=remove(holds,event.holdId);
 }
 const remaining=available({...s,holds});
 for(const [p,n] of Object.entries(lines))if(!Object.hasOwn(remaining,p)||remaining[p]<n)return review(s,k,'insufficient-shared-stock');
 const stock={...s.stock};for(const [p,n] of Object.entries(lines))stock[p]-=n;
 const paymentAliases=event.paymentId?{...s.paymentAliases,[event.paymentId]:k}:s.paymentAliases;
 return update(s,{stock,holds,paymentAliases,orders:{...s.orders,[k]:{lines,baseline:false}},reviews:remove(s.reviews,k)},'applied');
}
function projection(s,caps={}){
 const a=available(s),website={};
 for(const [p,n] of Object.entries(a)){const cap=caps[p]??Number.MAX_SAFE_INTEGER;if(!safeInt(cap))throw Error('invalid-cap');website[p]=Math.max(0,Math.min(s.stock[p],cap)-(s.stock[p]-n))}
 website.trio=Math.min(website.green,website.blue,website.pink);
 return {revision:s.revision,website,etsy:etsy.filter(r=>Object.hasOwn(a,r.productId)).map(r=>({listing:r.listing,product:r.product,sku:r.sku,quantity:a[r.productId]})),faire:Object.entries(faire).filter(([,v])=>Object.hasOwn(a,v[1])).map(([variant,[sku,p]])=>({variant,sku,quantity:a[p]}))};
}
// Policy gate: no writes unless every required item is verified, not simply configured.
const required=['baselineIdentities','durableLedger','realOrderShadow','tokenRefresh','checkoutIntegration','etsyWriteReadback','faireWriteReadback','shippingGuard','drainOldHolds','orderDeskWritersDisabled','rollbackVerified'];
function cutover(gates){const missing=required.filter(k=>gates?.[k]!==true);return {ready:missing.length===0,missing};}
// CAS guarantees order IDs and stock changes commit together. No independent
// payment / inventory writes. Real test uses isolated expiring namespace only.
async function transact(store,fn,max=12){
 for(let i=0;i<max;i++){
  const old=await store.read();if(typeof old!=='string')throw Error('ledger-unavailable');
  const s=JSON.parse(old),r=fn(s);if(r.state===s)return r;
  if(await store.cas(old,JSON.stringify(r.state)))return r;
 }
 throw Error('ledger-contention');
}
module.exports={initial,available,reserve,attach,release,apply,projection,cutover,transact,required};

