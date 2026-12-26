'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {catalog}=require('../lib/inventory-sync-plan');
const {baseline,recordPaidOrder,flagCancellation,compareSnapshot,transact,shadowStore}=require('../lib/inventory-shadow-ledger');
const stock=Object.fromEntries(Object.keys(catalog).map(id=>[id,10]));
const initial=()=>baseline(stock,1000);
const paid=(channel='etsy',orderId='123',items=[{productId:'pink',quantity:1}])=>({channel,orderId,items,paidAtMs:2000,paymentStatus:'paid'});
test('same Etsy order counted once and a different channel may reuse its numeric ID',()=>{
  let r=recordPaidOrder(initial(),paid()); assert.equal(r.state.stock.pink,9);
  let dupe=recordPaidOrder(r.state,paid()); assert.equal(dupe.status,'duplicate'); assert.equal(dupe.state,r.state);
  assert.equal(recordPaidOrder(r.state,paid('faire')).state.stock.pink,8);
});
test('old orders and unpaid preorders never reduce the verified baseline',()=>{
  const s=initial(); assert.equal(recordPaidOrder(s,{...paid(),paidAtMs:1000}).status,'before-baseline');
  assert.equal(recordPaidOrder(s,{...paid(),paymentStatus:'authorized'}).state,s);
});
test('bundles consume shared units and reordered equivalent lines are duplicates',()=>{
  const r=recordPaidOrder(initial(),paid('stripe-checkout','cs_123',[{productId:'trio',quantity:2},{productId:'pink',quantity:1}]));
  assert.equal(r.state.stock.pink,7); assert.equal(r.state.stock.green,8); assert.equal(r.state.stock.blue,8);
  assert.equal(recordPaidOrder(r.state,paid('stripe-checkout','cs_123',[{productId:'pink',quantity:1},{productId:'trio',quantity:2}])).status,'duplicate');
});
test('conflicting duplicate, missing SKU, oversell and cancellations need review',()=>{
  const r=recordPaidOrder(initial(),paid());
  for(const o of [paid('etsy','123',[{productId:'pink',quantity:2}]),paid('etsy','124',[{productId:'invalid',quantity:1}]),paid('etsy','125',[{productId:'pink',quantity:100}])]) {
    const q=recordPaidOrder(r.state,o); assert.equal(q.status,'review'); assert.equal(q.state.stock.pink,9);
  }
  assert.equal(flagCancellation(r.state,paid()).state.stock.pink,9);
});
test('reconciliation flags changes without changing stock',()=>{
  const r=recordPaidOrder(initial(),paid());
  assert.deepEqual(compareSnapshot(r.state,stock),[{productId:'pink',expected:9,observed:10,difference:1}]);
  assert.equal(r.state.stock.pink,9);
});
test('a late paid event cannot silently clear a cancellation review',()=>{
  const canceled=flagCancellation(initial(),paid());
  const late=recordPaidOrder(canceled.state,paid());
  assert.equal(late.status,'review'); assert.equal(late.state.stock.pink,10);
});
test('two concurrent imports of same order commit only once',async()=>{
  let raw=JSON.stringify(initial());
  const store={read:async()=>raw,compareAndSet:async(expected,next)=>{if(raw!==expected)return false; raw=next;return true;}};
  const outcomes=await Promise.all([transact(store,s=>recordPaidOrder(s,paid())),transact(store,s=>recordPaidOrder(s,paid()))]);
  assert.deepEqual(outcomes.map(o=>o.status).sort(),['applied','duplicate']); assert.equal(JSON.parse(raw).stock.pink,9);
});
test('concurrent distinct orders preserve both deductions',async()=>{
  let raw=JSON.stringify(initial());
  const store={read:async()=>raw,compareAndSet:async(expected,next)=>{if(raw!==expected)return false;raw=next;return true;}};
  await Promise.all([transact(store,s=>recordPaidOrder(s,paid('etsy','111'))),transact(store,s=>recordPaidOrder(s,paid('faire','111')))]);
  assert.equal(JSON.parse(raw).stock.pink,8);
});
test('shadow adapter never addresses live inventory and initialization is conditional',async()=>{
  const calls=[]; const store=shadowStore(async args=>{calls.push(args);return args[0]==='SET'?'OK':args[0]==='EVAL'?1:null;},'parallel_test');
  assert.equal(await store.initialize(initial()),true); await store.read(); assert.equal(await store.compareAndSet('old','new'),true);
  assert.equal(calls[0][1],'hoh:inventory:shadow:v1:parallel_test'); assert.equal(calls[0][3],'NX');
  assert.equal(calls[1][1],calls[0][1]); assert.equal(calls[2][3],calls[0][1]);
});
