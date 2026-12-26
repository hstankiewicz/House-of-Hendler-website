'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {classify,listStates}=require('../lib/shipping-status');
const {workflow,keyFor}=require('../lib/shipping-workflow');
const {known}=require('../lib/shipping-history');
const stripe={channel:'stripe-checkout',orderId:'cs_live_mock',paymentId:'pi_mock',date:Date.parse('2026-12-27'),mode:'production',address:{name:'Test'},chargedPostageCents:659};
test('classifies old unknowns, new orders, labels, carrier scan, and Faire shipment states',()=>{
 assert.equal(classify(stripe,null).group,'awaiting');
 assert.equal(classify({...stripe,date:1},null).group,'review');
 assert.equal(classify(stripe,{status:'purchased'}).group,'labeled');
 assert.equal(classify(stripe,{status:'purchased',carrierStatus:'delivered'}).group,'completed');
 assert.equal(classify(stripe,{status:'purchase-pending'}).group,'review');
 assert.equal(classify({channel:'faire',state:'PROCESSING',shipments:[{}]},null).group,'review');
 assert.deepEqual(classify({channel:'faire',state:'PRE_TRANSIT',shipments:[{}]},null),{group:'labeled',label:'Label purchased · awaiting carrier scan (Faire)',open:false});
 assert.equal(classify({channel:'faire',state:'DELIVERED',shipments:[{}]},{status:'purchased'}).group,'completed');
 assert.equal(Object.values(known).filter(x=>x==='shipped').length,4);
});
test('batched status lookup and manual historical tracking block another quote or buy',async()=>{
 const data=new Map();
 const command=async a=>{if(a[0]==='GET')return data.get(a[1])||null;if(a[0]==='MGET')return a.slice(1).map(k=>data.get(k)||null);if(a[0]==='EVAL'){const [,,,k,old,next]=a;if((data.get(k)||'')!==old)return 0;data.set(k,next);return 1;}throw Error('bad command')};
 const f=workflow({command,apiKey:'mock',fetchImpl:async()=>{throw Error('no provider access allowed')}});
 await f.recordExisting(stripe,'93000000000000000000',false);
 assert.equal(classify(stripe,(await listStates(command,[stripe]))[0]).group,'labeled');
 assert.equal((await f.prepare(stripe,{historyChecked:true,mappingConfirmed:true},null,null)).status,'external-label');
 await assert.rejects(f.buy(stripe,'x',659));
 await f.recordExisting(stripe,'93000000000000000000',true);
 assert.equal(classify(stripe,(await listStates(command,[stripe]))[0]).group,'completed');
 assert.ok(data.has(keyFor(stripe)));
});
