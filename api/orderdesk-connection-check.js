'use strict';
// Preview-only diagnostics. Reads a single Stripe record per resource and Order Desk inventory.
// Never returns credentials, order identifiers, customer details, or raw provider responses.
const {mapLines} = require('../lib/orderdesk-order-map');
async function getJson(url,headers) {
  const r=await fetch(url,{headers,signal:AbortSignal.timeout(10000)});
  if(!r.ok) return {ok:false,status:r.status};
  return {ok:true,data:await r.json()};
}
async function stripeProbe(resource,kind,headers) {
  try {
    const list=await getJson('https://api.stripe.com/v1/'+resource+'?limit=1',headers);
    if(!list.ok) return {ok:false,status:list.status};
    if(!Array.isArray(list.data?.data)) return {ok:false,reason:'unexpected_list'};
    const item=list.data.data[0];
    if(!item) return {ok:true,sampleAvailable:false,lineItemsVerified:false};
    const path=resource+'/'+encodeURIComponent(item.id)+'/'+(kind==='checkout'?'line_items':'lines');
    const lines=await getJson('https://api.stripe.com/v1/'+path+'?limit=100',headers);
    if(!lines.ok) return {ok:false,status:lines.status,stage:'line_items'};
    if(!Array.isArray(lines.data?.data)) return {ok:false,reason:'unexpected_lines'};
    let mapped=false;
    try { if(!lines.data.has_more) {mapLines(lines.data.data,kind);mapped=true;} } catch {}
    return {ok:true,sampleAvailable:true,liveMode:item.livemode===true,lineItemsVerified:true,sampleMappingVerified:mapped};
  } catch {return {ok:false,reason:'provider_unavailable'};}
}

const crypto=require('node:crypto');
const testSku='HOH-TEST-20261218';
const testSource='HOH-CONTROLLED-TEST-20261218-01';
const testName='TEST ONLY - DO NOT FULFILL - Inventory validation';
let testStarted=false;
async function controlledTest(req,res,env) {
  if(env.VERCEL_ENV!=='preview'||env.VERCEL_GIT_COMMIT_REF!=='orderdesk-stripe-staging-20261218'||Date.now()>Date.parse('2026-12-19T01:00:00Z')||env.ORDERDESK_LIVE_WRITE==='true'||!env.ORDERDESK_API_KEY||!env.ORDERDESK_STORE_ID) return res.status(404).json({ok:false});
  const token=crypto.createHmac('sha256',env.ORDERDESK_API_KEY).update(testSource).digest('hex');
  if(req.method==='GET') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy',"default-src 'none'; form-action 'self'; frame-ancestors 'none'");
    return res.end('<!doctype html><title>Controlled Order Desk test</title><h1>Controlled Order Desk test</h1><p>Dummy item only, five units. Submit the same order twice at most. No payment or shipment.</p><form method="POST" action="?controlled-test=1"><input type="hidden" name="token" value="'+token+'"><button type="submit">Run isolated duplicate test</button></form>');
  }
  if(req.method!=='POST') return res.status(405).json({ok:false});
  const body=typeof req.body==='string'?Object.fromEntries(new URLSearchParams(req.body)):req.body;
  const supplied=body?.token;
  if(typeof supplied!=='string'||supplied.length!==64||!crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(token))||req.headers.origin!=='https://'+req.headers.host) return res.status(403).json({ok:false});
  if(testStarted) return res.status(409).json({ok:false,reason:'test_already_started'});
  testStarted=true;
  const headers={'ORDERDESK-STORE-ID':env.ORDERDESK_STORE_ID,'ORDERDESK-API-KEY':env.ORDERDESK_API_KEY,'Content-Type':'application/json'};
  const base='https://app.orderdesk.me/api/v2/';
  const result={testSku,testSource,attempts:0};
  async function stock() {
    const r=await getJson(base+'inventory-items',headers);
    if(!r.ok||!Array.isArray(r.data?.inventory_items)) throw Error('inventory read failed');
    const items=r.data.inventory_items.filter(i=>i.code===testSku && i.name===testName);
    if(items.length!==1) throw Error('isolated SKU not located');
    const val=items[0].stock;
    if(val===undefined||val===null||!Number.isSafeInteger(Number(val))) throw Error('stock unavailable');
    return Number(val);
  }
  const order={source_id:testSource,shipping:{first_name:'TEST',last_name:'DO NOT FULFILL',address1:'TEST ONLY - DO NOT SHIP',city:'Test',state:'PA',postal_code:'00000',country:'US'},email:'',order_items:[{code:testSku,name:testName,quantity:1,price:0}],shipping_total:0,tax_total:0,payment_status:'Captured',order_metadata:{hoh_test:'true'}};
  async function submit() {
    result.attempts++;
    const r=await fetch(base+'orders',{method:'POST',headers,body:JSON.stringify(order),signal:AbortSignal.timeout(15000)});
    const d=await r.json();
    return {status:r.status,accepted:r.ok,existingOrder:!!d.existing_order_id,keys:Object.keys(d).slice(0,10),message:typeof d.message==='string'?d.message.slice(0,200):undefined};
  }
  try {
    result.before=await stock();
    if(result.before!==5) return res.status(409).json({...result,ok:false,reason:'starting_stock_not_five'});
    result.first=await submit();
    result.afterFirst=await stock();
    if(!result.first.accepted||result.afterFirst!==4) return res.status(200).json({...result,ok:false,reason:'first_order_not_verified; stopped'});
    result.second=await submit();
    result.afterSecond=await stock();
    result.ok=result.second.status===400&&result.second.existingOrder&&result.afterSecond===4;
    return res.status(200).json(result);
  } catch {return res.status(200).json({...result,ok:false,reason:'test_interrupted; do not retry without checking order history'});}
}

module.exports = async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  const env=process.env;
  if(req.query?.['controlled-test']==='1') return controlledTest(req,res,env);
  if(req.method!=='GET'||env.VERCEL_ENV!=='preview'||env.VERCEL_GIT_COMMIT_REF!=='orderdesk-stripe-staging-20261218') return res.status(404).json({ok:false});
  if(!env.ORDERDESK_API_KEY||!env.ORDERDESK_STORE_ID||!env.ORDERDESK_STRIPE_READ_KEY) return res.status(503).json({ok:false,reason:'credentials_unavailable'});
  const headers={Authorization:'Bearer '+env.ORDERDESK_STRIPE_READ_KEY,'Stripe-Version':'2026-11-18.endive'};
  try {
    const [od,checkout,invoices]=await Promise.all([
      getJson('https://app.orderdesk.me/api/v2/inventory-items',{'ORDERDESK-STORE-ID':env.ORDERDESK_STORE_ID,'ORDERDESK-API-KEY':env.ORDERDESK_API_KEY}),
      stripeProbe('checkout/sessions','checkout',headers),
      stripeProbe('invoices','invoice',headers)
    ]);
    const items=Array.isArray(od.data?.inventory_items)?od.data.inventory_items:null;
    const ok=od.ok&&!!items&&checkout.ok&&invoices.ok;
    return res.status(ok?200:502).json({ok,readOnly:true,orderDesk:{ok:od.ok&&!!items,itemsReturned:items?.length??null,...(!od.ok?{status:od.status}:{})},stripe:{checkout,invoices},liveWritesEnabled:env.ORDERDESK_LIVE_WRITE==='true'});
  } catch {return res.status(502).json({ok:false,reason:'provider_unavailable'});}
};