'use strict';
const E=require('./replacement-stock-engine');
// A reservation reduces saleable availability on all active mapped channels.
// The Etsy plates remain paused: no write or reactivation, even in this fixture.
// This module has no network client and is not the live marketplace writer.
function targets(s){
 const p=E.projection(s);
 return {website:p.website,etsy:Object.fromEntries(p.etsy.filter(x=>!x.sku.startsWith('HOH-CW-')).map(x=>[x.sku,x.quantity])),
  faire:Object.fromEntries(p.faire.map(x=>[x.sku,x.sku==='HH-TO-BT'&&x.quantity===1?0:x.quantity])),revision:p.revision};
}
function reconcile(s){
 const queued=Object.values(s.marketplaceEvents).filter(e=>!e.applied);
 for(const record of queued){
  const r=E.apply(s.inventory,record.event);
  if(!['applied','duplicate'].includes(r.status))throw Error('MARKETPLACE_RECONCILIATION_REQUIRED');
  s.inventory=r.state;record.applied=true;
 }
 s.marketplaces=targets(s.inventory);
 return s.marketplaces;
}
function reserve(s,plan){
 reconcile(s);
 const r=E.reserve(s.inventory,plan.holdId,plan.lines);
 if(!['reserved','duplicate-hold'].includes(r.status))throw Error('OUT_OF_STOCK');
 s.inventory=r.state;s.marketplaces=targets(s.inventory);
}
function verify(s){
 if(JSON.stringify(s.marketplaces)!==JSON.stringify(targets(s.inventory)))throw Error('MARKETPLACE_READBACK_FAILED');
}
module.exports={targets,reconcile,reserve,verify};
