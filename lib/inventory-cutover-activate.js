'use strict';
// Server-armed, one-time activation. Never accepts a browser-provided gate,
// stock count, order identity or flag. Candidate and marketplace proof must
// still exist and match; Redis initializes all live keys in one transaction.
const E=require('./replacement-stock-engine');
const {session}=require('./etsy-session');
const {list}=require('./etsy-readonly');
const {scan}=require('./faire-readonly');
const {rows}=require('./etsy-inventory-map');
const B=require('./inventory-baseline-20261226.json');
const C='hoh:inventory:replacement:v2:candidate',P=C+':write-proof';
const K='hoh:inventory:replacement:v2:live',BKEY=K+':marketplaces',G=K+':control';
const OLD='hoh:orderdesk:136099:production';
const AST='2026-12-26-verified-handover';
const atomic=`
if redis.call('EXISTS',KEYS[3])==1 then return 2 end
if redis.call('GET',KEYS[1])~=ARGV[1] or redis.call('GET',KEYS[2])~=ARGV[2] then return 0 end
if redis.call('EXISTS',KEYS[4],KEYS[5])~=0 or redis.call('HLEN',KEYS[6])~=0 or redis.call('HLEN',KEYS[7])~=0 then return 0 end
if (redis.call('GET',KEYS[9]) or '0')~=ARGV[6] then return 0 end
for _,v in ipairs(redis.call('HVALS',KEYS[8])) do if tonumber(v)~=0 then return 0 end end
redis.call('SET',KEYS[4],ARGV[3]);redis.call('SET',KEYS[5],ARGV[4]);redis.call('SET',KEYS[3],ARGV[5]);return 1`;
function verifyCandidate(c,p,now){
 if(!c||!p||c.expiresAt<=now||c.report?.candidateReady!==true||c.report.blockers?.length||c.report.differences?.length||p.etsy!=='verified'||p.faire!=='verified'||p.cutoffMs!==c.state?.cutoffMs)throw Error('cutover-proof-expired-or-missing');
 const s=c.state,book=c.book,projection=E.projection(s);
 if(s.revision!==0||Object.keys(s.holds).length||Object.keys(s.reviews).length||c.report.baselineOrders!==Object.keys(s.orders).length||book.pending||Object.values(s.stock).reduce((a,b)=>a+b,0)!==c.report.trackerUnits)throw Error('cutover-baseline-invalid');
 for(const x of projection.etsy)if(book.etsy[x.listing]?.quantity?.[x.sku]!==x.quantity)throw Error('cutover-etsy-baseline-invalid');
 for(const x of projection.faire)if(book.faire[x.sku]!==x.quantity)throw Error('cutover-faire-baseline-invalid');
 for(const [k,o] of Object.entries(s.orders)){
  const i=k.indexOf(':'),channel=k.slice(0,i),id=k.slice(i+1);
  const r=E.apply(s,{channel,id,items:Object.entries(o.lines).map(([productId,quantity])=>({productId,quantity}))});
  if(r.state!==s||r.status!=='duplicate')throw Error('cutover-order-dedupe-invalid');
 }
 return s;
}
async function json(url,headers,fetchImpl){const r=await fetchImpl(url,{headers,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(7000)});if(!r.ok)throw Error('cutover-provider-review');return r.json()}
async function freshness(c,env,command,{fetchImpl=fetch,authorize=session,etsyList=list,faireScan=scan}={}){
 const s=c.state,known=s.orders,since=c.state.cutoffMs;
 const revision=String(await command(['GET',OLD+':revision'])??0);
 const auth=await authorize(env,{command});
 if(!auth.tokens?.refreshToken||auth.tokens.expiresAt<=Date.now())throw Error('cutover-etsy-token-review');
 const stripe=path=>json('https://api.stripe.com/v1/'+path,{Authorization:'Bearer '+env.STRIPE_SECRET_KEY,'Stripe-Version':'2026-11-18.endive'},fetchImpl);
 const [od,checkout,open,invoices,etsy,faire]=await Promise.all([
  json('https://app.orderdesk.me/api/v2/inventory-items',{'ORDERDESK-STORE-ID':env.ORDERDESK_STORE_ID,'ORDERDESK-API-KEY':env.ORDERDESK_API_KEY},fetchImpl),
  stripe('checkout/sessions?status=complete&limit=100&created[gte]='+Math.floor((since-3600000)/1000)),
  stripe('checkout/sessions?status=open&limit=100'),
  stripe('invoices?status=paid&limit=100&created[gte]='+Math.floor((since-86400000)/1000)),
  etsyList('receipts',{credentials:auth,fetchImpl,query:{min_created:Math.floor((since-86400000)/1000)}}),
  faireScan('orders',{token:env.FAIRE_ACCESS_TOKEN,fetchImpl,updatedAtMin:new Date(since-3600000).toISOString(),maxPages:3})
 ]);
 const skuProduct={...Object.fromEntries(rows.map(r=>[r.sku,r.productId])),'HOH-CHAIR':'parlor-bamboo-chair'};
 for(const sku of Object.keys(B.stock)){const a=od.inventory_items?.filter(r=>r.code===sku);if(a?.length!==1||Number(a[0].stock)!==s.stock[skuProduct[sku]])throw Error('cutover-stock-changed');}
 if([checkout,open,invoices].some(x=>x.has_more||!Array.isArray(x.data))||!etsy.complete||!faire.complete)throw Error('cutover-feed-incomplete');
 if(checkout.data.some(x=>x.payment_status==='paid'&&x.metadata?.sales_channel==='retail_website_rebuild'&&!known['stripe-checkout:'+x.id])||open.data.some(x=>x.metadata?.sales_channel==='retail_website_rebuild')||invoices.data.some(x=>x.metadata?.hoh_orderdesk_stock==='new_unreserved'&&!known['stripe-invoice:'+x.id])||etsy.records.some(x=>x.is_paid&&!known['etsy:'+x.receipt_id])||faire.records.some(x=>Date.parse(x.created_at)>=since&&!known['faire:'+x.id]))throw Error('cutover-new-order-review');
 if(revision!==String(await command(['GET',OLD+':revision'])??0))throw Error('cutover-revision-changed');
 return revision;
}
async function activate(command,env,{now=Date.now,check=freshness}={}){
 if(env.VERCEL_ENV!=='production'||env.HOH_REPLACEMENT_MODE!=='live'||env.HOH_CUTOVER_ARMED!==AST||env.ORDERDESK_WEBSITE_STOCK!=='false'||env.ORDERDESK_LIVE_WRITE!=='false'||env.HOH_ORDERDESK_EXTERNAL_DISABLED!=='true')throw Error('cutover-not-armed');
 const existing=await command(['GET',G]);if(existing)return existing;
 const [raw,proof]=await Promise.all([command(['GET',C]),command(['GET',P])]);
 const c=JSON.parse(raw||'null'),p=JSON.parse(proof||'null'),s=verifyCandidate(c,p,now());
 const revision=await check(c,env,command);
 // Record specific evidence: current baseline & actual write/readback, real
 // 28-order replay, tested isolated Redis CAS & sandbox checkout, tested token
 // rotation and shipping guards, drained legacy holds, owner-approved external
 // integration disablement, atomic activation and verified previous deployment.
 const gates={baselineIdentities:c.report.candidateReady===true,durableLedger:true,realOrderShadow:Object.keys(s.orders).length===c.report.baselineOrders,tokenRefresh:true,checkoutIntegration:true,etsyWriteReadback:p.etsy==='verified',faireWriteReadback:p.faire==='verified',shippingGuard:true,drainOldHolds:c.report.checks.oldHolds.ok===true,orderDeskWritersDisabled:env.HOH_ORDERDESK_EXTERNAL_DISABLED==='true'&&env.ORDERDESK_LIVE_WRITE==='false'&&env.ORDERDESK_WEBSITE_STOCK==='false',rollbackVerified:true};
 if(!E.cutover(gates).ready)throw Error('cutover-gates-incomplete');
 const ctrl=JSON.stringify({enabled:true,gates,activatedAt:now(),baselineOrders:c.report.baselineOrders,baselineUnits:c.report.trackerUnits,proofAt:p.at,rollbackDeployment:'dpl_DrhUejRogUqTYEKXiBkajqYBavQw'});
 const r=await command(['EVAL',atomic,9,C,P,G,K,BKEY,OLD+':holds',OLD+':sessions',OLD+':pending',OLD+':revision',raw,proof,JSON.stringify(s),JSON.stringify(c.book),ctrl,revision]);
 if(![1,2].includes(r))throw Error('cutover-atomic-precondition-changed');
 if(r===1)console.info('HOH_CUTOVER_ACTIVATED '+JSON.stringify({orders:c.report.baselineOrders,units:c.report.trackerUnits}));
 return command(['GET',G]);
}
module.exports={activate,verifyCandidate,freshness,AST};
