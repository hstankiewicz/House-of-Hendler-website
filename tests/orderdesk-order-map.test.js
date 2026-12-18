'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {mapLines,sourceId,eligibility}=require('../lib/orderdesk-order-map');
const line=(description,quantity,amount_subtotal)=>({description,quantity,amount_subtotal});
test('actual historic mixed cart maps all three lines',()=>{
  const {items}=mapLines([line('Tortoise Scallop Thread Organizer — Blonde Tortoise',1,2800),line('Tortoise Scallop Thread Organizer — Classic Tortoise',1,2800),line('The Parlor — Bamboo Chair',2,5600)],'checkout');
  assert.deepEqual(items.map(x=>[x.code,x.quantity]),[['HH-TO-BT',1],['HH-TO-CT',1],['HOH-CHAIR',2]]);
});
test('trio expands one of each and preserves total',()=>{
  const {items}=mapLines([line('The Palm Bunny Trio',2,16000)],'checkout');
  assert.deepEqual(items.map(x=>x.quantity),[2,2,2]);
  assert.equal(Math.round(items.reduce((a,x)=>a+x.quantity*x.price,0)*100),16000);
});
test('actual wholesale invoice quantities and shipping',()=>{
  const {items,shippingCents}=mapLines([
    {description:'Insured USPS Ground Advantage shipping',quantity:1,amount:1032},
    ...['Royal Blue','Petal Pink','Palm Green'].map(c=>({description:c+' Palm Bunny Needle Minder — Wholesale',quantity:4,amount:5600}))
  ],'invoice');
  assert.deepEqual(items.map(x=>[x.code,x.quantity]),[['HOH-BUN-BLU',4],['HOH-BUN-PNK',4],['HOH-BUN-GRN-01',4]]);
  assert.equal(shippingCents,1032);
});
test('unmapped line fails entire cart',()=>assert.throws(()=>mapLines([line('Palm Bunny Green',1,2800),line('Unknown preorder',1,100)],'checkout'),/Unmapped/));
test('precount or unapproved invoice cannot auto-deduct',()=>{
  const invoice={livemode:true,created:90,status:'paid',metadata:{hoh_orderdesk_stock:'new_unreserved'}};
  assert.equal(eligibility('invoice',invoice,100),'pre_cutoff_review');
  assert.equal(eligibility('invoice',{...invoice,created:110,metadata:{}},100),'invoice_manual_review');
  assert.equal(eligibility('invoice',{...invoice,created:110},100),'eligible');
});
test('only paid completed website sessions qualify',()=>{
  const a={livemode:true,created:110,status:'complete',payment_status:'paid',metadata:{sales_channel:'retail_website_rebuild'}};
  assert.equal(eligibility('checkout',a,100),'eligible');
  assert.equal(eligibility('checkout',{...a,payment_status:'unpaid'},100),'not_paid');
  assert.equal(eligibility('checkout',{...a,livemode:false},100),'not_live');
});
test('identical source IDs on repeated delivery; separate invoice namespace',()=>{
  assert.equal(sourceId('checkout','cs_live_duplicate'),sourceId('checkout','cs_live_duplicate'));
  assert.notEqual(sourceId('checkout','cs_live_duplicate'),sourceId('invoice','in_duplicate'));
  assert.ok(sourceId('checkout','cs_live_duplicate').length<=64);
});
const {verify,buildOrder}=require('../api/orderdesk-stripe-events');
test('signature rejects forged or stale events',()=>{
 const raw=Buffer.from('{"id":"test"}'), secret='fixture-secret', time=123456;
 const sig=require('node:crypto').createHmac('sha256',secret).update(time+'.').update(raw).digest('hex');
 assert.equal(verify(raw,'t='+time+',v1='+sig,secret,time),true);
 assert.equal(verify(Buffer.from('forged'),'t='+time+',v1='+sig,secret,time),false);
 assert.equal(verify(raw,'t='+time+',v1='+sig,secret,time+301),false);
});
test('paid mixed cart payload preserves quantity and amount',()=>{
 const obj={id:'cs_live_fixture',currency:'usd',metadata:{needle_minder_count:'4',order_reference:'HOH-test'},amount_total:11700,total_details:{amount_shipping:500,amount_tax:0,amount_discount:0},collected_information:{shipping_details:{name:'Test Customer',address:{line1:'Example',city:'Test',state:'PA',postal_code:'00000',country:'US'}}}};
 const payload=buildOrder('checkout',obj,[line('Tortoise Scallop Thread Organizer — Blonde Tortoise',1,2800),line('Tortoise Scallop Thread Organizer — Classic Tortoise',1,2800),line('The Parlor — Bamboo Chair',2,5600)]);
 assert.equal(payload.order_items.reduce((n,i)=>n+i.quantity,0),4);
 assert.equal(payload.shipping_total,5);
 assert.throws(()=>buildOrder('checkout',{...obj,amount_total:11701},[line('Palm Bunny Green',4,11200)]),/Payment amount mismatch/);
});
