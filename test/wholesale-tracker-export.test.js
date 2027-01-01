'use strict';
const test=require('node:test'),A=require('node:assert/strict'),W=require('../lib/wholesale-checkout-plan'),T=require('../lib/wholesale-tracker-export');
const items=[{productId:'green',quantity:11},{productId:'collected-wall-green-cabbage',quantity:7}],lines=W.normalizeCart(items);
const dest={line1:'100 Test Street',city:'Philadelphia',state:'PA',postal_code:'19147',country:'US'};
const ak=W.addressKey(dest),ck=W.cartKey(lines),account={id:'retailer_fixture',status:'approved',emailVerified:true,stripeCustomerId:'cus_fixture',hasPaidWholesaleOrder:false};
const plan=W.makePlan({account,items,shipTo:dest,quote:{verified:true,retailerId:account.id,cartKey:ck,addressKey:ak,amountCents:897,expiresAt:9000},taxDecision:{verified:true,retailerId:account.id,addressKey:ak,treatment:'collect'},requestId:'order_123',now:1000});
function fixture(mode){
 const session={id:mode==='test'?'cs_test_fixture':'cs_live_fixture',livemode:mode==='live',customer:plan.customerId,created:123,payment_intent:'pi_fixture',payment_status:'paid',status:'complete',currency:'usd',metadata:{...W.checkoutMetadata(plan),...(mode==='test'?{hoh_test_record:'wholesale-review'}:{})},
 automatic_tax:{enabled:true,status:'complete'},collected_information:{shipping_details:{address:dest}},amount_subtotal:plan.merchandiseCents,amount_total:plan.merchandiseCents+897+123,total_details:{amount_tax:123,amount_shipping:897,amount_discount:0}};
 return {plan,session,lines:lines.map(x=>({description:x.name,quantity:x.quantity,amount_subtotal:x.quantity*x.unitCents})),orderReference:'HOH-TEST',mode};
}
test('real identity mapping distributes shipping and tax exactly and emits no stock mutation',()=>{
 const r=T.exportPaid(fixture('live'));A.equal(r.sales.length,2);
 A.equal(r.sales.reduce((n,x)=>n+x.shippingCents,0),897);A.equal(r.sales.reduce((n,x)=>n+x.taxCents,0),123);
 A.equal(r.sales.reduce((n,x)=>n+x.totalPaidCents,0),fixture('live').session.amount_total);A.equal(r.inventoryWrites,0);
 A.equal(T.dedupe(r,[]).status,'ready');A.equal(T.dedupe(r,r.sales).status,'duplicate');A.equal(T.dedupe(r,[r.sales[0]]).status,'partial-review');
 A.equal(T.dedupe(r,[{paymentId:r.paymentId,reconciliationKey:'unknown'}]).status,'identity-review');
 A.equal(T.dedupe(r,[{...r.sales[0],quantity:1},r.sales[1]]).status,'identity-review');
});
test('test payment excluded, unpaid payment rejected before producing any export',()=>{
 A.equal(T.dedupe(T.exportPaid(fixture('test')),[]).status,'test-excluded');
 const f=fixture('live');f.session.payment_status='unpaid';A.throws(()=>T.exportPaid(f),/UNCONFIRMED_PAYMENT/);
});
