'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const W=require('../lib/wholesale-checkout-plan'), E=require('../lib/replacement-stock-engine'), {catalog}=require('../lib/inventory-sync-plan');
const {rows:etsy}=require('../lib/etsy-inventory-map'),{map:faire}=require('../lib/faire-inventory-map');
const account={id:'retailer_qa',status:'approved',emailVerified:true,stripeCustomerId:'cus_qa',resaleCertificateVerified:true,hasPaidWholesaleOrder:false};
const address={line1:'100 Test Street',city:'Philadelphia',state:'PA',postal_code:'19147',country:'US'};
const items=[{productId:'green',quantity:6},{productId:'blue',quantity:6},{productId:'collected-wall-green-cabbage',quantity:6}];
const fixture=(overrides={})=>{
 const a=overrides.account||account,i=overrides.items||items, now=1000;
 return {account:a,items:i,shipTo:address,requestId:'qa_request',now,quote:{verified:true,retailerId:a.id,cartKey:W.cartKey(W.normalizeCart(i)),addressKey:W.addressKey(address),amountCents:1200,expiresAt:now+10000},taxDecision:{verified:true,retailerId:a.id,addressKey:W.addressKey(address),treatment:'exempt'},...overrides};
};
const stock=()=>Object.fromEntries(Object.keys(catalog).map(id=>[id,id.startsWith('tortoise-')?0:30]));
function provider(p,overrides={}){
 return {id:'cs_test_Wholesale',customer:p.customerId,payment_intent:'pi_Wholesale',livemode:false,status:'complete',payment_status:'paid',currency:'usd',created:2,
 metadata:{...W.checkoutMetadata(p),hoh_test_record:'wholesale-review'},collected_information:{shipping_details:{address}},
 automatic_tax:{enabled:true,status:'complete'},amount_subtotal:p.merchandiseCents,amount_total:p.merchandiseCents+p.shippingCents,total_details:{amount_shipping:p.shippingCents,amount_tax:0,amount_discount:0},...overrides};
}
const lines=p=>p.lines.map(x=>({description:x.name,quantity:x.quantity,amount_subtotal:x.quantity*x.unitCents}));
test('all 21 catalog SKUs resolve through existing stock and marketplace mappings (chair is website-only)',()=>{
 assert.equal(Object.keys(W.catalog).length,21);assert.equal(W.validateMappings(),true);
});
test('pending, declined or unverified accounts cannot obtain server catalog or checkout',()=>{
 for(const a of [{...account,status:'pending'},{...account,status:'declined'},{...account,emailVerified:false}]){
  assert.throws(()=>W.approvedCatalog(a,{}),{code:'APPROVAL_REQUIRED'});
  assert.throws(()=>W.makePlan(fixture({account:a})),{code:'APPROVAL_REQUIRED'});
 }
});
test('opening 18 and reorder 12 enforced by trusted order history, not request claims',()=>{
 const small=[{productId:'green',quantity:12}];
 assert.throws(()=>W.makePlan(fixture({items:small,orderType:'reorder'})),{code:'MINIMUM_NOT_MET'});
 const plan=W.makePlan(fixture({items:small,account:{...account,hasPaidWholesaleOrder:true}}));
 assert.equal(plan.minimum,12);assert.equal(plan.merchandiseCents,16800);
 assert.throws(()=>W.makePlan(fixture({items:[{productId:'green',quantity:11}],account:{...account,hasPaidWholesaleOrder:true}})),{code:'MINIMUM_NOT_MET'});
 assert.throws(()=>W.makePlan(fixture({account:{...account,hasPaidWholesaleOrder:undefined}})),{code:'ORDER_HISTORY_UNVERIFIED'});
});
test('server determines prices and combines duplicate cart lines',()=>{
 const p=W.makePlan(fixture({items:[{productId:'green',quantity:6,unitCents:1},{productId:'green',quantity:6},{productId:'collected-wall-green-cabbage',quantity:6}]}));
 assert.equal(p.qty,18);assert.equal(p.lines.length,2);assert.equal(p.merchandiseCents,26400);
 const params=W.checkoutParams(p,{successUrl:'https://example.com/success',cancelUrl:'https://example.com/cancel',mode:'test'});
 assert.equal(params.line_items.reduce((n,x)=>n+x.quantity*x.price_data.unit_amount,0),26400);
 assert.equal(params.allow_promotion_codes,false);assert.equal(params.metadata.sales_channel,'wholesale_website');
 assert.equal(params.automatic_tax.enabled,true);assert.equal(params.shipping_options[0].shipping_rate_data.fixed_amount.amount,1200);
 assert.throws(()=>W.normalizeCart([{productId:'unknown',quantity:18}]),{code:'INVALID_CART'});
});
test('unverified, stale or mismatched shipping quotes and tax exemption fail closed',()=>{
 const f=fixture();
 for(const quote of [{...f.quote,verified:false},{...f.quote,expiresAt:900},{...f.quote,cartKey:'bad'},{...f.quote,retailerId:'wrong'}])assert.throws(()=>W.makePlan({...f,quote}),{code:'SHIPPING_QUOTE_REQUIRED'});
 assert.throws(()=>W.makePlan({...f,taxDecision:{...f.taxDecision,verified:false}}),{code:'TAX_REVIEW_REQUIRED'});
 assert.throws(()=>W.makePlan({...f,account:{...account,resaleCertificateVerified:false}}),{code:'RESALE_CERTIFICATE_REQUIRED'});
});
test('paid wholesale checkout finalizes existing shared ledger exactly once; all mapped projections reflect same deduction',()=>{
 const plan=W.makePlan(fixture());let s=E.initial(stock(),1000);
 const held=E.reserve(s,plan.holdId,plan.lines);assert.equal(held.status,'reserved');s=held.state;
 assert.equal(s.stock.green,30);assert.equal(E.available(s).green,24);
 s=E.attach(s,plan.holdId,'cs_test_Wholesale').state;
 const event=W.paidEvent(plan,provider(plan),lines(plan),'test');
 const a=E.apply(s,event);assert.equal(a.status,'applied');s=a.state;
 assert.equal(s.stock.green,24);assert.equal(s.stock.blue,24);assert.equal(s.stock['collected-wall-green-cabbage'],24);
 assert.equal(Object.keys(s.holds).length,0);
 const p=E.projection(s);
 assert.equal(p.website.green,24);assert.equal(p.etsy.find(x=>x.sku==='HOH-BUN-GRN-01').quantity,24);
 assert.equal(p.faire.find(x=>x.sku==='HOH-BUN-GRN-01').quantity,24);
 assert.equal(p.website['collected-wall-green-cabbage'],24);assert.equal(p.faire.find(x=>x.sku==='HOH-CW-GRN').quantity,24);
 const dup=E.apply(s,event);assert.equal(dup.status,'duplicate');assert.deepEqual(dup.state,s);
 const conflict=E.apply(s,{...event,id:'cs_test_duplicate'});assert.equal(conflict.status,'review');assert.equal(conflict.state.stock.green,24);
});
test('failed, unpaid, tampered or wrong-mode sessions cannot become paid stock events',()=>{
 const p=W.makePlan(fixture()), l=lines(p);
 const session=provider(p);
 for(const change of [{payment_status:'unpaid'},{status:'open'},{livemode:true},{customer:'cus_wrong'},{amount_total:1},{metadata:{...session.metadata,hoh_wholesale_plan:'wrong'}},{automatic_tax:{enabled:false}},{collected_information:{shipping_details:{address:{...address,postal_code:'19148'}}}}])
  assert.throws(()=>W.paidEvent(p,{...session,...change},l,'test'));
 assert.throws(()=>W.paidEvent(p,session,[{...l[0],amount_subtotal:1},...l.slice(1)],'test'));
 assert.throws(()=>W.paidEvent(p,session,l,'live'));
});
test('out-of-stock and overlapping orders never oversell website reservations; expired checkout restores availability',()=>{
 const p=W.makePlan(fixture());let s=E.initial(stock(),1000);
 assert.equal(E.reserve(s,'invalid_stock',[{productId:'tortoise-blonde',quantity:1}]).status,'out-of-stock');
 s=E.reserve(s,p.holdId,p.lines).state;s=E.attach(s,p.holdId,'cs_test_Wholesale').state;
 assert.equal(E.reserve(s,'second_order',[{productId:'green',quantity:25}]).status,'out-of-stock');
 const release=E.release(s,p.holdId,{verifiedStatus:'expired',session:'cs_test_Wholesale'});
 assert.equal(release.status,'released');assert.equal(E.available(release.state).green,30);
});
test('new paid Etsy and Faire orders flow into the same stock used by wholesale',()=>{
 let s=E.initial(stock(),1000);
 s=E.apply(s,{channel:'etsy',id:'qa_etsy',createdAtMs:2000,confirmedPaid:true,items:[{productId:'green',quantity:5}]}).state;
 s=E.apply(s,{channel:'faire',id:'qa_faire',createdAtMs:2000,confirmedCommitment:true,items:[{productId:'green',quantity:7}]}).state;
 assert.equal(s.stock.green,18);assert.equal(E.projection(s).website.green,18);
 assert.equal(E.reserve(s,'wholesale_too_large',[{productId:'green',quantity:19}]).status,'out-of-stock');
});
