'use strict';
// Independently testable wholesale account/order workflow. All mutations go to
// a fictional REVIEW store. No real mail, payments, sheets, labels, or marketplace APIs.
const crypto=require('node:crypto');
const E=require('./replacement-stock-engine');
const W=require('./wholesale-checkout-plan');
const M=require('./wholesale-review-marketplaces');
const {change}=require('./wholesale-review-store');
const rid=(prefix='id')=>prefix+'_'+crypto.randomBytes(16).toString('hex');
const token=()=>crypto.randomBytes(32).toString('base64url');
const hash=t=>crypto.createHash('sha256').update(t).digest('hex');
const safeToken=t=>typeof t==='string'&&/^[A-Za-z0-9_-]{32,100}$/.test(t);
const fail=code=>{throw Object.assign(Error(code),{code})};
function seal(key,value){
 const iv=crypto.randomBytes(12),enc=crypto.createCipheriv('aes-256-gcm',key,iv);const data=Buffer.concat([enc.update(JSON.stringify(value)),enc.final()]);
 return [iv,enc.getAuthTag(),data].map(b=>b.toString('base64url')).join('.');
}
function open(key,value){
 const [iv,tag,data]=value.split('.').map(x=>Buffer.from(x,'base64url'));
 const d=crypto.createDecipheriv('aes-256-gcm',key,iv);d.setAuthTag(tag);return JSON.parse(Buffer.concat([d.update(data),d.final()]));
}
function email(raw){const v=String(raw||'').trim().toLowerCase();if(!/^[^\s@]{1,100}@example\.com$/.test(v))fail('SYNTHETIC_EMAIL_ONLY');return v;}
function clean(v,n=200){if(typeof v!=='string'||!v.trim()||v.length>n||/[\x00-\x1f\x7f]/.test(v))fail('INVALID_INPUT');return v.trim();}
function address(a){const result={line1:clean(a?.line1),line2:a?.line2?clean(a.line2):'',city:clean(a?.city),state:clean(a?.state,2).toUpperCase(),postal_code:clean(a?.postal_code,10),country:'US'};
 if(a?.country!=='US'||!/^\d{5}(?:-\d{4})?$/.test(result.postal_code)||!(/^[A-Z]{2}$/.test(result.state)))fail('INVALID_ADDRESS');
 W.addressKey(result);return result;}
function service({store,encryptionKey,ownerEmail='owner@example.com',clock=Date.now,provider}){
 if(store.kind!=='review'||!Buffer.isBuffer(encryptionKey)||encryptionKey.length!==32||provider.kind!=='review')fail('REVIEW_ONLY');
 const owner=email(ownerEmail),now=()=>clock();
 const tx=fn=>change(store,fn);
 const auth=(s,session,role)=>{if(!safeToken(session))fail('SIGN_IN_REQUIRED');const u=s.sessions[hash(session)];
  if(!u||u.expiresAt<=now()||u.role!==role)fail('SIGN_IN_REQUIRED');return role==='owner'?{email:owner}:s.accounts[u.accountId]||fail('SIGN_IN_REQUIRED');};
 const approved=(s,session)=>{const a=auth(s,session,'retailer');if(a.status!=='approved'||!a.emailVerified)fail('APPROVAL_REQUIRED');return a;};
 function send(s,id,to,type,body){if(!s.outbox[id])s.outbox[id]={id,to,type,encrypted:seal(encryptionKey,body),createdAt:now(),status:'test-outbox'};}
 function issue(s,a,role){
  const t=token(),h=hash(t),id=rid('message');
  s.tokens[h]={accountId:a?.id||null,role,expiresAt:now()+900000};
  send(s,id,role==='owner'?owner:a.email,'sign-in',{token:t,expiresAt:now()+900000});
 }
 function rate(s,key){const k=hash(key),t=now(),r=s.limits[k];if(r&&t-r.start<900000){if(r.count>=5)fail('TOO_MANY_REQUESTS');r.count++;}else s.limits[k]={start:t,count:1};}
 function snapshot(a){return {id:a.id,email:a.email,business:a.business,name:a.name,emailVerified:a.emailVerified,status:a.status,hasPaidWholesaleOrder:a.hasPaidWholesaleOrder,certificateStatus:a.certificateStatus};}
 async function signup(data){
  const em=email(data?.email);if(em===owner)fail('INVALID_INPUT');
  const business=clean(data.business),name=clean(data.name),website=clean(data.website,250);
  let url;try{url=new URL(website)}catch{fail('INVALID_WEBSITE')}if(!['https:','http:'].includes(url.protocol)||url.username||url.password)fail('INVALID_WEBSITE');
  return tx(s=>{rate(s,'signup:'+em);let a=Object.values(s.accounts).find(x=>x.email===em);
   if(!a){a={id:rid('retailer'),email:em,business,name,website:url.href,status:'pending',emailVerified:false,hasPaidWholesaleOrder:false,certificateStatus:'none',taxDecisions:{},createdAt:now()};s.accounts[a.id]=a;}
   issue(s,a,'retailer');return {status:'check-email'};});
 }
 async function signIn(raw){const em=email(raw);return tx(s=>{rate(s,'signin:'+em);if(em===owner)issue(s,null,'owner');else {const a=Object.values(s.accounts).find(x=>x.email===em);if(a)issue(s,a,'retailer');}return {status:'check-email'};});}
 async function verify(code){
  if(!safeToken(code))fail('INVALID_LINK');
  return tx(s=>{const h=hash(code),v=s.tokens[h];if(!v||v.expiresAt<=now())fail('INVALID_LINK');
   delete s.tokens[h];const raw=token();
   if(v.role==='retailer'){const a=s.accounts[v.accountId];if(!a)fail('INVALID_LINK');a.emailVerified=true;}
   s.sessions[hash(raw)]={role:v.role,accountId:v.accountId,expiresAt:now()+86400000};
   return {session:raw,role:v.role};});
 }
 async function logout(raw){if(!safeToken(raw))return;await tx(s=>{delete s.sessions[hash(raw)]});}
 async function profile(raw){const s=JSON.parse(await store.read());return snapshot(auth(s,raw,'retailer'));}
 async function applicants(raw){const s=JSON.parse(await store.read());auth(s,raw,'owner');return Object.values(s.accounts).map(snapshot);}
 async function decide(raw,id,approval){
  if(!['approved','declined'].includes(approval))fail('INVALID_DECISION');
  return tx(s=>{auth(s,raw,'owner');const a=s.accounts[id];if(!a||!a.emailVerified)fail('VERIFY_EMAIL_FIRST');
   if(a.status===approval)return snapshot(a);
   a.status=approval;send(s,'decision:'+id+':'+s.revision,a.email,'account-'+approval,{business:a.business});return snapshot(a);});
 }
 async function certificate(raw,{base64,filename}){
  if(typeof base64!=='string'||base64.length>1400000||!/^[0-9A-Za-z+/=]+$/.test(base64))fail('INVALID_CERTIFICATE');
  const bytes=Buffer.from(base64,'base64');if(bytes.length>1000000||!bytes.subarray(0,5).equals(Buffer.from('%PDF-')))fail('PDF_CERTIFICATE_REQUIRED');
  return tx(s=>{const a=auth(s,raw,'retailer');if(!a.emailVerified)fail('VERIFY_EMAIL_FIRST');
   a.certificate={encrypted:seal(encryptionKey,{filename:clean(filename,120),base64}),hash:hash(bytes),uploadedAt:now()};
   a.certificateStatus='pending';a.taxDecisions={};return snapshot(a);});
 }
 async function viewCertificate(raw,id){const s=JSON.parse(await store.read());auth(s,raw,'owner');const a=s.accounts[id];if(!a?.certificate)fail('NOT_FOUND');return open(encryptionKey,a.certificate.encrypted);}
 async function taxReview(raw,id,shipTo,treatment){
  const dest=address(shipTo);if(!['collect','exempt'].includes(treatment))fail('INVALID_TAX_DECISION');
  return tx(s=>{auth(s,raw,'owner');const a=s.accounts[id];if(!a||a.status!=='approved')fail('APPROVAL_REQUIRED');
   if(treatment==='exempt'&&!a.certificate)fail('RESALE_CERTIFICATE_REQUIRED');
   if(treatment==='exempt')a.certificateStatus='verified';
   a.taxDecisions[W.addressKey(dest)]={verified:true,treatment,retailerId:a.id,addressKey:W.addressKey(dest),reviewedAt:now(),certificateHash:treatment==='exempt'?a.certificate.hash:null};
   return snapshot(a);});
 }
 async function catalog(raw){
  const s=JSON.parse(await store.read()),a=approved(s,raw);
  const inv=Object.fromEntries(Object.entries(E.available(s.inventory)).map(([id,available])=>[id,{available}]));
  return {items:W.approvedCatalog({...a,stripeCustomerId:'cus_review_'+a.id},inv),minimum:a.hasPaidWholesaleOrder?12:18};
 }
 async function quote(raw,items,shipTo){
  const dest=address(shipTo),lines=W.normalizeCart(items),ck=W.cartKey(lines),ak=W.addressKey(dest),s=JSON.parse(await store.read()),a=approved(s,raw);
  const p=await provider.shippingQuote({lines,dest});
  if(p.kind!=='review'||!Number.isSafeInteger(p.amountCents)||p.amountCents<=0)fail('SHIPPING_QUOTE_REQUIRED');
  const id=rid('quote'),q={id,verified:true,retailerId:a.id,cartKey:ck,addressKey:ak,amountCents:p.amountCents,expiresAt:now()+600000,providerQuoteId:p.id,parcel:p.parcel,service:p.service};
  await tx(s=>{if(approved(s,raw).id!==a.id)fail('APPROVAL_REQUIRED');s.quotes[id]=q;});return q;
 }
 async function start(raw,{items,shipTo,quoteId,requestId}){
  const dest=address(shipTo);
  // External customer creation, if enabled in a sandbox adapter, must happen
  // outside CAS; per-order provider idempotency prevents duplicates.
  let customerId=null,decisionFingerprint=null;
  if(provider.customerFor){
   const pre=JSON.parse(await store.read()),a=approved(pre,raw),d=a.taxDecisions[W.addressKey(dest)];
   W.makePlan({account:{...a,stripeCustomerId:'cus_preflight',resaleCertificateVerified:a.certificateStatus==='verified'},items,quote:pre.quotes[quoteId],shipTo:dest,taxDecision:d,requestId,now:now()});
   customerId=await provider.customerFor({account:a,destination:dest,taxDecision:d,requestId});decisionFingerprint=JSON.stringify(d);
  }
  const order=await tx(s=>{
   const a=approved(s,raw);const existing=Object.values(s.orders).find(o=>o.retailerId===a.id&&o.requestId===requestId);
   if(existing){if(existing.plan.addressKey!==W.addressKey(dest)||W.cartKey(existing.plan.lines)!==W.cartKey(W.normalizeCart(items)))fail('REQUEST_CONFLICT');return existing;}
   const d=a.taxDecisions[W.addressKey(dest)];if(!d||decisionFingerprint&&JSON.stringify(d)!==decisionFingerprint)fail('TAX_REVIEW_REQUIRED');
   const plan=W.makePlan({account:{...a,stripeCustomerId:customerId||'cus_review_'+a.id,resaleCertificateVerified:a.certificateStatus==='verified'},items,quote:s.quotes[quoteId],shipTo:dest,taxDecision:d,requestId,now:now()});
   M.reserve(s,plan);M.verify(s);
   const o={id:rid('order'),retailerId:a.id,requestId,plan,shipTo:dest,quote:s.quotes[quoteId],status:'reserved',createdAt:now()};s.orders[o.id]=o;return o;
  });
  if(order.status!=='reserved')return {id:order.id,status:order.status,sessionId:order.sessionId,checkoutUrl:order.checkoutUrl};
  // With ambiguous provider failure, keep hold locked and retry exactly same idempotency key.
  const sess=await provider.createCheckout(order);
  if(sess.livemode!==false||!/^cs_test_[A-Za-z0-9_]+$/.test(sess.id||''))fail('PAYMENT_MODE_MISMATCH');
  return tx(s=>{const o=s.orders[order.id];if(o.sessionId&&o.sessionId!==sess.id)fail('PAYMENT_SESSION_CONFLICT');
   if(!o.sessionId){const r=E.attach(s.inventory,o.plan.holdId,sess.id);if(!['attached','already-attached'].includes(r.status))fail('HOLD_ATTACH_FAILED');s.inventory=r.state;s.marketplaces=M.targets(s.inventory);o.sessionId=sess.id;o.status='awaiting-payment';if(sess.url){if(!/^https:\/\/checkout\.stripe\.com\//.test(sess.url))fail('CHECKOUT_URL_MISMATCH');o.checkoutUrl=sess.url;}}
   return {id:o.id,status:o.status,sessionId:o.sessionId,checkoutUrl:o.checkoutUrl};});
 }
 async function authorize(sessionId){
  const {session,lines,intent}=await provider.readCheckout(sessionId);
  if(session.livemode!==false||intent?.livemode!==false||intent.id!==session.payment_intent||intent.currency!=='usd'||intent.amount!==session.amount_total)fail('PAYMENT_MODE_MISMATCH');
  if(intent.status==='succeeded')return paid(sessionId);
  if(intent.status!=='requires_capture'||intent.amount_capturable!==session.amount_total||session.status!=='complete')return {status:'awaiting-payment'};
  // Pre-capture validation uses an authenticated provider authorization. A fake
  // paid status is only used to run structural validation; it is NOT applied.
  try{
   await tx(s=>{
    const o=Object.values(s.orders).find(x=>x.sessionId===sessionId);if(!o)fail('ORDER_NOT_FOUND');
    const a=s.accounts[o.retailerId];if(a.status!=='approved'||!a.emailVerified)fail('APPROVAL_REQUIRED');
    W.paidEvent(o.plan,{...session,payment_status:'paid'},lines,'test');
    const decision=a.taxDecisions[o.plan.addressKey];if(!decision||decision.treatment!==o.plan.taxTreatment||decision.treatment==='exempt'&&decision.certificateHash!==a.certificate?.hash)fail('TAX_REVIEW_REQUIRED');
    if(o.quote.expiresAt<=now())fail('SHIPPING_QUOTE_EXPIRED');
    M.reconcile(s);M.verify(s);
    const h=s.inventory.holds[o.plan.holdId];if(!h||h.session!==sessionId)fail('HOLD_MISMATCH');
    if(o.status!=='awaiting-payment'&&o.status!=='capture-pending')fail('ORDER_STATUS_MISMATCH');
    o.status='capture-pending';
   });
  }catch(e){
   // Do not charge a mismatched address, invalid account, or stale quote.
   // An authorization cancellation is not a paid-order refund.
   await provider.cancelAuthorization(sessionId);await paid(sessionId);throw e;
  }
  await provider.capture(sessionId,session.amount_total);
  return paid(sessionId);
 }
 async function paid(sessionId){
  const {session,lines,intent}=await provider.readCheckout(sessionId);
  if(session.livemode!==false||session.id!==sessionId)fail('PAYMENT_MODE_MISMATCH');
  return tx(s=>{
   const order=Object.values(s.orders).find(o=>o.sessionId===sessionId);if(!order)fail('ORDER_NOT_FOUND');
   if(session.status==='expired'||intent?.status==='canceled'&&intent.amount_received===0&&intent.livemode===false){
    if(order.status==='paid'||order.status==='shipped')return {status:'already-paid'};
    const r=E.release(s.inventory,order.plan.holdId,{session:sessionId,verifiedStatus:session.status==='expired'?'expired':'canceled-authorization'});if(!['released','already-released'].includes(r.status))fail('HOLD_RELEASE_FAILED');s.inventory=r.state;s.marketplaces=M.targets(s.inventory);order.status='expired';return {status:'expired'};
   }
   if(session.payment_status!=='paid'||session.status!=='complete'||intent?.status!=='succeeded'||intent.id!==session.payment_intent||intent.amount!==session.amount_total||intent.livemode!==false)return {status:'awaiting-payment'};
   const event=W.paidEvent(order.plan,session,lines,'test');
   const r=E.apply(s.inventory,event);
   if(!['applied','duplicate'].includes(r.status))fail('STOCK_REVIEW_REQUIRED');
   s.inventory=r.state;M.reconcile(s);M.verify(s);
   if(!['paid','shipped'].includes(order.status)){
    order.status='paid';order.paymentId=event.paymentId;order.paidAt=now();order.totalCents=session.amount_total;
    const a=s.accounts[order.retailerId];a.hasPaidWholesaleOrder=true;
    // Idempotent outbox rows use provider payment identity, not a date or name.
    s.tracker[event.paymentId]={source:'wholesale-website',status:'test-only',paymentId:event.paymentId,orderId:order.id,totalCents:session.amount_total,merchandiseCents:order.plan.merchandiseCents,shippingCents:order.plan.shippingCents,taxCents:session.total_details.amount_tax,items:event.items};
    s.fulfillment[order.id]={status:'ready-to-pack',orderId:order.id,quoteId:order.quote.providerQuoteId,items:event.items};
    send(s,'paid:'+event.paymentId,a.email,'order-confirmation',{orderId:order.id,totalCents:order.totalCents});
    send(s,'owner-paid:'+event.paymentId,owner,'new-wholesale-order',{orderId:order.id,totalCents:order.totalCents});
   }
   return {status:r.status,id:order.id};
  });
 }
 async function ship(raw,id,tracking){
  const t=clean(tracking,80);return tx(s=>{auth(s,raw,'owner');const o=s.orders[id];if(o?.status==='shipped'){if(o.tracking!==t)fail('TRACKING_CONFLICT');return {status:'already-shipped'};}
   if(o?.status!=='paid')fail('PAYMENT_REQUIRED');o.status='shipped';o.tracking=t;
   s.fulfillment[id].status='shipped';s.fulfillment[id].tracking=t;
   send(s,'shipped:'+id,s.accounts[o.retailerId].email,'shipping-confirmation',{orderId:id,tracking:t});return {status:'shipped'};});
 }
 async function orders(raw){const s=JSON.parse(await store.read()),a=auth(s,raw,'retailer');return Object.values(s.orders).filter(o=>o.retailerId===a.id).map(o=>({id:o.id,status:o.status,totalCents:o.totalCents,tracking:o.tracking,createdAt:o.createdAt}));}
 async function ownerOrders(raw){const s=JSON.parse(await store.read());auth(s,raw,'owner');return Object.values(s.orders).map(o=>({id:o.id,retailerId:o.retailerId,status:o.status,totalCents:o.totalCents,shipTo:o.shipTo,items:o.plan.lines,tracking:o.tracking}));}
 async function readOutbox(){const s=JSON.parse(await store.read());return Object.values(s.outbox).map(x=>({...x,body:open(encryptionKey,x.encrypted),encrypted:undefined}));}
 return {signup,signIn,verify,logout,profile,applicants,decide,certificate,viewCertificate,taxReview,catalog,quote,start,authorize,paid,ship,orders,ownerOrders,readOutbox};
}
module.exports={service,seal,open,address};
