'use strict';
// Live writer uses a verified durable baseline and a one-writer control record.
// Uncertain external responses leave a durable pending marker for manual recovery.
const {randomBytes}=require('node:crypto');
const {storeFor,caps}=require('./replacement-checkout');
const {projection,transact,apply}=require('./replacement-stock-engine');
const {etsyUpdate,faireUpdate}=require('./marketplace-inventory');
const {hashId,normalizeReceipt}=require('./etsy-inventory-map');
const {list}=require('./etsy-readonly');
const {session}=require('./etsy-session');
const {scan}=require('./faire-readonly');
const {normalize}=require('./faire-inventory-map');
const KEY='hoh:inventory:replacement:v2:live:marketplaces',LOCK=KEY+':lock';
async function sync(command,env=process.env){
 const store=storeFor(command,env);
 if(store.kind!=='live')throw Error('live-writer-required');
 const lock=randomBytes(16).toString('hex');
 if(await command(['SET',LOCK,lock,'NX','PX',120000])!=='OK')throw Error('marketplace-writer-busy');
 try{
  const state=JSON.parse(await store.read()),targets=projection({...state,holds:{}},caps(env));
  const raw=await command(['GET',KEY]);let book=JSON.parse(raw||'null');
  if(!book||!book.etsy||!book.faire||book.pending)throw Error('marketplace-baseline-or-pending-review');
  const persist=async next=>{const old=JSON.stringify(book),value=JSON.stringify(next);if(await command(['EVAL',"if redis.call('GET',KEYS[1])~=ARGV[1] or redis.call('GET',KEYS[2])~=ARGV[2] then return 0 end;redis.call('SET',KEYS[1],ARGV[3]);return 1",2,KEY,LOCK,old,lock,value])!==1)throw Error('marketplace-book-conflict');book=next};
  const allowWrite=async()=>await command(['GET',LOCK])===lock&&JSON.parse(await store.read()).revision===state.revision;
  const groups=targets.etsy.reduce((a,x)=>{(a[x.listing]||=[]).push(x);return a;},{});
  let auth;
  for(const [hash,group] of Object.entries(groups)){
   // Heather paused every Collected Wall listing on Etsy on Jan 1, 2027.
   // Keep the shared ledger, order intake, website and Faire projections intact.
   // Never send an Etsy inventory PUT (or advance its write-book) for these listings
   // until an explicit, verified decision to resume Etsy sales.
   if(group.some(x=>x.sku.startsWith('HOH-CW-')))continue;
   const entry=book.etsy[hash];if(!entry||hashId(entry.id)!==hash)throw Error('etsy-baseline-review');
   const target=Object.fromEntries(group.map(x=>[x.sku,x.quantity]));
   if(Object.entries(target).every(([k,n])=>entry.quantity[k]===n))continue;
   if(!await allowWrite())throw Error('ledger-revision-changed');
   auth||=await session(env,{command});
   await persist({...book,pending:{channel:'etsy',hash,target,revision:state.revision}});
   await etsyUpdate({listingId:entry.id,expected:entry.quantity,target,credentials:auth,allowWrite});
   await persist({...book,pending:null,etsy:{...book.etsy,[hash]:{id:entry.id,quantity:target}}});
  }
  for(const shared of targets.faire){
   // Keep the last Blonde Tortoise organizer for retail (Etsy/website) only.
   const item=shared.sku==='HH-TO-BT'&&shared.quantity===1?{...shared,quantity:0}:shared;
   const expected=book.faire[item.sku];if(expected===item.quantity)continue;
   if(!await allowWrite())throw Error('ledger-revision-changed');
   await persist({...book,pending:{channel:'faire',sku:item.sku,target:item.quantity,revision:state.revision}});
   await faireUpdate({sku:item.sku,expected,target:item.quantity,token:env.FAIRE_ACCESS_TOKEN,allowWrite});
   await persist({...book,pending:null,faire:{...book.faire,[item.sku]:item.quantity}});
  }
  return {revision:state.revision,status:'verified'};
 }finally{await command(['EVAL',"if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end;return 0",1,LOCK,lock]).catch(()=>{})}
}
async function ingestFaire(command,env=process.env,{syncAfter=true}={}){
 const store=storeFor(command,env);if(store.kind!=='live')throw Error('live-writer-required');
 const s=JSON.parse(await store.read());
 // Overlap ensures late commits are not lost; never advance an incomplete scan.
 const last=Number(await command(['GET',KEY+':faire-watermark']))||s.cutoffMs;
 const started=Date.now();
 const feed=await scan('orders',{token:env.FAIRE_ACCESS_TOKEN,updatedAtMin:new Date(Math.max(1,last-86400000)).toISOString(),maxPages:3});
 if(!feed.complete)throw Error('faire-pagination-review');
 for(const o of feed.records){
  const n=normalize(o);
  if(n.status!=='ready'){if(s.orders['faire:'+o.id])await transact(store,ledger=>apply(ledger,{channel:'faire',id:o.id,cancelled:true}));continue}
  if(n.committedAtMs<=s.cutoffMs&&!s.orders['faire:'+n.orderId])continue;
  const r=await transact(store,ledger=>apply(ledger,{channel:'faire',id:n.orderId,items:n.items,createdAtMs:n.committedAtMs,confirmedCommitment:true}));
  if(r.status==='review')throw Error('faire-order-review');
 }
 const result=syncAfter?await sync(command,env):{status:'ingested'};
 await command(['SET',KEY+':faire-watermark',String(started)]);
 return result;
}
async function ingestEtsy(command,env=process.env){
 const store=storeFor(command,env);
 if(store.kind!=='live')throw Error('live-writer-required');
 const baseline=JSON.parse(await store.read()),auth=await session(env,{command});
 const last=Number(await command(['GET',KEY+':etsy-watermark']))||baseline.cutoffMs;
 const started=Date.now();
 const feed=await list('receipts',{credentials:auth,query:{min_created:Math.floor(Math.max(1,last-14*86400000)/1000)}});
 if(!feed.complete)throw Error('etsy-pagination-review');
 for(const r of feed.records){
  const id=String(r.receipt_id),createdAtMs=r.create_timestamp*1000;
  if(String(r.status||'').toLowerCase()==='canceled'){
   if(baseline.orders['etsy:'+id])await transact(store,s=>apply(s,{channel:'etsy',id,cancelled:true}));
   continue;
  }
  if(!r.is_paid)continue;
  const p=normalizeReceipt(r);
  if(p.status!=='requires-baseline-and-payment-time')throw Error('etsy-order-review');
  if(createdAtMs<=baseline.cutoffMs&&!baseline.orders['etsy:'+id])throw Error('etsy-prebaseline-paid-review');
  const n=await transact(store,s=>apply(s,{channel:'etsy',id,createdAtMs,confirmedPaid:true,items:p.items}));
  if(n.status==='review')throw Error('etsy-order-review');
 }
 await command(['SET',KEY+':etsy-watermark',String(started)]);
}
async function reconcileAll(command,env=process.env){
 // Source events remain idempotent. If one fails, the next run replays overlapping windows.
 await ingestEtsy(command,env);
 await ingestFaire(command,env,{syncAfter:false});
 return sync(command,env);
}
module.exports={sync,ingestFaire,ingestEtsy,reconcileAll};
