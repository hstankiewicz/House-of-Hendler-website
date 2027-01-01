'use strict';
const test=require('node:test'),A=require('node:assert/strict'),crypto=require('node:crypto');
const Store=require('../lib/wholesale-review-store'),{service}=require('../lib/wholesale-review-service'),{provider}=require('../lib/wholesale-review-provider'),M=require('../lib/wholesale-review-marketplaces'),W=require('../lib/wholesale-checkout-plan');
const dest={line1:'100 Test Street',city:'Philadelphia',state:'PA',postal_code:'19147',country:'US'};
const items=['green','blue','collected-wall-green-cabbage'].map(productId=>({productId,quantity:6}));
const signup={email:'buyer@example.com',name:'Test buyer',business:'Test Stitch Shop',website:'https://example.com'};
const pdf={filename:'test-certificate.pdf',base64:Buffer.from('%PDF-1.4\nTEST ONLY\n%%EOF').toString('base64')};
const key=Buffer.alloc(32,7);
function setup(){
 let now=Date.now();const clock=()=>now,store=Store.memory(Store.initial(now)),p=provider(store,{clock}),s=service({store,provider:p,encryptionKey:key,clock});
 const state=async()=>JSON.parse(await store.read());
 const latest=async e=>(await s.readOutbox()).filter(x=>x.to===e&&x.type==='sign-in').at(-1).body.token;
 const sign=async e=>{await s.signIn(e);return (await s.verify(await latest(e))).session};
 const create=async({exempt=true}={})=>{await s.signup(signup);const code=await latest(signup.email),buyer=(await s.verify(code)).session,owner=await sign('owner@example.com');
  const a=(await s.applicants(owner))[0];await s.decide(owner,a.id,'approved');
  if(exempt)await s.certificate(buyer,pdf);
  await s.taxReview(owner,a.id,dest,exempt?'exempt':'collect');return {buyer,owner,id:a.id};};
 const order=async(buyer,qty=items,requestId='first_order')=>{let q=await s.quote(buyer,qty,dest);return s.start(buyer,{items:qty,shipTo:dest,quoteId:q.id,requestId});};
 return {s,p,store,state,latest,sign,create,order,advance:ms=>now+=ms};
}
test('create, verify, owner approval, encrypted certificate and approved catalog access',async()=>{
 const {s,latest,sign,state}=setup();
 await A.rejects(s.catalog('unauthenticated'),/SIGN_IN_REQUIRED/);
 await A.rejects(s.signup({...signup,email:'real@other.com'}),/SYNTHETIC_EMAIL_ONLY/);
 await s.signup(signup);let code=await latest(signup.email);
 const buyer=(await s.verify(code)).session;
 await A.rejects(s.verify(code),/INVALID_LINK/);A.equal((await s.profile(buyer)).status,'pending');
 await A.rejects(s.catalog(buyer),/APPROVAL_REQUIRED/);
 await A.rejects(s.applicants(buyer),/SIGN_IN_REQUIRED/);
 const owner=await sign('owner@example.com'),a=(await s.applicants(owner))[0];
 await s.decide(owner,a.id,'approved');A.equal((await s.catalog(buyer)).minimum,18);
 await s.certificate(buyer,pdf); const raw=JSON.stringify(await state());A.ok(!raw.includes(pdf.base64));
 A.deepEqual(await s.viewCertificate(owner,a.id),pdf);await A.rejects(s.viewCertificate(buyer,a.id),/SIGN_IN_REQUIRED/);
 A.equal((await s.taxReview(owner,a.id,dest,'exempt')).certificateStatus,'verified');
 await s.logout(buyer);await A.rejects(s.catalog(buyer),/SIGN_IN_REQUIRED/);
});
test('full retailer order, test authorization and capture, all three stock projections, duplicate callbacks, tracker and shipping notification',async()=>{
 const {s,p,create,order,state}=setup(),{buyer,owner}=await create();
 const o=await order(buyer);
 const held=await state();A.equal(held.inventory.stock.green,30);A.equal(held.marketplaces.website.green,24);
 A.equal(held.marketplaces.etsy['HOH-BUN-GRN-01'],24);A.equal(held.marketplaces.faire['HOH-BUN-GRN-01'],24);
 A.equal(held.marketplaces.etsy['HOH-CW-GRN'],undefined);A.equal(held.marketplaces.faire['HOH-CW-GRN'],24);
 A.equal((await s.paid(o.sessionId)).status,'awaiting-payment');
 A.equal(Object.keys((await state()).tracker).length,0);
 await p.simulateCard(o.sessionId,'authorized');A.equal((await s.authorize(o.sessionId)).status,'applied');
 A.equal((await s.paid(o.sessionId)).status,'duplicate');A.equal((await s.authorize(o.sessionId)).status,'duplicate');
 let after=await state();A.equal(after.inventory.stock.green,24);A.equal(after.marketplaces.website.green,24);
 A.equal(after.marketplaces.etsy['HOH-BUN-GRN-01'],24);A.equal(after.marketplaces.faire['HOH-CW-GRN'],24);
 A.equal(Object.keys(after.tracker).length,1);A.equal(Object.keys(after.fulfillment).length,1);
 A.equal((await s.catalog(buyer)).minimum,12);
 A.equal((await s.orders(buyer))[0].status,'paid');
 A.equal((await s.readOutbox()).filter(x=>x.type==='order-confirmation').length,1);
 await s.ship(owner,o.id,'TEST-TRACKING');await s.ship(owner,o.id,'TEST-TRACKING');
 A.equal((await s.orders(buyer))[0].status,'shipped');
 A.equal((await s.readOutbox()).filter(x=>x.type==='shipping-confirmation').length,1);
 A.equal((await state()).inventory.stock.green,24);
});
test('minimums, client price tampering, sold-out thread organizers and invalid quote reuse',async()=>{
 const {s,create,order,state}=setup(),{buyer}=await create();
 await A.rejects(order(buyer,[{productId:'green',quantity:12}]),/MINIMUM_NOT_MET/);
 await A.rejects(order(buyer,[{productId:'tortoise-blonde',quantity:18}]),/OUT_OF_STOCK/);
 const q=await s.quote(buyer,items,dest);
 await A.rejects(s.start(buyer,{items:[{productId:'green',quantity:18}],shipTo:dest,quoteId:q.id,requestId:'mismatch'}),/SHIPPING_QUOTE_REQUIRED/);
 await s.start(buyer,{items:items.map(x=>({...x,unitCents:1})),shipTo:dest,quoteId:q.id,requestId:'tamper'});
 A.equal(Object.values((await state()).orders)[0].plan.merchandiseCents,26400);
});
test('decline and cancel: no sale, no stock deduction; expiration releases quantity on all active channels',async()=>{
 const {s,p,create,order,state}=setup(),{buyer}=await create(),o=await order(buyer);
 await p.simulateCard(o.sessionId,'declined');A.equal((await s.paid(o.sessionId)).status,'awaiting-payment');
 await p.simulateCard(o.sessionId,'expired');A.equal((await s.paid(o.sessionId)).status,'expired');
 const a=await state();A.equal(a.marketplaces.website.green,30);A.equal(a.marketplaces.etsy['HOH-BUN-GRN-01'],30);A.equal(a.marketplaces.faire['HOH-BUN-GRN-01'],30);A.equal(Object.keys(a.tracker).length,0);
});
test('changed shipping destination and expired quote cancel authorization before capture',async()=>{
 const {s,p,create,order,state,advance}=setup(),{buyer}=await create();
 const o=await order(buyer);await p.simulateCard(o.sessionId,'authorized',{...dest,postal_code:'19148'});
 await A.rejects(s.authorize(o.sessionId),/SHIPPING_ADDRESS_CHANGED/);A.equal((await p.readCheckout(o.sessionId)).intent.status,'canceled');
 const second=await order(buyer,items,'second');await p.simulateCard(second.sessionId,'authorized');advance(601000);
 await A.rejects(s.authorize(second.sessionId),/SHIPPING_QUOTE_EXPIRED/);
 A.equal((await state()).inventory.stock.green,30);A.equal(Object.keys((await state()).tracker).length,0);
});
test('taxable test buyer gets tax and exemption requires owner-reviewed certificate; unique order records',async()=>{
 const {s,p,create,order,state}=setup(),{buyer,owner,id}=await create({exempt:false});
 await A.rejects(s.taxReview(owner,id,dest,'exempt'),/RESALE_CERTIFICATE_REQUIRED/);
 const o=await order(buyer);await p.simulateCard(o.sessionId,'authorized');await s.authorize(o.sessionId);
 const r=Object.values((await state()).tracker)[0];A.ok(r.taxCents>0);A.equal(r.totalCents,r.merchandiseCents+r.shippingCents+r.taxCents);
 const second=await order(buyer,[{productId:'green',quantity:12}],'reorder');A.equal((await order(buyer,[{productId:'green',quantity:12}],'reorder')).id,second.id);
});
test('concurrent Etsy and Faire orders reconciled before reservation; concurrent wholesale requests cannot oversell',async()=>{
 const {s,create,order,state,store}=setup(),{buyer}=await create();
 await Store.change(store,st=>{
  st.marketplaceEvents.e={applied:false,event:{channel:'etsy',id:'qa_etsy',createdAtMs:Date.now()+1000,confirmedPaid:true,items:[{productId:'green',quantity:6}]}};
  st.marketplaceEvents.f={applied:false,event:{channel:'faire',id:'qa_faire',createdAtMs:Date.now()+1000,confirmedCommitment:true,items:[{productId:'green',quantity:7}]}};
 });
 const results=await Promise.allSettled([order(buyer,[{productId:'green',quantity:18}],'parallel1'),order(buyer,[{productId:'green',quantity:18}],'parallel2')]);
 // Both must fail: only 17 fictionally available after the two marketplace orders.
 A.equal(results.filter(x=>x.status==='fulfilled').length,0);
 // The failed transaction does not commit events; next successful reservation reconciles once.
 const o=await order(buyer,items,'fits');A.equal(o.status,'awaiting-payment');
 let st=await state();A.equal(st.inventory.stock.green,17);A.equal(st.marketplaces.website.green,11);A.ok(st.marketplaceEvents.e.applied&&st.marketplaceEvents.f.applied);
});
test('review datastore forbids live branch and arbitrary namespaces',async()=>{
 A.throws(()=>Store.redis({VERCEL_ENV:'production',HOH_WHOLESALE_REVIEW_ENABLED:'true'},'abc'),/REVIEW_DISABLED/);
 A.throws(()=>Store.redis({VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_REF:Store.BRANCH,HOH_WHOLESALE_REVIEW_ENABLED:'true'},'hoh:inventory:replacement:v2:live'),/REVIEW_STORE_NOT_CONFIGURED/);
});

test('simultaneous wholesale checkouts compete for one shared reservation atomically',async()=>{
 const {create,order,state}=setup(),{buyer}=await create();
 const results=await Promise.allSettled([order(buyer,[{productId:'green',quantity:18}],'parallel_a'),order(buyer,[{productId:'green',quantity:18}],'parallel_b')]);
 A.equal(results.filter(x=>x.status==='fulfilled').length,1);
 const snapshot=await state();A.equal(snapshot.inventory.stock.green,30);A.equal(snapshot.marketplaces.website.green,12);
 A.equal(snapshot.marketplaces.etsy['HOH-BUN-GRN-01'],12);A.equal(snapshot.marketplaces.faire['HOH-BUN-GRN-01'],12);
 A.equal(Object.keys(snapshot.inventory.holds).length,1);
});
