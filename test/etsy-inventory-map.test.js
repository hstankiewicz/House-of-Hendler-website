'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {rows,resolveHashed,observedSnapshot}=require('../lib/etsy-inventory-map');
const {map:faire}=require('../lib/faire-inventory-map');
const {baseline,recordPaidOrder,recordFaireCommitment}=require('../lib/inventory-shadow-ledger');
const {quantities}=require('../lib/inventory-sync-plan');
const {readiness}=require('../lib/fulfillment-guard');
test('actual Etsy variant identities and stock align with verified Faire SKU catalog',()=>{
 assert.equal(rows.length,14);
 assert.equal(new Set(rows.map(r=>r.listing)).size,7);
 assert.equal(new Set(rows.map(r=>r.productId)).size,14);
 assert.deepEqual(rows.map(r=>r.sku+':'+r.productId).sort(),Object.values(faire).map(([sku,id])=>sku+':'+id).sort());
 const stock=observedSnapshot();assert.equal(Object.values(stock).reduce((a,b)=>a+b,0),603);
 assert.equal(stock['tortoise-blonde'],2);assert.equal(stock['tortoise-classic'],0);assert.equal(stock['parlor-bamboo-chair'],0);
});
test('real product mapping refuses conflicting or unknown SKU/variation identity',()=>{
 const r=rows[0];assert.deepEqual(resolveHashed({...r,quantity:1}),{productId:'tortoise-blonde',quantity:1});
 assert.throws(()=>resolveHashed({...r,sku:'HOH-CAB',quantity:1}));
 assert.throws(()=>resolveHashed({...r,product:'unknown',quantity:1}));
});
test('model a new Etsy organizer sale, Faire blue bunny commitment, website trio, and repeat events on independent stock copy',()=>{
 const start=baseline(observedSnapshot(),1000);
 const organizer={channel:'etsy',orderId:'synthetic_receipt_1',paymentStatus:'paid',paidAtMs:2000,items:[resolveHashed({...rows[0],quantity:1})]};
 const faireOrder={channel:'faire',orderId:'synthetic_faire_1',commitmentStatus:'confirmed',committedAtMs:2100,items:[{productId:'blue',quantity:2}]};
 const site={channel:'stripe-checkout',orderId:'synthetic_stripe_1',paymentStatus:'paid',paidAtMs:2200,items:[{productId:'trio',quantity:1}]};
 let state=recordPaidOrder(start,organizer).state;
 state=recordFaireCommitment(state,faireOrder).state;state=recordPaidOrder(state,site).state;
 assert.equal(recordPaidOrder(state,organizer).status,'duplicate');
 assert.equal(recordFaireCommitment(state,faireOrder).status,'duplicate');
 assert.equal(recordPaidOrder(state,site).status,'duplicate');
 assert.equal(state.stock['tortoise-blonde'],1);assert.equal(state.stock.blue,94);
 assert.equal(state.stock.green,99);assert.equal(state.stock.pink,99);
 assert.equal(Object.values(state.stock).reduce((a,b)=>a+b,0),597);
 assert.equal(quantities(state.stock).trio,94);
 assert.equal(start.stock['tortoise-blonde'],2);
 assert.equal(readiness(organizer,{historyChecked:true,mappingConfirmed:true,shipments:[]}).status,'native-etsy');
});
