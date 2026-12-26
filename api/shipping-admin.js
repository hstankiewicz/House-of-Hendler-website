'use strict';
const {createHash,createHmac,timingSafeEqual,randomBytes}=require('node:crypto');
const {stripeOrder,faireOrder}=require('../lib/shipping-order');
const {workflow}=require('../lib/shipping-workflow');
const {scan}=require('../lib/faire-readonly');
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
 return res.status(status).end('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>House of Hendler | Shipping</title><style>body{font:16px system-ui;color:#18304b;margin:0;background:#f9f7f8}main{max-width:700px;margin:24px auto;padding:24px;background:white;border:1px solid #efdce4;border-radius:16px}h1{font:32px Georgia}h2{font-size:20px}label{display:block;margin:12px 0}input:not([type=checkbox]),select{display:block;width:100%;box-sizing:border-box;padding:10px;border:1px solid #b9bfc6;border-radius:6px;font:inherit}button{background:#18304b;color:white;padding:12px 18px;border:0;border-radius:8px;font:inherit;cursor:pointer}a{color:#18304b}small{color:#5c6370}hr{border:0;border-top:1px solid #ecd9e0;margin:22px 0}fieldset{border:1px solid #edd8e2;border-radius:8px}</style></head><body><main><h1>House of Hendler</h1><h2>Shipping</h2>'+content+'</main></body></html>');
}
function hidden(n,v){return '<input type="hidden" name="'+n+'" value="'+esc(v)+'">'}
function form(action,content){return '<form method="post" action="'+PATH+'">'+hidden('action',action)+content+'</form>'}
function home(res,msg=''){
 return page(res,(msg?'<p>'+esc(msg)+'</p>':'')+'<p>Website and accepted Faire orders. Print Etsy labels in Etsy.</p>'+form('list','<button>Load recent orders</button>')+'<hr>'+form('select','<label>Order source<select name="channel"><option value="stripe-checkout">Website / Stripe checkout</option><option value="faire">Faire</option></select></label>'+field('id','Order API ID')+'<button>Open order</button>')+'<p><small>No label is purchased by loading an order or requesting a quote. Existing Pirate Ship labels must be checked before buying.</small></p>');
}
async function orderPage(res,o,flow,msg=''){
 const old=await flow.get(o),id=hidden('channel',o.channel)+hidden('id',o.orderId);
 let content='<p><b>'+esc(o.reference||o.orderId)+'</b></p><p>'+esc(o.address.name)+'<br>'+esc(o.address.street1)+' '+esc(o.address.street2)+'<br>'+esc(o.address.city)+', '+esc(o.address.state)+' '+esc(o.address.zip)+'</p><p>Customer postage: '+(o.chargedPostageCents==null?'See Faire order':money(o.chargedPostageCents))+'</p>';
 if(msg)content+='<p>'+esc(msg)+'</p>';
 if(old?.status==='purchased')content+='<h2>Label purchased</h2><p>Postage '+money(old.amountCents)+' · Tracking '+esc(old.tracking)+'</p><a rel="noopener noreferrer" href="'+esc(old.labelUrl)+'" target="_blank">Print label</a>';
 else if(old?.status==='purchase-pending')content+='<p>Purchase status uncertain. Do not buy another label.</p>'+form('recover',id+'<button>Retrieve existing label</button>');
 else if(old?.status==='quote-ready'&&Date.now()-old.quoteAt<=20*60*1000)content+='<h2>'+esc(old.carrier+' '+old.service)+' · '+money(old.amountCents)+'</h2><p>Exact quoted postage. Quote valid for 20 minutes. No purchase yet.</p>'+form('buy',id+hidden('nonce',old.nonce)+hidden('amount',old.amountCents)+'<label><input name="approve" type="checkbox" value="yes" required> I approve one label at '+money(old.amountCents)+' and confirm no other label has been purchased.</label><button>Buy label — '+money(old.amountCents)+'</button>');
 else if(old?.status==='quote-pending')content+='<p>Quote interrupted; review before restarting. No label purchased through this page.</p>';
 else {
  const sender=JSON.parse(await command(['GET','hoh:shipping:v1:sender'])||'{}');
  content+=form('quote',id+'<fieldset><legend>Return address</legend>'+field('street1','PO Box / street',sender.street1)+field('city','City',sender.city||'Philadelphia')+field('state','State',sender.state||'PA')+field('zip','ZIP',sender.zip)+'</fieldset><fieldset><legend>Measured parcel</legend>'+['length','width','height','weight'].map(n=>'<label>'+n+(n==='weight'?' (oz)':' (in)')+'<input type="number" min="0.01" step="0.01" name="'+n+'" required></label>').join('')+'</fieldset><label><input name="history" type="checkbox" value="yes" required> I checked Pirate Ship, EasyPost and the order history: no prior label or shipment exists.</label><button>Get exact postage</button>');
 }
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
  if(b.action==='list'){
   const [s,f]=await Promise.allSettled([stripe('checkout/sessions?status=complete&limit=100&created[gte]='+Math.floor(Date.now()/1000-45*86400)),scan('orders',{token:env.FAIRE_ACCESS_TOKEN,updatedAtMin:new Date(Date.now()-45*86400000).toISOString(),maxPages:3})]);
   const orders=[];
   if(s.status==='fulfilled')for(const o of s.value.data||[])if(o.payment_status==='paid'&&o.metadata?.sales_channel==='retail_website_rebuild')orders.push({channel:'stripe-checkout',id:o.id,name:o.metadata.order_reference||o.id,date:o.created*1000});
   if(f.status==='fulfilled')for(const o of f.value.records)if(o.state==='PROCESSING'&&Array.isArray(o.shipments)&&!o.shipments.length)orders.push({channel:'faire',id:o.id,name:o.display_id||o.id,date:Date.parse(o.created_at)});
   return page(res,'<p>Recent paid website and accepted Faire orders. Open an order to check its status and existing labels.</p>'+orders.sort((a,b)=>b.date-a.date).map(o=>form('select',hidden('channel',o.channel)+hidden('id',o.id)+'<p>'+esc(o.name)+' · '+esc(o.channel)+' · '+esc(new Date(o.date).toLocaleDateString('en-US',{timeZone:'America/New_York'}))+' <button>Open</button></p>')).join('')+(s.status==='rejected'||s.value?.has_more||f.status==='rejected'||!f.value?.complete?'<p>Some orders could not be loaded; use the exact order ID or review manually.</p>':'')+'<a href="'+PATH+'">Back</a>');
  }
  const o=await resolve(b.channel,b.id),flow=workflow({command,apiKey:env.EASYPOST_API_KEY});
  if(b.action==='quote'){
   if(b.history!=='yes')throw Error('history-check-required');
   const from={name:'House of Hendler',street1:String(b.street1||'').trim(),city:String(b.city||'').trim(),state:String(b.state||'').trim(),zip:String(b.zip||'').trim(),country:'US'};
   if(Object.values(from).some(x=>x.length>120)||! /^\d{5}(-\d{4})?$/.test(from.zip)||! /^[A-Z]{2}$/.test(from.state))throw Error('sender-address-review');
   await flow.prepare(o,{historyChecked:true,mappingConfirmed:true,shipments:[]},Object.fromEntries(['length','width','height','weight'].map(k=>[k,Number(b[k])])),from);
   await command(['SET','hoh:shipping:v1:sender',JSON.stringify(from)]);
  }else if(b.action==='buy'){if(b.approve!=='yes')throw Error('approval-required');await flow.buy(o,b.nonce,Number(b.amount))}
  else if(b.action==='recover')await flow.recover(o);
  else if(b.action!=='select')throw Error('unknown-action');
  return orderPage(res,o,flow);
 }catch(e){const m=/^[a-z][a-z0-9-]{2,80}$/.test(e?.message)?e.message:'request-failed';console.warn('HOH_SHIPPING '+m);return page(res,'<p>Stopped safely: '+esc(m)+'. If a purchase was attempted, reopen the same order to retrieve the existing label. Do not buy another label elsewhere.</p><a href="'+PATH+'">Back</a>',409);}
}
module.exports=handler;
