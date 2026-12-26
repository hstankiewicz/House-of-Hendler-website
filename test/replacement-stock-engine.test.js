'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {observedSnapshot}=require('../lib/etsy-inventory-map');
const E=require('../lib/replacement-stock-engine');
const items=(p,n=1)=>[{productId:p,quantity:n}];
const start=()=>E.initial(observedSnapshot(),1000);
const etsy=(id,p,n=1)=>({channel:'etsy',id,createdAtMs:2000,confirmedPaid:true,items:items(p,n)});
const checkout=(id,hold,p,n=1)=>({channel:'stripe-checkout',id,holdId:hold,createdAtMs:2000,confirmedPaid:true,paymentId:'pi_'+id,items:items(p,n)});
test('real stock snapshot and atomic website hold converted to paid once, preserving website caps',()=>{
 let s=start();s=E.reserve(s,'hold1',items('tortoise-blonde')).state;
 assert.equal(E.available(s)['tortoise-blonde'],1);
 s=E.attach(s,'hold1','cs_test_1').state;
 const r=E.apply(s,checkout('cs_test_1','hold1','tortoise-blonde'));assert.equal(r.status,'applied');
 assert.equal(r.state.stock['tortoise-blonde'],1);assert.equal(E.available(r.state)['tortoise-blonde'],1);
 assert.equal(E.apply(r.state,checkout('cs_test_1','hold1','tortoise-blonde')).status,'duplicate');
 assert.equal(E.projection(r.state,{'parlor-curio-cabinet':40}).website['parlor-curio-cabinet'],40);
 assert.equal(E.projection(r.state).etsy.find(x=>x.sku==='HH-TO-BT').quantity,1);
 assert.equal(E.projection(r.state).faire.find(x=>x.sku==='HH-TO-BT').quantity,1);
});
test('an unverified checkout or uncertain release cannot mutate stock',()=>{
 let s=E.reserve(start(),'h',items('tortoise-blonde')).state;s=E.attach(s,'h','cs_test_1').state;
 assert.equal(E.apply(s,checkout('cs_test_2','h','tortoise-blonde')).status,'review');
 assert.equal(E.release(s,'h',{verifiedStatus:'expired',session:'cs_test_2'}).status,'review');
 assert.equal(E.release(s,'h',{verifiedStatus:'expired',session:'cs_test_1'}).status,'released');
});
test('known baseline identities skip historic orders; unknown old orders fail closed',()=>{
 const historical={channel:'etsy',id:'previous_order',items:items('blue'),accounted:true};
 const s=E.initial(observedSnapshot(),1000,[historical]);
 assert.equal(E.apply(s,{...etsy('previous_order','blue'),createdAtMs:500}).status,'duplicate');
 assert.equal(E.apply(s,{...etsy('unmatched_order','blue'),createdAtMs:500}).status,'review');
});
test('duplicate Stripe object with shared payment ID is reviewed, not double-deducted',()=>{
 let s=E.reserve(start(),'h',items('pink')).state;s=E.attach(s,'h','cs_test_1').state;
 let paid=checkout('cs_test_1','h','pink');s=E.apply(s,paid).state;
 const other={...paid,channel:'stripe-invoice',id:'in_test_1',newUnreserved:true};
 assert.equal(E.apply(s,other).status,'review');assert.equal(s.stock.pink,99);
});
test('Etsy and Faire reservations update shared stock; duplicate events and cancellations never add stock',()=>{
 let s=E.apply(start(),etsy('a','blue')).state;
 const f={channel:'faire',id:'bo_test',createdAtMs:3000,confirmedCommitment:true,items:items('blue',2)};
 s=E.apply(s,f).state;assert.equal(s.stock.blue,94);assert.equal(E.apply(s,f).status,'duplicate');
 assert.equal(E.apply(s,{...f,cancelled:true}).status,'review');
 assert.equal(E.apply(s,etsy('b','tortoise-classic')).status,'review');
});
test('remaining two organizers cannot be reserved by concurrent checkout and Etsy events twice',async()=>{
 let raw=JSON.stringify(start());const store={read:async()=>raw,cas:async(o,n)=>{if(o!==raw)return false;raw=n;return true}};
 const outputs=await Promise.all([E.transact(store,s=>E.reserve(s,'h1',items('tortoise-blonde',2))),E.transact(store,s=>E.apply(s,etsy('a','tortoise-blonde',2)))]);
 assert.equal(outputs.filter(x=>['reserved','applied'].includes(x.status)).length,1);
 const s=JSON.parse(raw);assert.equal(E.available(s)['tortoise-blonde'],0);
});
test('cutover fails closed when any proof is absent; requires single writer',()=>{
 const all=Object.fromEntries(E.required.map(x=>[x,true]));assert.equal(E.cutover(all).ready,true);
 for(const k of E.required)assert.deepEqual(E.cutover({...all,[k]:false}),{ready:false,missing:[k]});
});
test('website allocation cap includes outstanding holds, even where shared physical stock is larger',()=>{
 let s=start();s=E.reserve(s,'cap1',items('parlor-curio-cabinet',39),{'parlor-curio-cabinet':40}).state;
 assert.equal(E.projection(s,{'parlor-curio-cabinet':40}).website['parlor-curio-cabinet'],1);
 assert.equal(E.reserve(s,'cap2',items('parlor-curio-cabinet',2),{'parlor-curio-cabinet':40}).status,'out-of-stock');
});
