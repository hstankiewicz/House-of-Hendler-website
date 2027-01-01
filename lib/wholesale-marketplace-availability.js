'use strict';
// Review-only planner for migrating the existing marketplace writer to hold-aware
// availability. It cannot mutate a marketplace, the live ledger, or a write-book.
const E=require('./replacement-stock-engine');
const safe=n=>Number.isSafeInteger(n)&&n>=0;
const stop=code=>{throw Error(code)};
function targets(s,ignoreHolds=false){
 const p=E.projection(ignoreHolds?{...s,holds:{}}:s),etsy={},faire={};
 for(const r of p.etsy){
  if(r.sku.startsWith('HOH-CW-'))continue;
  (etsy[r.listing]??={})[r.sku]=r.quantity;
 }
 for(const r of p.faire)faire[r.sku]=r.sku==='HH-TO-BT'&&r.quantity===1?0:r.quantity;
 return {etsy,faire};
}
const flatten=p=>Object.fromEntries([
 ...Object.entries(p.etsy).flatMap(([listing,rows])=>Object.entries(rows).map(([sku,n])=>['etsy:'+listing+':'+sku,n])),
 ...Object.entries(p.faire).map(([sku,n])=>['faire:'+sku,n])
]);
const sameKeys=(a,b)=>JSON.stringify(Object.keys(a).sort())===JSON.stringify(Object.keys(b).sort());
function snapshot(s){
 const available=flatten(targets(s)),physical=flatten(targets(s,true));
 for(const [key,n] of Object.entries(available))if(!safe(n)||!safe(physical[key])||n>physical[key])stop('UNSAFE_PROJECTION');
 return {revision:s.revision,available,physical};
}
// Prior must be a verified read-back snapshot, never a client supplied claim.
// A book containing physical-only projections is *not* a suitable baseline.
function plan({prior,state,observed}){
 const next=snapshot(state);
 if(!prior||!safe(prior.revision)||next.revision<prior.revision||!prior.available||!prior.physical)stop('BASELINE_REQUIRED');
 if(!observed||!sameKeys(prior.available,next.available)||!sameKeys(prior.physical,next.physical)||!sameKeys(observed,next.available))stop('SKU_MAPPING_REVIEW');
 const changes=[];
 for(const [key,target] of Object.entries(next.available)){
  const expected=prior.available[key],oldPhysical=prior.physical[key],physical=next.physical[key],current=observed[key];
  if(![expected,oldPhysical,physical,current,target].every(safe)||expected>oldPhysical||target>physical)stop('INVALID_QUANTITY');
  // Never overwrite a provider count that changed independently, even if a
  // previous reconciliation knew it. Reconcile provider orders first.
  if(current!==expected)stop('PROVIDER_DRIFT_RECONCILE');
  if(physical>oldPhysical)stop('PHYSICAL_RESTOCK_REVIEW');
  if(target>expected){
   // Increases are legitimate only for prior outstanding availability holds
   // that were released against the same physical stock, not for restocks.
   const beforeHold=oldPhysical-expected,afterHold=physical-target;
   if(next.revision===prior.revision||beforeHold<=afterHold||target-expected>beforeHold-afterHold)stop('UNVERIFIED_HOLD_RELEASE');
  }
  if(target!==expected)changes.push({key,expected,target,direction:target>expected?'release-hold':'reduce-availability'});
 }
 if(changes.length&&next.revision===prior.revision)stop('REVISION_MISMATCH');
 return {revision:next.revision,changes,next};
}
// Only when every channel was re-read and matches the planned projection
// is the next book eligible to be stored. Nothing here performs a write.
function confirm(p,observed,currentRevision){
 if(!p?.next||currentRevision!==p.revision||!observed||!sameKeys(observed,p.next.available))stop('READBACK_REQUIRED');
 for(const [key,n] of Object.entries(p.next.available))if(observed[key]!==n)stop('READBACK_REQUIRED');
 return p.next;
}
module.exports={targets,snapshot,plan,confirm};
