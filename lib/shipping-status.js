'use strict';
const {createHash}=require('node:crypto');
const {known}=require('./shipping-history');
const {keyFor}=require('./shipping-workflow');
// Classification only. "Label purchased" does not mean carrier accepted.
// All legacy Stripe orders that lack evidence remain reviewable.
const CUTOVER=Date.parse('2026-12-26T14:33:00Z');
function prior(o){
 const id=o.paymentId;
 return typeof id==='string'?known[createHash('sha256').update(id).digest('hex')]:undefined;
}
function classify(o,state){
 if(prior(o)==='shipped')return {group:'completed',label:'Shipped · existing tracker',open:false};
 if(o.channel==='faire'&&o.state==='PRE_TRANSIT')return {group:'labeled',label:'Label purchased · awaiting carrier scan (Faire)',open:false};
 if(o.channel==='faire'&&['SHIPPED','IN_TRANSIT','DELIVERED','CANCELED','CANCELLED'].includes(o.state))return {group:'completed',label:o.state==='DELIVERED'?'Delivered · Faire':o.state==='CANCELED'||o.state==='CANCELLED'?'Canceled · Faire':'Shipped · Faire',open:false};
 if(state?.status==='external-shipped')return {group:'completed',label:'Shipped · confirmed by owner',open:true};
 if(state?.status==='external-label')return {group:'labeled',label:'Label purchased elsewhere',open:true};
 if(state?.status==='purchased'){
  if(state.carrierStatus==='delivered')return {group:'completed',label:'Delivered',open:true};
  if(['in_transit','out_for_delivery','available_for_pickup'].includes(state.carrierStatus))return {group:'completed',label:'Shipped · '+state.carrierStatus.replaceAll('_',' '),open:true};
  if(['return_to_sender','failure','cancelled','error'].includes(state.carrierStatus))return {group:'review',label:'Carrier exception · do not repurchase',open:true};
  return {group:'labeled',label:'Label purchased · not yet confirmed shipped',open:true};
 }
 if(state?.status==='purchase-pending'||state?.status==='quote-pending')return {group:'review',label:'Interrupted attempt · review',open:true};
 if(o.channel==='faire'){
  if(['SHIPPED','IN_TRANSIT','DELIVERED'].includes(o.state))return {group:'completed',label:o.state==='DELIVERED'?'Delivered · Faire':'Shipped · Faire',open:false};
  if(o.state==='CANCELED'||o.state==='CANCELLED')return {group:'completed',label:'Canceled · Faire',open:false};
  if(o.state!=='PROCESSING')return {group:'review',label:'Awaiting Faire acceptance / review',open:false};
  if(!Array.isArray(o.shipments)||o.shipments.length)return {group:'review',label:'Existing Faire shipment · review',open:false};
  return {group:'awaiting',label:'Awaiting shipment',open:true};
 }
 if(!o.paymentId||!Number.isFinite(o.date))return {group:'review',label:'Missing payment identity',open:false};
 if(prior(o)==='ready')return {group:'awaiting',label:'Ready · verify no existing label',open:true};
 if(state?.status==='quote-ready'||state?.status==='quote-failed')return {group:'awaiting',label:'Ready · no new label purchased',open:true};
 if(o.date<CUTOVER)return {group:'review',label:'Previous shipping history unverified',open:true};
 return {group:'awaiting',label:'Awaiting shipment · no dashboard label',open:true};
}
async function listStates(command,orders){
 const keys=orders.map(o=>{try{return keyFor(o)}catch{return null}});
 const unique=[...new Set(keys.filter(Boolean))], map=new Map();
 // Single batched lookup; no carrier/API polling on every page load.
 if(unique.length){const values=await command(['MGET',...unique]);if(!Array.isArray(values)||values.length!==unique.length)throw Error('shipping-history-unavailable');unique.forEach((k,i)=>map.set(k,JSON.parse(values[i]||'null')));}
 return keys.map(k=>map.get(k)||null);
}
module.exports={classify,prior,listStates};
