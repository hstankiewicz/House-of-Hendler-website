'use strict';
// Real Stripe/EasyPost SANDBOX adapters, not loaded by the simulated review
// endpoint. Production credentials and fulfillment writes are rejected.
const crypto=require('node:crypto'),W=require('./wholesale-checkout-plan'),S=require('./wholesale-review-store');
const {planPacking}=require('./wholesale-measured-packaging');
const apiVersion='2026-12-16.endive';
const idempotency=(prefix,...parts)=>prefix+'-'+crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
function form(obj){const p=new URLSearchParams();const add=(key,value)=>{
 if(value==null)return;
 if(Array.isArray(value))return value.forEach((v,i)=>add(key+'['+i+']',v));
 if(typeof value==='object')return Object.entries(value).forEach(([k,v])=>add(key+'['+k+']',v));
 p.append(key,String(value));
 };for(const [k,v] of Object.entries(obj))add(k,v);return p;}
function packageFor(lines,profiles){
 const qty=lines.reduce((n,x)=>n+x.quantity,0);
 const profile=Array.isArray(profiles)&&profiles.filter(p=>p.verified===true&&Number.isSafeInteger(p.maxPieces)&&p.maxPieces>=qty).sort((a,b)=>a.maxPieces-b.maxPieces)[0];
 if(!profile||!['length','width','height','weight'].every(k=>Number.isFinite(profile[k])&&profile[k]>0)||profile.weight>1120||profile.length>108||profile.width>108||profile.height>108)throw Error('PACKING_PROFILE_REQUIRED');
 return Object.fromEntries(['length','width','height','weight'].map(k=>[k,profile[k]]));
}
function createSandboxAdapters({env=process.env,fetchImpl=fetch,profiles,packingMode='fixture',from,returnOrigin,clock=Date.now}={}){
 S.assertReview(env);
 if(!['fixture','owner-measured'].includes(packingMode))throw Error('INVALID_PACKING_MODE');
 const stripe=env.HOH_WHOLESALE_STRIPE_TEST_KEY;
 const ep=env.HOH_WHOLESALE_EASYPOST_TEST_KEY;
 if(!/^(?:rk|sk)_test_[A-Za-z0-9_]+$/.test(stripe||'')||!/^EZTK[A-Za-z0-9_]+$/.test(ep||''))throw Error('SANDBOX_CREDENTIALS_REQUIRED');
 if(returnOrigin!=='https://'+env.VERCEL_URL||!returnOrigin.endsWith('.vercel.app'))throw Error('PREVIEW_RETURN_ORIGIN_REQUIRED');
 const request=async(method,path,data,idKey)=>{
  const response=await fetchImpl('https://api.stripe.com/v1/'+path,{method,headers:{Authorization:'Bearer '+stripe,'Stripe-Version':apiVersion,...(method==='POST'?{'Content-Type':'application/x-www-form-urlencoded','Idempotency-Key':idKey}: {})},...(method==='POST'?{body:form(data||{})}:{}),redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error('STRIPE_SANDBOX_REQUEST_FAILED');
  const out=await response.json();if(out.livemode===true)throw Error('LIVE_STRIPE_RESPONSE_BLOCKED');return out;
 };
 const get=path=>request('GET',path);
 const post=(path,data,key)=>request('POST',path,data,key);
 const safeId=(id,prefix)=>{if(typeof id!=='string'||!id.startsWith(prefix)||!/^[A-Za-z0-9_]+$/.test(id))throw Error('WRONG_PROVIDER_ID');return id;};
 async function taxSettings(){
  const settings=await get('tax/settings');if(settings.status!=='active')throw Error('TAX_SETTINGS_REQUIRED');
  let cursor='',regs=[];
  do{let page=await get('tax/registrations?status=active&limit=100'+(cursor?'&starting_after='+encodeURIComponent(cursor):''));if(!Array.isArray(page.data))throw Error('TAX_REGISTRATION_REQUIRED');regs.push(...page.data);if(!page.has_more)break;cursor=page.data.at(-1)?.id;if(!cursor||regs.length>1000)throw Error('TAX_REGISTRATION_REQUIRED');}while(true);
  return regs;
 }
 async function customerFor({account,destination,taxDecision,requestId}){
  if(!account.email.endsWith('@example.com')||taxDecision.verified!==true)throw Error('SYNTHETIC_EMAIL_ONLY');
  const registrations=await taxSettings();
  // The Pennsylvania sandbox registration was verified in the previous QA.
  // Do not infer a real state registration or nexus from this test.
  if(destination.state==='PA'&&!registrations.some(x=>x.country==='US'&&x.country_options?.us?.state==='PA'))throw Error('TAX_REGISTRATION_REQUIRED');
  const customer=await post('customers',{name:account.business,email:account.email,shipping:{name:account.name,address:destination},tax_exempt:taxDecision.treatment==='exempt'?'exempt':'none',metadata:{hoh_test_record:'wholesale-review'}},idempotency('ws-test-customer',account.id,requestId,taxDecision.treatment,W.addressKey(destination)));
  if(customer.livemode!==false||customer.tax_exempt!==(taxDecision.treatment==='exempt'?'exempt':'none'))throw Error('TAX_CUSTOMER_MISMATCH');
  return safeId(customer.id,'cus_');
 }
 async function shippingQuote({lines,dest}){
  const packing=packingMode==='owner-measured'?planPacking(lines):{kind:'fixture',parcel:packageFor(lines,profiles),services:['GroundAdvantage','Priority']};
  if(packing.kind==='manual')throw Object.assign(Error('MANUAL_PACKING_QUOTE_REQUIRED'),{reason:packing.reason});
  const parcel=packing.parcel,to={name:'Wholesale Sandbox Test',street1:dest.line1,street2:dest.line2||undefined,city:dest.city,state:dest.state,zip:dest.postal_code,country:'US'};
  if(!from?.street1||!from?.city||!from?.state||!from?.zip||from.country!=='US')throw Error('SENDER_ADDRESS_REQUIRED');
  const r=await fetchImpl('https://api.easypost.com/v2/shipments',{method:'POST',headers:{Authorization:'Basic '+Buffer.from(ep+':').toString('base64'),'Content-Type':'application/json'},body:JSON.stringify({shipment:{from_address:from,to_address:to,parcel}}),redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!r.ok)throw Error('EASYPOST_TEST_QUOTE_FAILED');const obj=await r.json();
  if(obj.mode!=='test'||!Array.isArray(obj.rates)||!/^shp_[A-Za-z0-9]+$/.test(obj.id)||obj.postage_label||obj.tracking_code)throw Error('NOT_A_TEST_QUOTE');
  const rate=obj.rates.filter(x=>x.mode==='test'&&x.carrier==='USPS'&&packing.services.includes(x.service)&&x.currency==='USD'&&Number(x.rate)>0).sort((a,b)=>Number(a.rate)-Number(b.rate))[0];
  if(!rate)throw Error('USPS_TEST_RATE_REQUIRED');
  return {kind:'review',id:obj.id,parcel,packing,amountCents:Math.round(Number(rate.rate)*100),service:rate.service,rateId:rate.id};
 }
 async function createCheckout(order){
  const plan=order.plan,params=W.checkoutParams(plan,{mode:'test',successUrl:returnOrigin+'/wholesale-qa.html',cancelUrl:returnOrigin+'/wholesale-qa.html'});
  params.payment_intent_data={capture_method:'manual',metadata:params.metadata};
  params.expires_at=Math.floor(clock()/1000)+1800; // Stripe Checkout minimum 30 minutes; quote expiry is enforced again before capture.
  const sess=await post('checkout/sessions',params,idempotency('ws-test-checkout',plan.holdId,plan.planHash));
  if(sess.livemode!==false||sess.customer!==plan.customerId||sess.metadata?.hoh_wholesale_plan!==plan.planHash)throw Error('CHECKOUT_MISMATCH');
  safeId(sess.id,'cs_test_');return sess;
 }
 async function readCheckout(sessionId){
  safeId(sessionId,'cs_test_');const path='checkout/sessions/'+sessionId,session=await get(path);if(session.id!==sessionId||session.livemode!==false)throw Error('PAYMENT_MODE_MISMATCH');
  let lines=[],cursor='';
  do{const page=await get(path+'/line_items?limit=100'+(cursor?'&starting_after='+encodeURIComponent(cursor):''));if(!Array.isArray(page.data))throw Error('LINE_ITEMS_REQUIRED');lines.push(...page.data);if(!page.has_more)break;cursor=page.data.at(-1)?.id;if(!cursor||lines.length>=1000)throw Error('LINES_INCOMPLETE');}while(true);
  const intent=session.payment_intent?await get('payment_intents/'+safeId(session.payment_intent,'pi_')):null;
  return {session,lines,intent};
 }
 async function capture(sessionId,expectedAmount){
  const {session,intent}=await readCheckout(sessionId);
  if(session.status!=='complete'||intent?.livemode!==false||intent.id!==session.payment_intent||intent.amount!==expectedAmount||session.amount_total!==expectedAmount||intent.currency!=='usd')throw Error('CAPTURE_MISMATCH');
  if(intent.status==='succeeded')return {status:'already-captured'};
  if(intent.status!=='requires_capture'||intent.amount_capturable!==expectedAmount)throw Error('CAPTURE_NOT_AUTHORIZED');
  const out=await post('payment_intents/'+intent.id+'/capture',{amount_to_capture:expectedAmount},idempotency('ws-test-capture',sessionId,expectedAmount));
  if(out.status!=='succeeded'||out.amount_received!==expectedAmount||out.livemode!==false)throw Error('CAPTURE_REVIEW_REQUIRED');
  return {status:'captured'};
 }
 async function cancelAuthorization(sessionId){
  const {session,intent}=await readCheckout(sessionId);
  if(intent?.livemode!==false||intent.id!==session.payment_intent||intent.status!=='requires_capture'||intent.amount_received!==0)throw Error('CANCEL_NOT_AUTHORIZED');
  const out=await post('payment_intents/'+intent.id+'/cancel',{},idempotency('ws-test-cancel',sessionId));
  if(out.status!=='canceled'||out.amount_received!==0||out.livemode!==false)throw Error('CANCEL_REVIEW_REQUIRED');
  return {status:'canceled'};
 }
 return {kind:'review',shippingQuote,customerFor,createCheckout,readCheckout,capture,cancelAuthorization,taxSettings};
}
module.exports={createSandboxAdapters,packageFor,form};
