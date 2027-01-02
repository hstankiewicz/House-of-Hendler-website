'use strict';
const test=require('node:test'),A=require('node:assert/strict');
const {planPacking,weights}=require('../lib/wholesale-measured-packaging');
const {createSandboxAdapters}=require('../lib/wholesale-sandbox-adapters');
const S=require('../lib/wholesale-review-store');
const items=(id,quantity)=>[{productId:id,quantity}];
test('owner measured packaged product weights; unknown chair never guessed',()=>{
 A.equal(weights.green,7);A.equal(weights['collected-wall-green-cabbage'],17);
 A.equal(weights['exit-zero'],11);A.equal(weights['parlor-lantern-navy'],6);
 A.equal(weights['parlor-pagoda-frame-pink'],6);A.equal(weights['parlor-curio-cabinet'],7);
 A.equal(weights['parlor-accent-lamp'],8);A.equal(weights['tortoise-classic'],11);
 A.equal(planPacking(items('parlor-bamboo-chair',18)).kind,'manual');
});
test('large branded mailer adds 0.6 oz bag plus 0.3 oz maximum tissue, not per-piece',()=>{
 for(const [id,n,gross,rounded] of [['green',12,9.3,10],['green',18,13.5,14],['green',24,17.7,18],['collected-wall-green-cabbage',18,31.5,32],['collected-wall-green-cabbage',24,41.7,42]]){
  const p=planPacking(items(id,n));A.equal(p.estimatedGrossOz,gross);
  A.deepEqual(p.parcel,{length:10,width:8,height:2,weight:rounded});
  A.equal(p.requiresPackedVerification,true);
 }
});
test('25–42 needleminders are estimated in carrier-defined medium flat rate with Priority only',()=>{
 const p=planPacking([{productId:'green',quantity:12},{productId:'collected-wall-green-cabbage',quantity:30}]);
 A.equal(p.itemWeightOz,59.4);A.equal(p.estimatedGrossOz,69.4);
 A.deepEqual(p.parcel,{predefined_package:'MediumFlatRateBox',weight:70});
 A.deepEqual(p.services,['Priority']);
 A.equal(planPacking(items('green',25)).packageType,'usps-medium-flat-rate');
 A.equal(planPacking(items('green',43)).kind,'manual');
});
test('only single thread organizer has known packing; no unverified organizer multi-pack',()=>{
 A.equal(planPacking(items('tortoise-blonde',1)).estimatedGrossOz,2);
 A.equal(planPacking(items('tortoise-blonde',2)).kind,'manual');
 A.equal(planPacking([{productId:'tortoise-classic',quantity:1},{productId:'green',quantity:18}]).kind,'manual');
});
const env={VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_REF:S.BRANCH,HOH_WHOLESALE_REVIEW_ENABLED:'true',VERCEL_URL:'sample.vercel.app',HOH_WHOLESALE_STRIPE_TEST_KEY:'rk_test_mock',HOH_WHOLESALE_EASYPOST_TEST_KEY:'EZTKmock'};
const dest={line1:'100 Test Street',city:'Philadelphia',state:'PA',postal_code:'19147',country:'US'},from={street1:'1 Test Street',city:'Philadelphia',state:'PA',zip:'19147',country:'US'};
test('EasyPost sandbox contract: flat rate never chooses even a cheaper Ground rate; manual stops before network',async()=>{
 const requests=[];
 let rates=[{id:'rate_ground',mode:'test',carrier:'USPS',service:'GroundAdvantage',currency:'USD',rate:'8.00'},{id:'rate_priority',mode:'test',carrier:'USPS',service:'Priority',currency:'USD',rate:'12.00'}];
 const fetchImpl=async(url,options)=>{requests.push({url,body:JSON.parse(options.body)});return {ok:true,json:async()=>({id:'shp_mock',mode:'test',rates})};};
 const p=createSandboxAdapters({env,fetchImpl,packingMode:'owner-measured',from,returnOrigin:'https://sample.vercel.app'});
 const flat=await p.shippingQuote({lines:items('green',42),dest});
 A.equal(flat.service,'Priority');A.equal(flat.amountCents,1200);
 A.deepEqual(requests[0].body.shipment.parcel,{predefined_package:'MediumFlatRateBox',weight:40});
 const small=await p.shippingQuote({lines:items('green',18),dest});A.equal(small.service,'GroundAdvantage');
 A.deepEqual(requests[1].body.shipment.parcel,{length:10,width:8,height:2,weight:14});
 rates=[rates[0]];await A.rejects(p.shippingQuote({lines:items('green',25),dest}),/USPS_TEST_RATE_REQUIRED/);
 await A.rejects(p.shippingQuote({lines:items('tortoise-classic',18),dest}),/MANUAL_PACKING_QUOTE_REQUIRED/);
 A.equal(requests.length,3);A.ok(requests.every(x=>x.url.endsWith('/v2/shipments')));
});
