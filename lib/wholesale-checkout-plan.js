'use strict';
// Staged, pure server-side checkout contract. No network, live credentials,
// or production inventory writes. Do not expose this module through a browser API
// until account authentication, durable order storage and provider gates are wired.
const crypto = require('node:crypto');
const {catalog: sharedCatalog, expand} = require('./inventory-sync-plan');
const {rows: etsy} = require('./etsy-inventory-map');
const {map: faire} = require('./faire-inventory-map');
const {mapLines} = require('./orderdesk-order-map');
const skuById = Object.fromEntries(etsy.map(r => [r.productId, r.sku]));
skuById['parlor-bamboo-chair'] = 'HOH-CHAIR';
const catalog = Object.freeze(Object.fromEntries([
  ['green','Palm Bunny Green'], ['pink','Palm Bunny Pink'], ['blue','Palm Bunny Blue'],
  ...['green','navy','pink'].flatMap(c => {
    const label=c[0].toUpperCase()+c.slice(1);
    return [['parlor-lantern-'+c,'The Parlor — Chinoiserie Lantern — '+label],['parlor-pagoda-frame-'+c,'The Parlor — Pagoda Frame — '+label]];
  }),
  ['parlor-bamboo-chair','The Parlor — Bamboo Chair'],
  ['parlor-curio-cabinet','The Parlor — Curio Cabinet'],
  ['parlor-accent-lamp','The Parlor — Accent Lamp'],
  ['tortoise-blonde','Tortoise Scallop Thread Organizer — Blonde Tortoise'],
  ['tortoise-classic','Tortoise Scallop Thread Organizer — Classic Tortoise'],
  ['exit-zero','Exit Zero Needle Minder'],
  ['collected-wall-green-cabbage','Green Cabbage Plate Needle Minder'],
  ['collected-wall-pink-cabbage','Pink Cabbage Plate Needle Minder'],
  ['collected-wall-rose-medallion','Rose Medallion Canton Plate Needle Minder'],
  ['collected-wall-bok-choy','Bok Choy Butterfly Plate Needle Minder'],
  ['collected-wall-oyster-plate','Oyster Plate Needle Minder'],
  ['collected-wall-tobacco-leaf','Tobacco Leaf Plate Needle Minder']
].map(([id,name]) => [id,Object.freeze({id,name,sku:skuById[id],unitCents:id.startsWith('collected-wall-') ? 1600 : 1400})])));
const sha = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const positive = n => Number.isSafeInteger(n) && n>0;
const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);
const err = code => Object.assign(new Error(code),{code});
const idPattern = /^[A-Za-z0-9_-]{1,120}$/;

// These flags must be sourced from authenticated, server-side records, never from
// browser input or Stripe metadata. An email alone is not authentication.
function retailer(account) {
  if(!account || account.status!=='approved' || account.emailVerified!==true ||
      !idPattern.test(account.id||'') || !/^cus_[A-Za-z0-9_]+$/.test(account.stripeCustomerId||'')) throw err('APPROVAL_REQUIRED');
  if(typeof account.hasPaidWholesaleOrder !== 'boolean') throw err('ORDER_HISTORY_UNVERIFIED');
  return account;
}
function approvedCatalog(account, inventory) {
  retailer(account);
  return Object.values(catalog).map(p=>{
    const available=inventory?.[p.id]?.available;
    if(!Number.isSafeInteger(available)||available<0)throw err('STOCK_UNAVAILABLE');
    return {...p,available};
  });
}
function normalizeCart(raw) {
  if(!Array.isArray(raw)||raw.length<1||raw.length>Object.keys(catalog).length*2) throw err('INVALID_CART');
  const count=new Map();
  for(const item of raw) {
    if(!item || !Object.hasOwn(catalog,item.productId) || !positive(item.quantity) || item.quantity>999) throw err('INVALID_CART');
    count.set(item.productId,(count.get(item.productId)||0)+item.quantity);
    if(count.get(item.productId)>999) throw err('INVALID_CART');
  }
  return [...count].sort(([a],[b])=>a.localeCompare(b)).map(([productId,quantity])=>({productId,quantity,name:catalog[productId].name,sku:catalog[productId].sku,unitCents:catalog[productId].unitCents}));
}
function cartKey(lines) {return sha(lines.map(({productId,quantity})=>({productId,quantity})));}
function addressKey(a){
  if(!a||a.country!=='US'||![a.line1,a.city,a.state,a.postal_code].every(x=>typeof x==='string'&&x.trim()))throw err('SHIPPING_ADDRESS_REQUIRED');
  return sha([a.line1,a.line2||'',a.city,a.state,a.postal_code,a.country].map(x=>x.trim().toUpperCase().replace(/\s+/g,' ')));
}
// Shipping quote and tax decision are trusted server records, bound to the
// retailer, exact cart and destination. Never accept a client-provided rate.
function makePlan({account,items,quote,shipTo,taxDecision,requestId,now=Date.now()}) {
  retailer(account);
  if(!idPattern.test(requestId||''))throw err('INVALID_REQUEST_ID');
  const lines=normalizeCart(items),qty=lines.reduce((n,x)=>n+x.quantity,0);
  const orderType=account.hasPaidWholesaleOrder?'reorder':'opening',minimum=orderType==='opening'?18:12;
  if(qty<minimum)throw err('MINIMUM_NOT_MET');
  const shipKey=addressKey(shipTo),key=cartKey(lines);
  if(!quote||quote.verified!==true||quote.retailerId!==account.id||quote.cartKey!==key||quote.addressKey!==shipKey||!positive(quote.amountCents)||!Number.isSafeInteger(quote.expiresAt)||quote.expiresAt<=now)throw err('SHIPPING_QUOTE_REQUIRED');
  if(!taxDecision||taxDecision.verified!==true||taxDecision.retailerId!==account.id||taxDecision.addressKey!==shipKey||!['exempt','collect'].includes(taxDecision.treatment))throw err('TAX_REVIEW_REQUIRED');
  if(taxDecision.treatment==='exempt'&&account.resaleCertificateVerified!==true)throw err('RESALE_CERTIFICATE_REQUIRED');
  const plan={
    retailerId:account.id,customerId:account.stripeCustomerId,orderType,minimum,lines,qty,
    merchandiseCents:lines.reduce((n,x)=>n+x.quantity*x.unitCents,0),
    shippingCents:quote.amountCents,taxTreatment:taxDecision.treatment,addressKey:shipKey,
    holdId:'ws_'+sha([account.id,requestId]).slice(0,40)
  };
  return Object.freeze({...plan,planHash:sha(plan)});
}
function assertPlan(p){
  const {planHash,...body}=p||{};if(!planHash||sha(body)!==planHash)throw err('PLAN_MISMATCH');
}
function checkoutMetadata(p) {
  assertPlan(p);
  return {sales_channel:'wholesale_website',hoh_hold_version:'replacement-v2',hoh_wholesale_plan:p.planHash,wholesale_account_id:p.retailerId,wholesale_order_type:p.orderType,needle_minder_count:String(p.qty),parlor_reservation_id:p.holdId};
}
function checkoutParams(p,{successUrl,cancelUrl,mode}) {
  assertPlan(p);
  if(!['test','live'].includes(mode))throw err('INVALID_MODE');
  if(!/^https:\/\//.test(successUrl||'')||!/^https:\/\//.test(cancelUrl||''))throw err('INVALID_RETURN_URL');
  return {
    mode:'payment', customer:p.customerId, success_url:successUrl,cancel_url:cancelUrl,
    integration_identifier:'hoh-wholesale-review-kqvznmra',
    line_items:p.lines.map(x=>({quantity:x.quantity,price_data:{currency:'usd',unit_amount:x.unitCents,tax_behavior:'exclusive',product_data:{name:x.name}}})),
    shipping_address_collection:{allowed_countries:['US']},
    customer_update:{shipping:'auto'},
    shipping_options:[{shipping_rate_data:{type:'fixed_amount',display_name:'USPS shipping',fixed_amount:{amount:p.shippingCents,currency:'usd'}}}],
    automatic_tax:{enabled:true},
    allow_promotion_codes:false,
    metadata:{...checkoutMetadata(p),...(mode==='test'?{hoh_test_record:'wholesale-review'}:{})}
  };
}
// Verify provider data only after a signature-verified event and authoritative Stripe
// read. The caller must fetch COMPLETE line item pagination and a stored server plan.
// Successful return pages cannot call this independently.
function paidEvent(p,session,lines,mode='test') {
  assertPlan(p);
  const test=mode==='test';
  if(!['live','test'].includes(mode)||session?.livemode!==!test||!new RegExp('^cs_'+(test?'test':'live')+'_[A-Za-z0-9_]+$').test(session.id||'')||session.status!=='complete'||session.payment_status!=='paid'||session.currency!=='usd'||!/^pi_[A-Za-z0-9_]+$/.test(session.payment_intent||'')||session.customer!==p.customerId||!positive(session.created))throw err('UNCONFIRMED_PAYMENT');
  const md=checkoutMetadata(p);
  for(const [key,value] of Object.entries(md))if(session.metadata?.[key]!==value)throw err('CHECKOUT_METADATA_MISMATCH');
  if(test&&session.metadata.hoh_test_record!=='wholesale-review')throw err('UNMARKED_TEST_PAYMENT');
  const shipped=session.collected_information?.shipping_details?.address||session.shipping_details?.address;
  if(addressKey(shipped)!==p.addressKey)throw err('SHIPPING_ADDRESS_CHANGED');
  const mapped=mapLines(lines,'checkout').items;
  const expected=p.lines.map(x=>({sku:x.sku,name:x.name,quantity:x.quantity,unitCents:x.unitCents})).sort((a,b)=>a.sku.localeCompare(b.sku));
  const actual=mapped.map(x=>({sku:x.code,name:x.name,quantity:x.quantity,unitCents:Math.round(x.price*100)})).sort((a,b)=>a.sku.localeCompare(b.sku));
  if(!same(actual,expected))throw err('CHECKOUT_LINE_MISMATCH');
  const d=session.total_details||{};
  if(![d.amount_tax,d.amount_shipping,d.amount_discount,session.amount_subtotal,session.amount_total].every(n=>Number.isSafeInteger(n)&&n>=0)||session.amount_subtotal!==p.merchandiseCents||d.amount_shipping!==p.shippingCents||d.amount_discount!==0||session.amount_total!==p.merchandiseCents+p.shippingCents+d.amount_tax)throw err('CHECKOUT_TOTAL_MISMATCH');
  if(!session.automatic_tax?.enabled||session.automatic_tax.status!=='complete')throw err('TAX_NOT_VERIFIED');
  if(p.taxTreatment==='exempt'&&d.amount_tax!==0)throw err('EXEMPT_TAX_MISMATCH');
  return {channel:'stripe-checkout',id:session.id,createdAtMs:session.created*1000,confirmedPaid:true,paymentId:session.payment_intent,holdId:p.holdId,items:p.lines.map(({productId,quantity})=>({productId,quantity}))};
}
function validateMappings(){
  if(!same(Object.keys(catalog).sort(),Object.keys(sharedCatalog).sort()))throw err('CATALOG_MISMATCH');
  for(const p of Object.values(catalog)){
    const m=mapLines([{description:p.name,quantity:1,amount_subtotal:p.unitCents}],'checkout').items;
    if(m.length!==1||m[0].code!==p.sku)throw err('SKU_MISMATCH');
    const isWebsiteOnly=p.id==='parlor-bamboo-chair';
    if(!isWebsiteOnly && (!etsy.some(r=>r.productId===p.id&&r.sku===p.sku)||!Object.values(faire).some(([sku,id])=>sku===p.sku&&id===p.id)))throw err('MARKETPLACE_MAP_MISSING');
  }
  return true;
}
module.exports={catalog,retailer,approvedCatalog,normalizeCart,cartKey,addressKey,makePlan,checkoutMetadata,checkoutParams,paidEvent,validateMappings};
