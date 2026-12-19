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
module.exports = async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  const env=process.env;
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
    if (req.query?.audit==='stock' && items && env.ORDERDESK_STORE_ID==='136099') {
      const stock = items.map(({code,stock})=>({
        sku:/^(HOH-|HH-)[A-Z0-9-]+$/.test(code)?code:null,
        units:/^-?\d+$/.test(String(stock))?Number(stock):null
      }));
      return res.status(200).json({readOnly:true,stock});
    }
    const ok=od.ok&&!!items&&checkout.ok&&invoices.ok;
    return res.status(ok?200:502).json({ok,readOnly:true,orderDesk:{ok:od.ok&&!!items,itemsReturned:items?.length??null,...(!od.ok?{status:od.status}:{})},stripe:{checkout,invoices},liveWritesEnabled:env.ORDERDESK_LIVE_WRITE==='true'});
  } catch {return res.status(502).json({ok:false,reason:'provider_unavailable'});}
};