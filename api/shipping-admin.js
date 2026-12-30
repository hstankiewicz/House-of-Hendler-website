'use strict';
const {createHash,createHmac,timingSafeEqual,randomBytes}=require('node:crypto');
const {stripeOrder,faireOrder}=require('../lib/shipping-order');
const {workflow}=require('../lib/shipping-workflow');
const {scan}=require('../lib/faire-readonly');
const {classify,prior,listStates}=require('../lib/shipping-status');
const {preflight,candidateKey}=require('../lib/inventory-cutover-preflight');
const {prepare}=require('../lib/inventory-cutover-prepare');
const HASH='b4190f81c22f896cc1c507b0ccaaee783368959e6364cfce80b86687e1ff84e9';
const PATH='/api/shipping-admin';
const hosts=new Set(['houseofhendler.com','www.houseofhendler.com','house-of-hendler-website.vercel.app']);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>'$'+(n/100).toFixed(2);
const sign=(s,env)=>createHmac('sha256',env.CRON_SECRET).update(s).digest('hex');
const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
function cookie(req,name){return (req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(name+'='))?.slice(name.length+1)}
function authenticated(req,env){
 const v=cookie(req,'hoh_shipping');
 const [exp,nonce,sig]=String(v||'').split('.');
 return /^\d{13}$/.test(exp)&&Number(exp)>Date.now()&&/^[a-f0-9]{32}$/.test(nonce||'')&&eq(sig,sign(exp+'.'+nonce,env));
}
function csrf(req,res,env,loggedIn){
 const name='hoh_shipping_pre';
 let v=loggedIn?cookie(req,'hoh_shipping'):cookie(req,name);
 if(!loggedIn){
  const [exp,nonce,sig]=String(v||'').split('.');
  if(!/^\d{13}$/.test(exp)||Number(exp)<=Date.now()||! /^[a-f0-9]{32}$/.test(nonce||'')||!eq(sig,sign('pre:'+exp+'.'+nonce,env))){
   const raw=String(Date.now()+15*60000)+'.'+randomBytes(16).toString('hex');
   v=raw+'.'+sign('pre:'+raw,env);
   res.setHeader('Set-Cookie',name+'='+v+'; Path='+PATH+'; HttpOnly; Secure; SameSite=Strict; Max-Age=900');
   if(req.method==='POST')return null;
  }
 }
 return sign('csrf:'+v,env);
}
async function command(args){
 const e=process.env,url=e.KV_REST_API_URL||e.UPSTASH_REDIS_REST_URL,token=e.KV_REST_API_TOKEN||e.UPSTASH_REDIS_REST_TOKEN;
 if(!url||!token)throw Error('storage-unavailable');
 const r=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(args),redirect:'error',signal:AbortSignal.timeout(5000)});
 const b=await r.json();if(!r.ok||b.error)throw Error('storage-unavailable');return b.result;
}
async function stripe(path){
 const secret=process.env.STRIPE_SECRET_KEY;
 if(!secret?.startsWith('sk_live_'))throw Error('stripe-live-unavailable');
 const r=await fetch('https://api.stripe.com/v1/'+path,{headers:{Authorization:'Bearer '+secret},redirect:'error',signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw Error('stripe-order-unavailable');return r.json();
}
function bodyOf(req){return typeof req.body==='string'||Buffer.isBuffer(req.body)?Object.fromEntries(new URLSearchParams(req.body.toString())):req.body||{}}
async function resolve(channel,id){
 if(channel==='stripe-checkout'){
  if(!/^cs_live_[A-Za-z0-9_]+$/.test(id))throw Error('invalid-stripe-order');
  const s=await stripe('checkout/sessions/'+encodeURIComponent(id)+'?expand[]=payment_intent.latest_charge');
  const pi=s.payment_intent,charge=pi?.latest_charge;
  if(s.id!==id||s.metadata?.sales_channel!=='retail_website_rebuild'||pi?.status!=='succeeded'||pi?.livemode!==true||!charge||charge.paid!==true||charge.refunded||charge.amount_refunded!==0||charge.disputed||charge.amount!==s.amount_total)throw Error('payment-refund-or-order-review');
  return stripeOrder({...s,payment_intent:pi.id});
 }
 if(channel==='faire'){
  if(!/^bo_[A-Za-z0-9_-]+$/.test(id))throw Error('invalid-faire-order');
  const r=await scan('orders',{token:process.env.FAIRE_ACCESS_TOKEN,updatedAtMin:new Date(Date.now()-60*86400000).toISOString(),maxPages:3});
  if(!r.complete)throw Error('faire-order-list-incomplete');
  return faireOrder(r.records.find(o=>o.id===id));
 }
 throw Error('use-native-etsy-shipping');
}
const field=(n,l,d='',type='text')=>'<label>'+l+'<input name="'+n+'" type="'+type+'" value="'+esc(d)+'" required></label>';
function page(res,content,status=200){
 res.setHeader('Content-Type','text/html; charset=utf-8');
 if(res.hohCsrf)content=content.replaceAll('<form method="post" action="'+PATH+'">','<form method="post" action="'+PATH+'">'+hidden('csrf',res.hohCsrf));
 return res.status(status).end('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>House of Hendler | Shipping</title><style>body{font:16px system-ui;color:#18304b;margin:0;background:#f9f7f8}main{max-width:700px;margin:24px auto;padding:24px;background:white;border:1px solid #efdce4;border-radius:16px}h1{font:32px Georgia}h2{font-size:20px}label{display:block;margin:12px 0}input:not([type=checkbox]),select{display:block;width:100%;box-sizing:border-box;padding:10px;border:1px solid #b9bfc6;border-radius:6px;font:inherit}button{background:#18304b;color:white;padding:12px 18px;border:0;border-radius:8px;font:inherit;cursor:pointer}a{color:#18304b}small{color:#5c6370}hr{border:0;border-top:1px solid #ecd9e0;margin:22px 0}fieldset{border:1px solid #edd8e2;border-radius:8px}.order{padding:12px 0;border-bottom:1px solid #ebedf0;display:flex;justify-content:space-between;align-items:center;gap:12px}.order form{margin:0}.state{font-size:13px;color:#506070;display:block;margin-top:3px}.count{background:#f4e4eb;color:#18304b;border-radius:20px;padding:3px 10px;font-size:14px}.section{margin-top:25px}.done{color:#28644b}.warning{color:#8b5418}</style></head><body><main><h1>House of Hendler</h1><h2>Shipping</h2>'+content+'</main></body></html>');
}
function hidden(n,v){return '<input type="hidden" name="'+n+'" value="'+esc(v)+'">'}
function form(action,content){return '<form method="post" action="'+PATH+'">'+hidden('action',action)+content+'</form>'}
function home(res,msg=''){
 return page(res,(msg?'<p>'+esc(msg)+'</p>':'')+'<p>Website and accepted Faire orders. Print Etsy labels in Etsy.</p>'+form('list','<button>Load recent orders</button>')+'<hr>'+form('select','<label>Order source<select name="channel"><option value="stripe-checkout">Website / Stripe checkout</option><option value="faire">Faire</option></select></label>'+field('id','Order API ID')+'<button>Open order</button>')+'<p><small>No label is purchased by loading an order or requesting a quote. Existing Pirate Ship labels must be checked before buying.</small></p><hr><h2>Inventory transition</h2>'+form('inventory-preflight','<button>Verify inventory cutover</button>')+'<p><small>One-time read-only comparison. Order Desk stays active.</small></p>'+form('inventory-final-prepare','<button>Prepare final inventory switch</button>')+'<p><small>Reconcile the corrected baseline once and verify Etsy and Faire can save the same stock quantity. No labels, charges, stock additions or Order Desk changes.</small></p><hr><h2>Collected Wall</h2>'+form('collected-wall-preflight','<button>Verify six plate marketplace SKUs</button>')+'<p><small>Read-only. No listing, inventory, payment or delivery changes.</small></p>'+form('collected-wall-install',field('confirmation','Type INSTALL 729 to connect six verified plate SKUs')+'<button>Install Collected Wall stock</button>')+'<p><small>Requires the old new-preorder endpoints to be closed. Original preorders remain untouched.</small></p>');
}
async function orderPage(res,o,flow,msg=''){
 const old=await flow.get(o),id=hidden('channel',o.channel)+hidden('id',o.orderId);
 let content='<p><b>'+esc(o.reference||o.orderId)+'</b></p><p>'+esc(o.address.name)+'<br>'+esc(o.address.street1)+' '+esc(o.address.street2)+'<br>'+esc(o.address.city)+', '+esc(o.address.state)+' '+esc(o.address.zip)+'</p><p>Customer postage: '+(o.chargedPostageCents==null?'See Faire order':money(o.chargedPostageCents))+'</p>';
 if(msg)content+='<p>'+esc(msg)+'</p>';
 if(prior(o)==='shipped')content+='<h2>Already shipped</h2><p>Confirmed in your existing shipping tracker. A new label is blocked.</p>';
 else if(old?.status==='external-shipped'||old?.status==='external-label')content+='<h2>'+ (old.status==='external-shipped'?'Already shipped':'Label purchased elsewhere')+'</h2><p>Tracking '+esc(old.tracking)+'</p><p>A new label is blocked.</p>'+(old.status==='external-label'?form('record-existing',id+hidden('tracking',old.tracking)+'<label><input name="confirm" type="checkbox" value="yes" required> I confirm this package was handed to the carrier.</label>'+hidden('shipped','yes')+'<button>Mark as shipped</button>'):'');
 else if(old?.status==='purchased')content+='<h2>Label purchased</h2><p>Postage '+money(old.amountCents)+' · Tracking '+esc(old.tracking)+'</p><p>Carrier status: '+esc(old.carrierStatus?.replaceAll('_',' ')||'Not checked')+'</p>'+form('track',id+'<button>Check carrier status</button>')+'<a rel="noopener noreferrer" href="'+esc(old.labelUrl)+'" target="_blank">Print label</a>';
 else if(old?.status==='purchase-pending')content+='<p>Purchase status uncertain. Do not buy another label.</p>'+form('recover',id+'<button>Retrieve existing label</button>');
 else if(old?.status==='quote-ready'&&Date.now()-old.quoteAt<=20*60*1000)content+='<h2>'+esc(old.carrier+' '+old.service)+' · '+money(old.amountCents)+'</h2><p>Exact quoted postage. Quote valid for 20 minutes. No purchase yet.</p>'+form('buy',id+hidden('nonce',old.nonce)+hidden('amount',old.amountCents)+'<label><input name="approve" type="checkbox" value="yes" required> I approve one label at '+money(old.amountCents)+' and confirm no other label has been purchased.</label><button>Buy label — '+money(old.amountCents)+'</button>');
 else if(old?.status==='quote-pending')content+='<p>Quote interrupted; review before restarting. No label purchased through this page.</p>';
 else {
  const sender=JSON.parse(await command(['GET','hoh:shipping:v1:sender'])||'{}');
  content+=form('quote',id+'<fieldset><legend>Return address</legend>'+field('street1','PO Box / street',sender.street1)+field('city','City',sender.city||'Philadelphia')+field('state','State',sender.state||'PA')+field('zip','ZIP',sender.zip)+'</fieldset><fieldset><legend>Measured parcel</legend>'+['length','width','height','weight'].map(n=>'<label>'+n+(n==='weight'?' (oz)':' (in)')+'<input type="number" min="0.01" step="0.01" name="'+n+'" required></label>').join('')+'</fieldset><label><input name="history" type="checkbox" value="yes" required> I checked Pirate Ship, EasyPost and the order history: no prior label or shipment exists.</label><button>Get exact postage</button>');
 }
 if(prior(o)!=='shipped'&&!['purchased','purchase-pending','quote-pending','external-label','external-shipped'].includes(old?.status))content+='<hr><details><summary>Already purchased a label elsewhere?</summary>'+form('record-existing',id+field('tracking','Tracking number')+'<label><input name="shipped" type="checkbox" value="yes"> Package was handed to carrier</label><label><input name="confirm" type="checkbox" value="yes" required> This tracking number belongs to this exact order.</label><button>Record existing label</button>')+'</details>';
 return page(res,content+'<hr><a href="'+PATH+'">Back to shipping</a>');
}
async function handler(req,res){
 const env=process.env,host=String(req.headers.host||'').toLowerCase();
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');
 res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
 if(env.VERCEL_ENV!=='production'||!env.CRON_SECRET||!hosts.has(host))return res.status(404).end('Not available');
 const method=req.method;
 const b=bodyOf(req);
 try{
  const loggedIn=authenticated(req,env);
  res.hohCsrf=csrf(req,res,env,loggedIn);
  // Safari can omit Origin or send null; a signed first-party form token is
  // still required for every POST. Explicit foreign origins are always rejected.
  const origin=req.headers.origin;
  if(method==='POST'&&((origin&&origin!=='null'&&origin!=='https://'+host)||!res.hohCsrf||!eq(b.csrf,res.hohCsrf)))
   return page(res,'<p>This sign-in form has expired or was opened from another site.</p><a href="'+PATH+'">Open shipping dashboard again</a>',403);
  if(!loggedIn){
   if(method==='POST'&&b.action==='login'&&typeof b.code==='string'&&b.code.length<=100&&eq(createHash('sha256').update(b.code).digest('hex'),HASH)){
    const s=String(Date.now()+8*3600000)+'.'+randomBytes(16).toString('hex');
    res.setHeader('Set-Cookie','hoh_shipping='+s+'.'+sign(s,env)+'; Path='+PATH+'; HttpOnly; Secure; SameSite=Strict; Max-Age=28800');return res.status(303).setHeader('Location',PATH).end();
   }
   return page(res,form('login',field('code','Private shipping access code','','password')+'<button>Sign in</button>'),method==='POST'?401:200);
  }
  if(method==='GET')return home(res);
  if(method!=='POST')return res.status(405).end();
  if(b.action==='collected-wall-install'){
   if(b.confirmation!=='INSTALL 729')throw Error('confirmation-required');
   const r=await require('../lib/collected-wall-install').install({command,env});
   return page(res,'<h2>Collected Wall inventory installation</h2><pre style="white-space:pre-wrap">'+esc(JSON.stringify(r,null,2))+'</pre><a href="'+PATH+'">Back</a>');
  }
  if(b.action==='collected-wall-preflight'){
   const r=await require('../lib/collected-wall-preflight').check({command,env});
   return page(res,'<h2>Collected Wall catalog verification</h2><pre style="white-space:pre-wrap">'+esc(JSON.stringify(r,null,2))+'</pre><p>No live stock or listing changes were made.</p><a href="'+PATH+'">Back</a>');
  }
  if(b.action==='inventory-final-prepare'){
   const {report:r,proof}=await prepare({command,env});
   console.info('HOH_FINAL_PREPARE '+JSON.stringify({candidateReady:r.candidateReady,baselineOrders:r.baselineOrders,trackerUnits:r.trackerUnits,differences:r.differences,orderReview:r.orderReview,blockers:r.blockers,proof}));
   const passed=r.candidateReady&&proof?.etsy==='verified'&&proof?.faire==='verified'&&!proof.error;
   return page(res,'<h2>Final inventory preparation</h2><p>Baseline: '+r.trackerUnits+' sellable units. '+r.baselineOrders+' historical orders matched without duplicate deductions.</p>'+(r.differences.length?r.differences.map(d=>'<p>'+esc(d.channel+' / '+d.sku)+': expected '+d.expected+', observed '+esc(d.actual)+'</p>').join(''):'<p>Inventory counts match.</p>')+(r.blockers.length?'<p>Needs review: '+esc(r.blockers.join(', '))+'</p>':'')+(proof?'<p>Etsy write/readback: '+esc(proof.etsy)+'</p><p>Faire write/readback: '+esc(proof.faire)+'</p>'+(proof.error?'<p>Stopped: '+esc(proof.error)+'</p>':''):'')+'<p><b>'+(passed?'Preparation passed. Order Desk remains active until the controlled handover.':'Not ready to switch; Order Desk remains active.')+'</b></p><a href="'+PATH+'">Back</a>');
  }
  if(b.action==='inventory-preflight'){
   const r=await preflight({command,env});
   console.info('HOH_CUTOVER '+JSON.stringify({candidateReady:r.candidateReady,checks:r.checks,differences:r.differences,orderReview:r.orderReview,blockers:r.blockers,baselineOrders:r.baselineOrders,trackerUnits:r.trackerUnits}));
   const details=Object.entries(r.checks).map(([name,c])=>'<p><b>'+esc(name)+'</b>: '+(c.ok?'Checked':'Needs review')+' · '+esc(Object.entries(c).filter(([k])=>k!=='ok').map(([k,v])=>k+': '+v).join(', '))+'</p>').join('');
   return page(res,'<h2>Inventory cutover check</h2><p>Tracker baseline: '+r.trackerUnits+' sellable units. Matched '+r.baselineOrders+' provider orders without deducting them again.</p>'+details+(r.differences.length?'<h2>Stock differences</h2>'+r.differences.map(d=>'<p>'+esc(d.channel+' / '+d.sku)+': expected '+d.expected+', observed '+esc(d.actual)+'</p>').join(''):'')+(r.blockers.length?'<h2>Needs review</h2><p>'+esc(r.blockers.join(', '))+'</p>':'<p>Baseline agrees. Candidate prepared for controlled switch.</p>')+'<p><b>No marketplace stock or Order Desk settings were changed.</b></p><a href="'+PATH+'">Back</a>');
  }
  if(b.action==='list'){
   const [s,f]=await Promise.allSettled([stripe('checkout/sessions?status=complete&limit=100&created[gte]='+Math.floor(Date.now()/1000-45*86400)),scan('orders',{token:env.FAIRE_ACCESS_TOKEN,updatedAtMin:new Date(Date.now()-45*86400000).toISOString(),maxPages:3})]);
   const orders=[];
   if(s.status==='fulfilled')for(const o of s.value.data||[])if(o.payment_status==='paid'&&o.metadata?.sales_channel==='retail_website_rebuild')orders.push({channel:'stripe-checkout',orderId:o.id,paymentId:typeof o.payment_intent==='string'?o.payment_intent:o.payment_intent?.id,name:o.metadata.order_reference||o.id,date:o.created*1000});
   if(f.status==='fulfilled')for(const o of f.value.records)orders.push({channel:'faire',orderId:o.id,name:o.display_id||o.id,date:Date.parse(o.created_at),state:o.state,shipments:o.shipments});
   orders.sort((a,b)=>b.date-a.date);
   const states=await listStates(command,orders),groups={awaiting:[],review:[],labeled:[],completed:[]};
   for(let i=0;i<orders.length;i++){
    const o=orders[i],c=classify(o,states[i]);
    const details='<div><b>'+esc(o.name)+'</b><span class="state">'+esc(o.channel==='faire'?'Faire':'Website')+' · '+esc(Number.isFinite(o.date)?new Date(o.date).toLocaleDateString('en-US',{timeZone:'America/New_York'}):'Unknown date')+'</span><span class="state">'+esc(c.label)+'</span></div>';
    groups[c.group].push('<div class="order">'+details+(c.open?form('select',hidden('channel',o.channel)+hidden('id',o.orderId)+'<button>Open</button>'):'')+'</div>');
   }
   const section=(k,title,empty)=>'<section class="section"><h2>'+title+' <span class="count">'+groups[k].length+'</span></h2>'+(groups[k].join('')||'<p><small>'+empty+'</small></p>')+'</section>';
   const incomplete=s.status==='rejected'||s.value?.has_more||f.status==='rejected'||!f.value?.complete;
   return page(res,'<p>Website and Faire · last 45 days. Etsy labels stay in Etsy.</p>'+form('list','<button>Refresh orders</button>')+(incomplete?'<p class="warning">Some orders could not be loaded. This is not a complete shipment list.</p>':'')+section('awaiting','Awaiting shipment','No orders awaiting shipment found.')+section('review','Needs review','No orders requiring review found.')+section('labeled','Label purchased','No labels awaiting carrier confirmation found.')+section('completed','Shipped / completed','No completed orders found.')+'<p><small>A purchased label alone does not mean a package has shipped. Older orders with no verified history are held for review.</small></p><a href="'+PATH+'">Back</a>');
  }
  const o=await resolve(b.channel,b.id),flow=workflow({command,apiKey:env.EASYPOST_API_KEY});
  if(prior(o)==='shipped'&&b.action!=='select')throw Error('existing-shipment-confirmed');
  if(b.action==='quote'){
   if(b.history!=='yes')throw Error('history-check-required');
   const from={name:'House of Hendler',street1:String(b.street1||'').trim(),city:String(b.city||'').trim(),state:String(b.state||'').trim(),zip:String(b.zip||'').trim(),country:'US'};
   if(Object.values(from).some(x=>x.length>120)||! /^\d{5}(-\d{4})?$/.test(from.zip)||! /^[A-Z]{2}$/.test(from.state))throw Error('sender-address-review');
   await flow.prepare(o,{historyChecked:true,mappingConfirmed:true,shipments:[]},Object.fromEntries(['length','width','height','weight'].map(k=>[k,Number(b[k])])),from);
   await command(['SET','hoh:shipping:v1:sender',JSON.stringify(from)]);
  }else if(b.action==='buy'){if(b.approve!=='yes')throw Error('approval-required');await flow.buy(o,b.nonce,Number(b.amount))}
  else if(b.action==='recover')await flow.recover(o);
  else if(b.action==='track')await flow.refreshTracking(o);
  else if(b.action==='record-existing'){if(b.confirm!=='yes')throw Error('confirmation-required');await flow.recordExisting(o,String(b.tracking||'').replace(/\s/g,''),b.shipped==='yes');}
  else if(b.action!=='select')throw Error('unknown-action');
  return orderPage(res,o,flow);
 }catch(e){const m=/^[a-z][a-z0-9-]{2,80}$/.test(e?.message)?e.message:'request-failed';console.warn('HOH_SHIPPING '+m);return page(res,'<p>Stopped safely: '+esc(m)+'. If a purchase was attempted, reopen the same order to retrieve the existing label. Do not buy another label elsewhere.</p><a href="'+PATH+'">Back</a>',409);}
}
module.exports=handler;
