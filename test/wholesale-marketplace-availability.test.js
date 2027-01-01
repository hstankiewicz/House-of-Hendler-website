'use strict';
const test=require('node:test'),A=require('node:assert/strict');
const E=require('../lib/replacement-stock-engine'),W=require('../lib/wholesale-checkout-plan'),M=require('../lib/wholesale-marketplace-availability');
const initial=()=>E.initial(Object.fromEntries(Object.keys(W.catalog).map(k=>[k,k.startsWith('tortoise-')?0:30])),1000);
const green='faire:HOH-BUN-GRN-01';
const hold=(s,id='ws_hold')=>E.reserve(s,id,[{productId:'green',quantity:18}]).state;
const read=s=>M.snapshot(s).available;
test('shared marketplace availability removes a pending hold without deducting physical stock; paused plates stay absent',()=>{
 const s=initial(),after=hold(s),p=M.plan({prior:M.snapshot(s),state:after,observed:read(s)});
 A.equal(after.stock.green,30);A.equal(after.revision,1);A.equal(p.next.available[green],12);
 A.equal(p.changes.filter(x=>x.direction==='reduce-availability').length,2);
 A.ok(!Object.keys(p.next.available).some(k=>k.startsWith('etsy:')&&k.includes('HOH-CW-')));
 A.equal(p.next.available['faire:HH-TO-BT'],0);
 A.deepEqual(M.confirm(p,read(after),after.revision),p.next);
});
test('verified expired authorization releases availability; sale commits physical stock only once',()=>{
 const s=hold(initial()),attached=E.attach(s,'ws_hold','cs_test_1').state;
 const released=E.release(attached,'ws_hold',{session:'cs_test_1',verifiedStatus:'expired'}).state;
 const back=M.plan({prior:M.snapshot(attached),state:released,observed:read(attached)});
 A.equal(back.next.available[green],30);A.equal(back.changes.find(x=>x.key===green).direction,'release-hold');
 const sale=E.apply(attached,{channel:'stripe-checkout',id:'cs_test_1',holdId:'ws_hold',paymentId:'pi_test_1',confirmedPaid:true,createdAtMs:2000,items:[{productId:'green',quantity:18}]});
 A.equal(sale.state.stock.green,12);A.equal(M.plan({prior:M.snapshot(attached),state:sale.state,observed:read(attached)}).changes.length,0);
 A.equal(E.apply(sale.state,{channel:'stripe-checkout',id:'cs_test_1',holdId:'ws_hold',paymentId:'pi_test_1',confirmedPaid:true,createdAtMs:2000,items:[{productId:'green',quantity:18}]}).status,'duplicate');
});
test('refuses stale book, external drift, physical restocks, partial readbacks, and races',()=>{
 const s=initial(),next=hold(s),p=M.plan({prior:M.snapshot(s),state:next,observed:read(s)});
 A.throws(()=>M.plan({prior:null,state:next,observed:read(s)}),/BASELINE_REQUIRED/);
 A.throws(()=>M.plan({prior:M.snapshot(s),state:next,observed:{...read(s),[green]:29}}),/PROVIDER_DRIFT/);
 A.throws(()=>M.plan({prior:M.snapshot(s),state:{...s,revision:1,stock:{...s.stock,green:31}},observed:read(s)}),/PHYSICAL_RESTOCK/);
 A.throws(()=>M.confirm(p,{...read(next),[green]:13},next.revision),/READBACK_REQUIRED/);
 A.throws(()=>M.confirm(p,read(next),next.revision+1),/READBACK_REQUIRED/);
});
test('pending hold plus marketplace order cannot oversell the remaining stock',()=>{
 const s=hold(initial()),tooMany=E.apply(s,{channel:'faire',id:'bo_order',confirmedCommitment:true,createdAtMs:2000,items:[{productId:'green',quantity:13}]});
 A.equal(tooMany.status,'review');A.equal(tooMany.state.stock.green,30);
 const valid=E.apply(s,{channel:'faire',id:'bo_ok',confirmedCommitment:true,createdAtMs:2000,items:[{productId:'green',quantity:12}]});
 A.equal(valid.status,'applied');A.equal(valid.state.stock.green,18);A.equal(M.snapshot(valid.state).available[green],0);
});
