'use strict';
// Staged only. No customer-facing checkout changes.
// Enable only after a read-only connection check & controlled inventory test.
const crypto = require('node:crypto');
const {mapLines, sourceId, eligibility} = require('../lib/orderdesk-order-map');
const config = {api:{bodyParser:false}};
const eventTypes = {
  'checkout.session.completed':'checkout',
  'checkout.session.async_payment_succeeded':'checkout',
  'invoice.paid':'invoice'
};
function verify(raw, header, secret, now = Math.floor(Date.now()/1000)) {
  if (!secret || typeof header !== 'string') return false;
  const parts = header.split(',').map(x=>x.split('='));
  const timestamps = parts.filter(x=>x[0]==='t');
  if (timestamps.length!==1 || !/^\d+$/.test(timestamps[0][1])) return false;
  const time = Number(timestamps[0][1]);
  if (!Number.isSafeInteger(time) || Math.abs(now-time)>300) return false;
  const h = crypto.createHmac('sha256',secret).update(String(time)+'.').update(raw).digest();
  return parts.filter(x=>x[0]==='v1' && /^[a-f0-9]{64}$/i.test(x[1])).some(x=>crypto.timingSafeEqual(h,Buffer.from(x[1],'hex')));
}
async function rawBody(req) {
  // Vercel's lazy body getter parses JSON. Read the original bytes first.
  if (typeof req[Symbol.asyncIterator] !== 'function') {
    if (Buffer.isBuffer(req.body)) return req.body;
    throw new Error('Raw body unavailable');
  }
  if (req.readableEnded) throw new Error('Request stream already consumed');
  let size=0; const chunks=[];
  for await (const chunk of req) {
    const b=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    size+=b.length; if(size>1024*1024) throw new Error('Payload too large');
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}
async function stripeGet(path, key) {
  const response=await fetch('https://api.stripe.com/v1/'+path,{headers:{Authorization:'Bearer '+key,'Stripe-Version':'2026-11-18.endive'},signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw new Error('Stripe read failed');
  return response.json();
}
async function readLines(base,key) {
  const lines=[]; let cursor='';
  do {
    const params=new URLSearchParams({limit:'100'});
    if(cursor) params.set('starting_after',cursor);
    const page=await stripeGet(base+'?'+params,key);
    if(!Array.isArray(page.data)) throw new Error('Missing items');
    lines.push(...page.data);
    if(!page.has_more) break;
    cursor=page.data.at(-1)?.id;
    if(!cursor||lines.length>=1000) throw new Error('Pagination limit');
  } while(true);
  return lines;
}
function address(person,nameOverride) {
  const a=person?.address;
  const name=String(nameOverride||person?.name||'').trim();
  if(!a || !name || !a.line1 || !a.city || !a.postal_code || !a.country) throw new Error('Shipping address needs review');
  const words=name.split(/\s+/);
  return {first_name:words.shift(),last_name:words.join(' '),address1:a.line1,address2:a.line2||'',city:a.city,state:a.state||'',postal_code:a.postal_code,country:a.country,phone:person.phone||''};
}
function buildOrder(type,obj,lines) {
  if(obj.currency!=='usd') throw new Error('Currency needs review');
  const {items,shippingCents}=mapLines(lines,type);
  let shipping, email, tax, ship, discount;
  if(type==='checkout') {
    shipping=address(obj.collected_information?.shipping_details || obj.shipping_details);
    email=obj.customer_details?.email;
    tax=obj.total_details?.amount_tax||0; ship=obj.total_details?.amount_shipping||0; discount=obj.total_details?.amount_discount||0;
    if(items.reduce((n,i)=>n+i.quantity,0)!==Number(obj.metadata?.needle_minder_count)) throw new Error('Quantity mismatch');
  } else {
    shipping=address(obj.customer_shipping||obj.shipping_details);
    email=obj.customer_email;
    tax=(obj.total_taxes||[]).reduce((n,t)=>n+t.amount,0);
    ship=shippingCents+(obj.amount_shipping||0);
    discount=(obj.total_discount_amounts||[]).reduce((n,d)=>n+d.amount,0);
  }
  if(discount) throw new Error('Discounted order needs review');
  const calculated=Math.round(items.reduce((n,i)=>n+i.price*i.quantity,0)*100)+tax+ship;
  if(calculated!==(type==='checkout'?obj.amount_total:obj.total)) throw new Error('Payment amount mismatch');
  return {source_id:sourceId(type,obj.id),shipping,email:email||'',order_items:items,shipping_total:ship/100,tax_total:tax/100,payment_status:'Captured',order_metadata:{hoh_stripe_source:type,hoh_stripe_id:obj.id,hoh_order_reference:obj.metadata?.order_reference||obj.number||''}};
}
async function submit(order,env) {
  const response=await fetch('https://app.orderdesk.me/api/v2/orders',{method:'POST',headers:{'ORDERDESK-STORE-ID':env.ORDERDESK_STORE_ID,'ORDERDESK-API-KEY':env.ORDERDESK_API_KEY,'Content-Type':'application/json'},body:JSON.stringify(order),signal:AbortSignal.timeout(15000)});
  const data=await response.json();
  if(response.ok) return 'submitted';
  // Only the documented explicit duplicate response can be treated as success.
  if(response.status===400 && data.existing_order_id) return 'duplicate';
  throw new Error('Order Desk submission failed');
}
async function handler(req,res) {
  const env=process.env;
  const finish=(status,body)=>{res.status(status).setHeader('Content-Type','application/json');return res.end(JSON.stringify(body));};
  if(req.method!=='POST') return finish(405,{error:'Method not allowed'});
  if(!env.ORDERDESK_STRIPE_SIGNING_SECRET || !env.ORDERDESK_STRIPE_READ_KEY || !env.ORDERDESK_CUTOFF_UNIX) return finish(503,{error:'Not configured'});
  try {
    const raw=await rawBody(req);
    if(!verify(raw,req.headers['stripe-signature'],env.ORDERDESK_STRIPE_SIGNING_SECRET)) return finish(400,{error:'Invalid signature'});
    const event=JSON.parse(raw.toString('utf8'));
    const type=eventTypes[event.type];
    if(!type||event.livemode!==true) return finish(200,{status:'ignored'});
    const id=event.data?.object?.id;
    if(typeof id!=='string'||!(/^(cs_live_|in_)[A-Za-z0-9_]+$/.test(id))) return finish(400,{error:'Invalid ID'});
    const base=(type==='checkout'?'checkout/sessions/':'invoices/')+encodeURIComponent(id);
    const obj=await stripeGet(base,env.ORDERDESK_STRIPE_READ_KEY);
    if(obj.id!==id)throw new Error('Stripe object mismatch');
    if(type==='invoice' && obj.metadata?.hoh_orderdesk_stock==='baseline_reserved')return finish(200,{status:'already_reserved'});
    const state=eligibility(type,obj,Number(env.ORDERDESK_CUTOFF_UNIX));
    // Review cases remain retryable until a human deals with them; never silently mark synced.
    if(state!=='eligible') return finish(state==='not_paid'||state==='not_live'?200:409,{status:state});
    const lines=await readLines(base+(type==='checkout'?'/line_items':'/lines'),env.ORDERDESK_STRIPE_READ_KEY);
    if(type==='checkout' && obj.metadata?.hoh_hold_version==='replacement-v2'){
      const ledger=require('../lib/parlor-inventory');
      if(ledger.replacementMode!=='live')return finish(503,{status:'replacement-not-active'});
      const result=await ledger.paid(obj,lines);
      if(['applied','duplicate'].includes(result.status)) {await require('../lib/replacement-marketplaces').ingestFaire(ledger.command,env,{syncAfter:false});await require('../lib/replacement-marketplaces').sync(ledger.command,env);}
      return finish(['applied','duplicate'].includes(result.status)?200:409,{status:result.status});
    }
    if(type==='invoice'&&env.HOH_REPLACEMENT_MODE==='live'){
      const ledger=require('../lib/parlor-inventory'),R=require('../lib/replacement-checkout'),E=require('../lib/replacement-stock-engine');
      if(ledger.replacementMode!=='live')return finish(503,{status:'replacement-not-active'});
      const page=await stripeGet('invoice_payments?invoice='+encodeURIComponent(id)+'&limit=10',env.ORDERDESK_STRIPE_READ_KEY);
      const paid=page.data?.filter(p=>p.status==='paid'&&p.payment?.type==='payment_intent');
      if(page.has_more||paid?.length!==1)return finish(409,{status:'invoice-payment-review'});
      const event=R.paidInvoiceEvent(obj,lines,paid[0]),result=await E.transact(R.storeFor(ledger.command,env),s=>E.apply(s,event));
      if(['applied','duplicate'].includes(result.status)){await require('../lib/replacement-marketplaces').ingestFaire(ledger.command,env,{syncAfter:false});await require('../lib/replacement-marketplaces').sync(ledger.command,env);}
      return finish(['applied','duplicate'].includes(result.status)?200:409,{status:result.status});
    }
    const order=buildOrder(type,obj,lines);
    // Default mode is dry-run, and cannot create an Order Desk record.
    if(env.ORDERDESK_LIVE_WRITE!=='true') return finish(200,{status:'dry_run',source_id:order.source_id,items:order.order_items.map(i=>({code:i.code,quantity:i.quantity}))});
    if(!env.ORDERDESK_STORE_ID||!env.ORDERDESK_API_KEY) return finish(503,{error:'Order Desk not configured'});
    const legacyControl=await require('../lib/parlor-inventory').command(['GET','hoh:inventory:replacement:v2:live:control']);
    if(legacyControl)return finish(503,{status:'old-writer-disabled'});
    const result=await submit(order,env);
    if(type==='checkout' && obj.metadata?.hoh_hold_version==='central-v1'){
      const ledger=require('../lib/parlor-inventory');
      if(!ledger.central()||!obj.metadata.parlor_reservation_id)throw new Error('Hold requires reconciliation');
      await ledger.clearHold(obj.metadata.parlor_reservation_id,id);
    }
    return finish(200,{status:result,source_id:order.source_id});
  } catch {
    // Do not log request bodies, credentials, customer information, or provider payloads.
    console.error('Order Desk event processing failed; retry or inspect in Stripe');
    return finish(503,{error:'Order processing failed; retry required'});
  }
}
module.exports=handler;
module.exports.config=config;
module.exports.verify=verify;
module.exports.buildOrder=buildOrder;
