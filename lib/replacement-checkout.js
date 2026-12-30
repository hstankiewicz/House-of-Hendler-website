'use strict';
const E=require('./replacement-stock-engine'),{mapLines}=require('./orderdesk-order-map'),{rows}=require('./etsy-inventory-map');
const skuMap=Object.fromEntries(rows.map(r=>[r.sku,r.productId]));skuMap['HOH-CHAIR']='parlor-bamboo-chair';
const limits=require('./parlor-allocation.json');
const caps=env=>{if(env.HOH_REPLACEMENT_MODE==='live'&&env.VERCEL_ENV==='production')return {};const c={...limits};delete c['parlor-bamboo-chair'];const exit=Number(env.EXIT_ZERO_WEBSITE_ALLOCATION);if(Number.isSafeInteger(exit)&&exit>0)c['exit-zero']=exit;return c};
function mode(env){return env.HOH_REPLACEMENT_MODE==='preview'&&env.VERCEL_ENV==='preview'&&env.VERCEL_GIT_COMMIT_REF==='inventory-shadow-replacement'?'test':env.HOH_REPLACEMENT_MODE==='live'&&env.VERCEL_ENV==='production'?'live':null}
function storeFor(command,env){
 const kind=mode(env);if(!kind)throw Error('replacement-disabled');
 if(kind==='live'&&(env.ORDERDESK_LIVE_WRITE==='true'||env.ORDERDESK_WEBSITE_STOCK==='true'))throw Error('competing-inventory-writer');
 const key='hoh:inventory:replacement:v2:'+kind,control=key+':control';
 const guard=async()=>{let raw=await command(['GET',control]);if(!raw&&kind==='live')raw=await require('./inventory-cutover-activate').activate(command,env);const v=JSON.parse(raw||'null');if(!v||v.enabled!==true||kind==='live'&&!E.cutover(v.gates).ready)throw Error('replacement-not-ready');return raw};
 return {kind,read:async()=>{await guard();return command(['GET',key])},cas:async(old,next)=>{
  const controlState=await guard();return (await command(['EVAL',"if redis.call('GET',KEYS[1])~=ARGV[1] or redis.call('GET',KEYS[2])~=ARGV[3] then return 0 end;redis.call('SET',KEYS[1],ARGV[2]);return 1",2,key,control,old,next,controlState]))===1;
 }};
}
function paidEvent(obj,lines,kind='test'){
 const test=kind==='test',prefix=test?'cs_test_':'cs_live_';
 if(obj?.livemode!==!test||!obj.id?.startsWith(prefix)||obj.status!=='complete'||obj.payment_status!=='paid'||obj.currency!=='usd'||obj.metadata?.sales_channel!=='retail_website_rebuild'||obj.metadata?.hoh_hold_version!=='replacement-v2'||!obj.metadata.parlor_reservation_id||!/^pi_/.test(obj.payment_intent||''))throw Error('ineligible-checkout');
 if(test&&obj.metadata.hoh_test_record!=='inventory-replacement')throw Error('unmarked-test');
 const {items}=mapLines(lines,'checkout');
 const products=items.map(i=>{if(!skuMap[i.code])throw Error('unknown-sku');return {productId:skuMap[i.code],quantity:i.quantity}});
 const amount=lines.reduce((n,i)=>n+i.amount_subtotal,0),d=obj.total_details||{};
 if(![amount,d.amount_tax,d.amount_shipping,d.amount_discount,obj.amount_total].every(n=>Number.isSafeInteger(n)&&n>=0)||amount!==obj.amount_subtotal||amount+d.amount_shipping+d.amount_tax-d.amount_discount!==obj.amount_total||products.reduce((n,i)=>n+i.quantity,0)!==Number(obj.metadata.needle_minder_count))throw Error('checkout-total-mismatch');
 return {channel:'stripe-checkout',id:obj.id,createdAtMs:obj.created*1000,confirmedPaid:true,paymentId:obj.payment_intent,holdId:obj.metadata.parlor_reservation_id,items:products};
}
function paidInvoiceEvent(obj,lines,payment){
 if(obj?.livemode!==true||obj.status!=='paid'||obj.currency!=='usd'||obj.metadata?.hoh_orderdesk_stock!=='new_unreserved'||obj.metadata?.test_record||obj.metadata?.approval_required_before_send||!/^in_/.test(obj.id||'')||!Number.isSafeInteger(obj.amount_paid)||obj.amount_paid<=0)throw Error('invoice-stock-review');
 if(payment?.status!=='paid'||payment?.payment?.type!=='payment_intent'||!/^pi_/.test(payment.payment.payment_intent||'')||payment.amount_paid!==obj.amount_paid||obj.amount_paid!==obj.total)throw Error('invoice-payment-review');
 const {items}=mapLines(lines,'invoice');
 return {channel:'stripe-invoice',id:obj.id,createdAtMs:obj.created*1000,confirmedPaid:true,newUnreserved:true,paymentId:payment.payment.payment_intent,items:items.map(i=>{if(!skuMap[i.code])throw Error('unknown-sku');return {productId:skuMap[i.code],quantity:i.quantity}})};
}
function adapter(store,env={}){
 const c=caps(env),kind=store.kind;
 const mutate=fn=>E.transact(store,fn);
 return {
  central:()=>true,
  components:items=>items.flatMap(({productId,quantity})=>(productId==='trio'?['green','blue','pink']:[productId]).map(id=>({productId:id,quantity}))),
  reserve:async(id,items)=>{let r=await mutate(s=>E.reserve(s,id,items,c));if(!['reserved','duplicate-hold'].includes(r.status))throw Object.assign(Error('Reservation failed'),{code:r.status==='out-of-stock'?'OUT_OF_STOCK':'REVIEW'});},
  attach:async(id,session)=>{if(!session.startsWith(kind==='test'?'cs_test_':'cs_live_'))throw Error('wrong-mode');const r=await mutate(s=>E.attach(s,id,session));if(!['attached','already-attached'].includes(r.status))throw Error('attach-failed');},
  release:async(id)=>{const r=await mutate(s=>E.release(s,id,{verifiedStatus:'definitive-rejection'}));if(r.status==='review')throw Error('release-review')},
  reconcile:async(secret,fetchImpl=fetch)=>{if(!secret?.startsWith(kind==='test'?'sk_test_':'sk_live_'))throw Error('wrong-mode');const s=JSON.parse(await store.read());const holds=Object.entries(s.holds).filter(([,h])=>h.session);if(holds.length>30)throw Error('too-many-holds');for(const [id,h] of holds){const r=await fetchImpl('https://api.stripe.com/v1/checkout/sessions/'+encodeURIComponent(h.session),{headers:{Authorization:'Bearer '+secret},signal:AbortSignal.timeout(5000),redirect:'error'});if(!r.ok)throw Error('hold-status-unavailable');const o=await r.json();if(o.id!==h.session||o.livemode!==(kind==='live'))throw Error('hold-status-mismatch');if(o.status==='expired')await mutate(s=>E.release(s,id,{verifiedStatus:'expired',session:h.session}));}},
  inventory:async()=>{const s=JSON.parse(await store.read()),p=E.projection(s,c);return Object.fromEntries(Object.entries(p.website).filter(([id])=>id!=='trio').map(([id,n])=>[id,{limit:Math.min(s.stock[id],c[id]??Number.MAX_SAFE_INTEGER),available:n}]));},
  paid:async(o,lines)=>mutate(s=>E.apply(s,paidEvent(o,lines,kind)))
 };
}
module.exports={mode,storeFor,adapter,paidEvent,paidInvoiceEvent,caps};
