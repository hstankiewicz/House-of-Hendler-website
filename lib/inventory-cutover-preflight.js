'use strict';
// Private owner-triggered preflight. Does not change stock, orders, or live writer.
// The prepared ledger is isolated and expires if not used in a controlled cutover.
const {createHash}=require('node:crypto');
const B=require('./inventory-baseline-20261226.json');
const {rows,hashId,normalizeReceipt}=require('./etsy-inventory-map');
const {map,hashVariant,normalize}=require('./faire-inventory-map');
const {session}=require('./etsy-session');
const {list,get}=require('./etsy-readonly');
const {scan}=require('./faire-readonly');
const {mapLines}=require('./orderdesk-order-map');
const {quantityPlan}=require('./etsy-quantity-plan');
const {initial}=require('./replacement-stock-engine');
const skuToProduct={...Object.fromEntries(rows.map(r=>[r.sku,r.productId])),'HOH-CHAIR':'parlor-bamboo-chair'};
const reverse=Object.fromEntries(Object.entries(skuToProduct).map(([a,b])=>[b,a]));
const from=Date.parse(B.from);
const ns='hoh:orderdesk:136099:production';
const candidateKey='hoh:inventory:replacement:v2:candidate';
const hashRef=(c,id)=>createHash('sha256').update(c+':'+String(id||'').trim().replace(/^#/,'').toUpperCase()).digest('hex');
const sorted=o=>JSON.stringify(Object.entries(o).sort(([a],[b])=>a.localeCompare(b)));
function exact(c,ref,items){
 const counted=B.orders[hashRef(c,ref)];
 const actual={};for(const i of items){const sku=reverse[i.productId];if(!sku||!Number.isSafeInteger(i.quantity)||i.quantity<1)throw Error('line-mapping');actual[sku]=(actual[sku]||0)+i.quantity;}
 return Boolean(counted&&sorted(counted)===sorted(actual));
}
function mapped(items){return items.map(i=>{if(!skuToProduct[i.code])throw Error('sku-mapping');return {productId:skuToProduct[i.code],quantity:i.quantity};});}
async function json(url,headers,fetchImpl){
 const r=await fetchImpl(url,{headers,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error('provider-http-'+r.status);return r.json();
}
async function preflight({command,env=process.env,fetchImpl=fetch,authorize=session,now=Date.now}){
 const started=now(),report={at:new Date(started).toISOString(),trackerUnits:Object.values(B.stock).reduce((a,b)=>a+b,0),checks:{},differences:[],orderReview:[],blockers:[]},baseline=[],seen=new Set(),book={etsy:{},faire:{},pending:null};
 const stock=Object.fromEntries(Object.entries(B.stock).map(([s,n])=>[skuToProduct[s],n]));
 const diff=(channel,actual,exclude=[])=>{for(const [sku,expected] of Object.entries(B.stock)){if(exclude.includes(sku))continue;const got=actual[sku];if(got!==expected)report.differences.push({channel,sku,expected,actual:Number.isSafeInteger(got)?got:null});}};
 const orders=(channel,ref,id,items,paymentId)=>{
  if(!exact(channel,ref,items)){report.orderReview.push({channel,reference:hashRef(channel,ref).slice(0,12),reason:'not-exactly-in-tracker'});return;}
  seen.add(hashRef(channel,ref));
  baseline.push({channel:channel==='Website'?'stripe-checkout':channel==='Wholesale'?'stripe-invoice':channel.toLowerCase(),id:String(id),items,accounted:true,...(paymentId?{paymentId}:{})});
 };
 const attempt=async(name,fn)=>{try{report.checks[name]=await fn()}catch(e){const message=String(e?.message||'');report.checks[name]={ok:false,reason:/^[a-zA-Z0-9 -]{1,100}$/.test(message)?message:'provider-or-schema-failure'};report.blockers.push(name)}};
 const rev0=await command(['GET',ns+':revision']);
 const stripeKey=env.STRIPE_SECRET_KEY;
 const stripe=p=>{if(!stripeKey?.startsWith('sk_live_'))throw Error('stripe-live-unavailable');return json('https://api.stripe.com/v1/'+p,{Authorization:'Bearer '+stripeKey,'Stripe-Version':'2026-11-18.endive'},fetchImpl);};
 await Promise.all([
  attempt('orderDesk',async()=>{
   if(env.ORDERDESK_STORE_ID!=='136099'||!env.ORDERDESK_API_KEY)throw Error('orderdesk-identity-review');
   const j=await json('https://app.orderdesk.me/api/v2/inventory-items',{'ORDERDESK-STORE-ID':env.ORDERDESK_STORE_ID,'ORDERDESK-API-KEY':env.ORDERDESK_API_KEY},fetchImpl);
   if(!Array.isArray(j.inventory_items))throw Error('orderdesk-schema-review');
   const actual={};
   for(const sku of Object.keys(B.stock)){const a=j.inventory_items.filter(r=>r.code===sku);if(a.length!==1||!/^\d+$/.test(String(a[0].stock)))throw Error('orderdesk-stock-review');actual[sku]=Number(a[0].stock);}
   diff('Order Desk',actual);return {ok:true,units:Object.values(actual).reduce((a,b)=>a+b,0)};
  }),
  attempt('etsy',async()=>{
   const auth=await authorize(env,{command});
   const [ls,rs]=await Promise.all([list('listings',{credentials:auth,fetchImpl,query:{state:'active'}}),list('receipts',{credentials:auth,fetchImpl,query:{min_created:Math.floor(from/1000)}})]);
   if(!ls.complete||!rs.complete||ls.records.length>15)throw Error('etsy-pagination-review');
   const actual={};let planReady=true;
   await Promise.all(ls.records.map(async l=>{
    const inv=await get('listings/'+l.listing_id+'/inventory',{credentials:auth,fetchImpl,query:{max_variations_supported:3}});
    const id=hashId(l.listing_id),known=rows.filter(r=>r.listing===id);
    if(!known.length)throw Error('unknown-active-etsy-listing');
    const quantities={};
    for(const r of known){
     const p=inv.products?.find(p=>hashId(p.product_id)===r.product&&p.is_deleted!==true),o=p?.offerings?.filter(o=>o.is_deleted!==true);
     if(p?.sku!==r.sku||o?.length!==1||!Number.isSafeInteger(o[0].quantity)||o[0].quantity<0||Object.hasOwn(actual,r.sku))throw Error('etsy-variant-review');
     quantities[r.sku]=actual[r.sku]=o[0].quantity;
    }
    book.etsy[id]={id:String(l.listing_id),quantity:quantities};
    try{quantityPlan({listingId:l.listing_id,inventory:inv,expected:quantities,target:quantities})}catch{planReady=false;}
   }));
   diff('Etsy',actual,['HOH-CHAIR']);
   let n=0;
   for(const r of rs.records){
    if(!r.is_paid)continue;
    const parsed=normalizeReceipt(r);
    if(parsed.status!=='requires-baseline-and-payment-time'){report.orderReview.push({channel:'Etsy',reference:hashRef('Etsy',r.receipt_id).slice(0,12),reason:parsed.reason});continue;}
    orders('Etsy',r.receipt_id,r.receipt_id,parsed.items);n++;
   }
   if(!planReady)report.blockers.push('etsy-inventory-payload-review');
   return {ok:true,refreshed:auth.refreshed,variants:Object.keys(actual).length,paidOrders:n,writePayloadReady:planReady};
  }),
  attempt('faire',async()=>{
   const [products,feed]=await Promise.all([scan('products',{token:env.FAIRE_ACCESS_TOKEN,fetchImpl,maxPages:3}),scan('orders',{token:env.FAIRE_ACCESS_TOKEN,fetchImpl,maxPages:3,updatedAtMin:B.from})]);
   if(!products.complete||!feed.complete)throw Error('faire-pagination-review');
   const actual={};
   for(const p of products.records)for(const v of p.variants||[]){
    const entry=map[hashVariant(v.id)];
    if(!entry||entry[0]!==v.sku||!Number.isSafeInteger(v.available_quantity)||v.available_quantity<0||Object.hasOwn(actual,v.sku))throw Error('faire-variant-review');
    actual[v.sku]=v.available_quantity;book.faire[v.sku]=v.available_quantity;
   }
   diff('Faire',actual,['HOH-CHAIR']);
   const sample=await json('https://www.faire.com/external-api/v2/product-inventory/by-skus?skus=HOH-LAMP',{'X-FAIRE-ACCESS-TOKEN':env.FAIRE_ACCESS_TOKEN},fetchImpl);
   if(sample.inventories?.['HOH-LAMP']?.available_quantity?.quantity!==actual['HOH-LAMP'])throw Error('faire-inventory-readback-review');
   let n=0;
   for(const o of feed.records){if(Date.parse(o.created_at)<from)continue;const p=normalize(o);if(p.status!=='ready'){report.orderReview.push({channel:'Faire',reference:hashRef('Faire',o.display_id).slice(0,12),reason:p.reason});continue;}orders('Faire',o.display_id,o.id,p.items);n++;}
   return {ok:true,variants:Object.keys(actual).length,committedOrders:n,directInventoryRead:true};
  }),
  attempt('stripe',async()=>{
   const q='&limit=100&created[gte]='+Math.floor(from/1000);
   const [paid,open,invoices]=await Promise.all([stripe('checkout/sessions?status=complete'+q),stripe('checkout/sessions?status=open'+q),stripe('invoices?status=paid'+q)]);
   if([paid,open,invoices].some(x=>x.has_more||!Array.isArray(x.data)))throw Error('stripe-pagination-review');
   const relevant=paid.data.filter(o=>o.livemode===true&&o.payment_status==='paid'&&o.metadata?.sales_channel==='retail_website_rebuild');
   if(relevant.length>30)throw Error('stripe-order-budget');
   await Promise.all(relevant.map(async o=>{
    const l=await stripe('checkout/sessions/'+o.id+'/line_items?limit=100');
    if(l.has_more||!/^pi_/.test(o.payment_intent||''))throw Error('stripe-payment-identity-review');
    orders('Website',o.metadata.order_reference,o.id,mapped(mapLines(l.data,'checkout').items),o.payment_intent);
   }));
   const openOrders=open.data.filter(o=>o.metadata?.sales_channel==='retail_website_rebuild');
   if(openOrders.length)report.blockers.push('open-website-checkouts');
   // Previously reserved or separately tracked wholesale must not be deducted again.
   let invoiceCount=0;
   for(const o of invoices.data){
    if(o.metadata?.hoh_orderdesk_stock==='baseline_reserved')continue;
    if(o.metadata?.hoh_orderdesk_stock!=='new_unreserved')continue;
    const li=await stripe('invoices/'+o.id+'/lines?limit=100');
    if(li.has_more)throw Error('stripe-invoice-lines-review');
    const pay=await stripe('invoice_payments?invoice='+o.id+'&limit=10');
    const p=pay.data?.filter(x=>x.status==='paid'&&x.payment?.type==='payment_intent');
    if(pay.has_more||p?.length!==1||!/^pi_/.test(p[0].payment.payment_intent||'')){report.orderReview.push({channel:'Wholesale',reference:hashRef('Wholesale',o.number).slice(0,12),reason:'invoice-payment-identity-review'});continue;}
    orders('Wholesale',o.number,o.id,mapped(mapLines(li.data,'invoice').items),p[0].payment.payment_intent);invoiceCount++;
   }
   return {ok:true,paidOrders:relevant.length,openOrders:openOrders.length,stockInvoices:invoiceCount};
  })
 ]);
 const [holds,sessions,pending,rev1]=await Promise.all([command(['HLEN',ns+':holds']),command(['HLEN',ns+':sessions']),command(['HMGET',ns+':pending',...Object.values(skuToProduct)]),command(['GET',ns+':revision'])]);
 report.checks.oldHolds={ok:holds===0&&sessions===0&&Array.isArray(pending)&&pending.length===Object.keys(skuToProduct).length&&pending.every(x=>Number(x||0)===0)&&rev0===rev1,count:holds,sessions,revisionStable:rev0===rev1};
 if(!report.checks.oldHolds.ok)report.blockers.push('old-website-holds-or-changing-stock');
 for(const channel of ['Etsy','Faire','Website'])for(const ref of B.references[channel]||[])if(!seen.has(ref))report.orderReview.push({channel,reference:ref.slice(0,12),reason:'tracker-order-not-in-provider-read'});
 report.baselineOrders=baseline.length;
 if(report.differences.length)report.blockers.push('stock-quantities-differ');
 if(report.orderReview.length)report.blockers.push('order-history-review');
 report.candidateReady=report.blockers.length===0;
 // A candidate is diagnostic only and is never consumed by production checkout.
 if(report.candidateReady){
  const state=initial(stock,started,baseline);
  await command(['SET',candidateKey,JSON.stringify({state,book,report,expiresAt:started+10*60000}),'EX',600]);
 }
 await command(['SET',candidateKey+':report',JSON.stringify(report),'EX',86400]);
 return report;
}
module.exports={preflight,exact,candidateKey};
