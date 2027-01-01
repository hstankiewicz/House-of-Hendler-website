'use strict';
// Read-only normalized export for the existing Business Tracker reconciliation
// automation. No API client and no sheet writes. Stripe payment identity is
// the cross-source dedupe key; never independently deduct inventory here.
const W=require('./wholesale-checkout-plan');
const safe=n=>Number.isSafeInteger(n)&&n>=0;
const fail=c=>{throw Error(c)};
function exportPaid({plan,session,lines,orderReference,customer,mode='test'}){
 const event=W.paidEvent(plan,session,lines,mode);
 if(typeof orderReference!=='string'||!/^[A-Za-z0-9_-]{1,120}$/.test(orderReference))fail('ORDER_REFERENCE_REQUIRED');
 const {amount_shipping,amount_tax}=session.total_details;
 if(!safe(amount_shipping)||!safe(amount_tax))fail('PAYMENT_TOTAL_MISMATCH');
 // Distribute money only once across the SKU rows. A cent remainder is assigned
 // deterministically to the first sorted SKU, so sum exactly equals Stripe.
 const from=plan.lines.map(x=>({...x,total:x.quantity*x.unitCents})).sort((a,b)=>a.sku.localeCompare(b.sku));
 const split=n=>{const values=from.map(x=>Math.floor(n*x.total/plan.merchandiseCents));values[0]+=n-values.reduce((a,b)=>a+b,0);return values};
 const shipping=split(amount_shipping),tax=split(amount_tax);
 const rows=from.map((x,i)=>({
  reconciliationKey:event.paymentId+':'+x.sku,orderReference,source:'Wholesale',paymentMethod:'Stripe',
  paymentId:event.paymentId,sessionId:session.id,sku:x.sku,quantity:x.quantity,unitCents:x.unitCents,
  productSalesCents:x.total,shippingCents:shipping[i],taxCents:tax[i],totalPaidCents:x.total+shipping[i]+tax[i],status:'Paid'
 }));
 if(rows.reduce((n,x)=>n+x.totalPaidCents,0)!==session.amount_total)fail('PAYMENT_TOTAL_MISMATCH');
 return {kind:mode==='test'?'test-only':'live-confirmed',paymentId:event.paymentId,orderReference,
  sales:rows,shipping:{orderReference,paymentId:event.paymentId,channel:'Website',status:'Ready',customer:customer||null},inventoryWrites:0};
}
// Existing account/payout reconciliation remains the single ledger writer.
// A partial order or mismatching previous record must be reconciled manually.
function dedupe(record,existing){
 if(record.kind!=='live-confirmed')return {status:'test-excluded'};
 const keys=new Set(existing.map(e=>e.reconciliationKey));
 const present=record.sales.filter(e=>keys.has(e.reconciliationKey));
 if(present.length===0){
  if(existing.some(e=>e.paymentId===record.paymentId))return {status:'identity-review'};
  return {status:'ready',record};
 }
 if(present.length!==record.sales.length)return {status:'partial-review'};
 for(const row of record.sales){
  const matching=existing.filter(e=>e.reconciliationKey===row.reconciliationKey);
  if(matching.length!==1||matching[0].paymentId!==row.paymentId||matching[0].quantity!==row.quantity||matching[0].totalPaidCents!==row.totalPaidCents)return {status:'identity-review'};
 }
 return {status:'duplicate'};
}
module.exports={exportPaid,dedupe};
