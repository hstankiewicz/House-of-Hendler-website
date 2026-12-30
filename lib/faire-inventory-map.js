'use strict';
const {createHash}=require('node:crypto');
// Verified against live Faire product response, Order Desk SKU, and tracker,
// 2026-12-25. Hash retains stable variant identity without publishing raw IDs.
// Bamboo Chair has no current Faire variant; don't invent one.
const map=Object.freeze({
 '7986a77e1d5ea9ca':['HOH-CW-GRN','collected-wall-green-cabbage'],
 '657871a80b1113ee':['HOH-CW-PNK','collected-wall-pink-cabbage'],
 'b3e950e15e707677':['HOH-CW-ROSE','collected-wall-rose-medallion'],
 'aa73465a3e7425a5':['HOH-CW-BOK','collected-wall-bok-choy'],
 'cd8efcb9b77da4e6':['HOH-CW-OYSTER','collected-wall-oyster-plate'],
 '4e6c608c98acb77b':['HOH-CW-TOBACCO','collected-wall-tobacco-leaf'],

 '7b30714f9b56b682':['HOH-BUN-GRN-01','green'],
 '98a422599b04bd93':['HOH-BUN-PNK','pink'],
 'e7558cf858b72f81':['HOH-BUN-BLU','blue'],
 'c1ebcf2095b8284a':['HOH-PAG-BLU','parlor-pagoda-frame-navy'],
 'e5873bc7024e8467':['HOH-PAG-GRN','parlor-pagoda-frame-green'],
 '65fdd5ab39b75e12':['HOH-PAG-PNK','parlor-pagoda-frame-pink'],
 '6e9764eb6b7d7f27':['HOH-EXIT-ZERO','exit-zero'],
 'd960c40069b55586':['HOH-LAMP','parlor-accent-lamp'],
 'a2b65ed4b519a36c':['HOH-LAN-BLU','parlor-lantern-navy'],
 '0169d449a23ae92c':['HOH-LAN-GRN','parlor-lantern-green'],
 '577bd6653848659f':['HOH-LAN-PNK','parlor-lantern-pink'],
 'f493fdd6c4fdc815':['HOH-CAB','parlor-curio-cabinet'],
 'ffe3c902c77b3f7f':['HH-TO-BT','tortoise-blonde'],
 '092ac49701a90e42':['HH-TO-CT','tortoise-classic']
});
const hashVariant=id=>typeof id==='string'&&id.trim()?createHash('sha256').update(id.trim().toUpperCase()).digest('hex').slice(0,16):null;
const observedStates=new Set(['NEW','PROCESSING','PRE_TRANSIT','IN_TRANSIT','DELIVERED','SHIPPED']);
function resolveLine(line){
 const key=hashVariant(line.variant_id);
 const entry=map[key];
 if(!entry||line.sku&&line.sku!==entry[0]||!Number.isSafeInteger(line.quantity)||line.quantity<=0)throw new Error('Unmapped or conflicting Faire line');
 return {productId:entry[1],quantity:line.quantity};
}
function normalize(order){
 if(!order||typeof order.id!=='string'||!/^bo_[A-Za-z0-9_-]+$/.test(order.id))throw new Error('Invalid Faire order ID');
 const identity={channel:'faire',orderId:order.id};
 if(!observedStates.has(order.state))return {...identity,status:'review',reason:'unknown-or-cancelled-state'};
 // Don't accept, pay, fulfill or write anything to Faire. A verified
 // NEW order is an inventory commitment per the current tracker policy.
 const committedAtMs=Date.parse(order.created_at);
 if(!Number.isSafeInteger(committedAtMs)||committedAtMs<=0||!Array.isArray(order.items)||!order.items.length)return {...identity,status:'review',reason:'missing-time-or-items'};
 try{
  return {...identity,status:'ready',commitmentStatus:'confirmed',committedAtMs,items:order.items.map(resolveLine)};
 }catch{return {...identity,status:'review',reason:'unmapped-or-conflicting-line'};}
}
module.exports={map,hashVariant,resolveLine,normalize};
