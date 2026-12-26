'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {catalog}=require('../lib/inventory-sync-plan');
const {map,normalize}=require('../lib/faire-inventory-map');
const {baseline,recordFaireCommitment,flagCancellation}=require('../lib/inventory-shadow-ledger');
const stock=()=>baseline(Object.fromEntries(Object.keys(catalog).map(id=>[id,10])),1000);
test('live Faire catalog has 14 distinct, valid mapped physical variants',()=>{
 assert.equal(Object.keys(map).length,14);
 assert.equal(new Set(Object.values(map).map(v=>v[0])).size,14);
 assert.equal(new Set(Object.values(map).map(v=>v[1])).size,14);
 for(const entry of Object.values(map))assert.ok(catalog[entry[1]]);
});
test('unmapped historical variant fails closed instead of guessing by title',()=>{
 assert.equal(normalize({id:'bo_123',state:'NEW',created_at:'2026-12-25T00:00:00Z',items:[{variant_id:'unknown',sku:'HOH-CAB',quantity:4}]}).status,'review');
});
test('Faire commitment reserves once, regardless of later payment or shipment status',()=>{
 const order={channel:'faire',orderId:'bo_123',committedAtMs:2000,commitmentStatus:'confirmed',items:[{productId:'pink',quantity:2}]};
 const r=recordFaireCommitment(stock(),order);assert.equal(r.state.stock.pink,8);
 assert.equal(recordFaireCommitment(r.state,order).status,'duplicate');
 assert.equal(recordFaireCommitment(r.state,{...order,items:[{productId:'pink',quantity:3}]}).status,'review');
 assert.equal(flagCancellation(r.state,order).state.stock.pink,8);
});
test('updated historical Faire orders never consume baseline stock',()=>{
 const order={channel:'faire',orderId:'bo_old',commitmentStatus:'confirmed',committedAtMs:500,items:[{productId:'pink',quantity:8}]};
 assert.equal(recordFaireCommitment(stock(),order).status,'before-baseline');
});
test('printing a Faire label changes shipment state, never the original stock commitment',()=>{
 const o={id:'bo_fixture',created_at:'2026-12-25T00:00:00Z',items:[{variant_id:'po_nd6m9x8m6s',sku:'HOH-LAMP',quantity:4}]};
 const before=normalize({...o,state:'NEW'});
 assert.equal(before.status,'ready');
 assert.deepEqual(normalize({...o,state:'PRE_TRANSIT',shipments:[{}]}),before);
 assert.deepEqual(normalize({...o,state:'IN_TRANSIT'}),before);
 assert.equal(normalize({...o,state:'CANCELED'}).status,'review');
});
