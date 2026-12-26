'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {fetchPage,scan,preflight}=require('../lib/faire-readonly');
const {readiness,selectUspsRate}=require('../lib/fulfillment-guard');
const response=d=>({ok:true,json:async()=>d});
test('Faire is GET only, fixed origin, private header, no redirects',async()=>{
 let call;
 await fetchPage('orders',{token:'test-token',updatedAtMin:'2026-12-25T00:00:00Z',fetchImpl:async(url,init)=>{call={url,init};return response({orders:[]})}});
 assert.equal(new URL(call.url).origin,'https://www.faire.com');
 assert.equal(new URL(call.url).pathname,'/external-api/v2/orders');
 assert.equal(call.init.method,'GET');assert.equal(call.init.redirect,'error');assert.equal(call.init.headers['X-FAIRE-ACCESS-TOKEN'],'test-token');
 await assert.rejects(()=>fetchPage('orders/123',{token:'test-token'}),/Unsupported/);
});
test('Faire paging never reports incomplete results as complete',async()=>{
 const opts={token:'test-token',fetchImpl:async(url)=>new URL(url).searchParams.has('cursor')?response({orders:[{id:'2'}]}):response({orders:[{id:'1'}],cursor:'next'})};
 assert.deepEqual(await scan('orders',{...opts,maxPages:1}),{records:[{id:'1'}],complete:false,nextCursor:'next'});
 assert.deepEqual(await scan('orders',opts),{records:[{id:'1'},{id:'2'}],complete:true,nextCursor:null});
});
test('Faire repeated cursor and invalid response fail closed',async()=>{
 await assert.rejects(()=>scan('orders',{token:'t',fetchImpl:async()=>response({orders:[],cursor:'again'})}),/Repeated/);
 await assert.rejects(()=>fetchPage('products',{token:'t',fetchImpl:async()=>response({error:'private'})}),/Unexpected/);
});
test('Faire preflight exposes counts and status only, no private response',async()=>{
 const result=await preflight({token:'t',fetchImpl:async(url)=>url.includes('orders?')?response({orders:[{address:'never reveal'}]}):{ok:false,status:403}});
 assert.deepEqual(result,{orders:{ok:true,firstPageCount:1,hasMore:false},products:{ok:false,httpStatus:403}});
});
const order={channel:'faire',orderId:'bo_123',paymentOrAcceptanceConfirmed:true};
const evidence={historyChecked:true,mappingConfirmed:true,shipments:[]};
test('Etsy always uses provider-native labeling',()=>assert.equal(readiness({...order,channel:'etsy'},evidence).status,'native-etsy'));
test('Missing or uncertain shipment history blocks shipping',()=>{
 assert.equal(readiness(order,{}).status,'hold-unverified-history');
 assert.equal(readiness(order,{...evidence,purchaseAttemptUnresolved:true}).status,'hold-unresolved-attempt');
});
test('Pirate Ship, EasyPost or Faire existing labels block duplicates',()=>{
 for(const provider of ['Pirate Ship','EasyPost','Faire']){
  assert.equal(readiness(order,{...evidence,shipments:[{orderKey:'faire:bo_123',provider,voidConfirmed:true}]}).status,'hold-existing-shipment');
 }
 assert.equal(readiness(order,evidence).status,'quote-only');
});
test('unconfirmed purchase and cancellation block shipment',()=>{
 assert.equal(readiness({...order,cancelled:true},evidence).status,'hold-order');
 assert.equal(readiness({...order,paymentOrAcceptanceConfirmed:false},evidence).status,'hold-order');
});
const rate={id:'rate_abc',mode:'production',carrier:'USPS',service:'GroundAdvantage',currency:'USD',rate:'4.27',retail_rate:'8.95'};
const shipment={id:'shp_abc',mode:'production',rates:[rate]};
test('actual purchase rate, not retail rate, is preserved exactly in cents',()=>{
 assert.equal(selectUspsRate(shipment).amountCents,427);
 assert.equal(selectUspsRate({...shipment,rates:[{...rate,rate:'5.01'},rate]}).rateId,'rate_abc');
});
test('refuse test quotes, purchased shipments, invalid rates and currency',()=>{
 assert.throws(()=>selectUspsRate({...shipment,mode:'test'}),/Invalid/);
 assert.throws(()=>selectUspsRate({...shipment,postage_label:{}}),/Invalid/);
 for(const invalid of [{...rate,rate:'4.271'},{...rate,rate:'0'},{...rate,currency:'CAD'}]) assert.throws(()=>selectUspsRate({...shipment,rates:[invalid]}),/No eligible/);
});
