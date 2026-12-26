'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {summarize,permitted,run}=require('../lib/diagnostics/faire-shadow-check');
test('diagnostic unavailable in production or unrelated preview branch',()=>{
 assert.equal(permitted({VERCEL_ENV:'production',VERCEL_GIT_COMMIT_REF:'inventory-shadow-replacement',FAIRE_ACCESS_TOKEN:'x'}),false);
 assert.equal(permitted({VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_REF:'unrelated',FAIRE_ACCESS_TOKEN:'x'}),false);
 assert.equal(permitted({VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_REF:'inventory-shadow-replacement',FAIRE_ACCESS_TOKEN:'x'}),true);
});
test('Faire summary excludes order IDs, customer and shipping data',()=>{
 const s=summarize('orders',[{id:'bo_abc',state:'PROCESSING',address:{street:'Private'},items:[{quantity:4,sku:'x',product_name:'private'}],shipments:[{tracking_number:'private'}]}]);
 const out=JSON.stringify(s);assert.ok(!out.includes('bo_abc')&&!out.includes('Private')&&!out.includes('private'));assert.equal(s[0].units,4);assert.equal(s[0].shipmentCount,1);
});
test('GET only, reports live-like successful schema without exposing credentials',async()=>{
 const r=await run('secret',{fetchImpl:async(url,init)=>{assert.equal(init.method,'GET');return {ok:true,json:async()=>url.includes('/orders?')?{orders:[{id:'bo_abc',state:'PROCESSING'}]}:{products:[]}}}});
 assert.equal(r.orders.count,1);assert.equal(r.products.ok,true);assert.ok(!JSON.stringify(r).includes('secret'));
});
