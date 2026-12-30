'use strict';
const {randomBytes}=require('node:crypto');
const {products,check}=require('./collected-wall-preflight');
const {rows}=require('./etsy-inventory-map');
const {map}=require('./faire-inventory-map');
const {storeFor}=require('./replacement-checkout');
const {available,projection}=require('./replacement-stock-engine');
const KEY='hoh:inventory:replacement:v2:live',BOOK=KEY+':marketplaces',LOCK=BOOK+':lock',CONTROL=KEY+':control',RECEIPT=KEY+':collected-wall:receipt';
const paths=['/api/preorders/retail','/api/preorders/wholesale','/api/preorders?action=retail','/api/preorders?action=wholesale'];
async function oldClosed(fetchImpl=fetch){
 const results=await Promise.all(paths.map(path=>fetchImpl('https://hoh-preorder-test.vercel.app'+path,{redirect:'manual',signal:AbortSignal.timeout(8000)})));
 if(results.some(r=>r.status!==410))throw Error('old-preorder-endpoints-not-closed');
}
function plan(state,book,proof){
 if(!proof.verified||!book?.etsy||!book?.faire||book.pending)throw Error('marketplace-baseline-review');
 if(products.some(p=>Object.hasOwn(state.stock,p.id)))throw Error('existing-plate-stock-review');
 const next={...state,revision:state.revision+1,stock:{...state.stock}};
 const nextBook={...book,etsy:{...book.etsy},faire:{...book.faire}};
 for(const p of products){
  const e=proof.etsy.find(x=>x.productId===p.id),f=proof.faire.find(x=>x.productId===p.id),r=rows.find(x=>x.productId===p.id);
  if(!e||!f||!r||e.listing!==r.listing||e.product!==r.product||e.sku!==p.sku||e.observedQuantity!==p.qty||!e.writePayloadReady||f.sku!==p.sku||f.quantity!==p.qty||map[f.variant]?.[1]!==p.id||map[f.variant]?.[0]!==p.sku||nextBook.etsy[e.listing]||Object.hasOwn(nextBook.faire,p.sku))throw Error('plate-mapping-conflict');
  next.stock[p.id]=p.qty;
  nextBook.etsy[e.listing]={id:p.etsy,quantity:{[p.sku]:p.qty}};
  nextBook.faire[p.sku]=p.qty;
 }
 available(next);projection(next);
 return {next,nextBook};
}
async function install({command,env=process.env,fetchImpl=fetch,verify=check}){
 const store=storeFor(command,env);if(store.kind!=='live')throw Error('live-writer-required');
 const prior=await command(['GET',RECEIPT]);if(prior)return {status:'already-installed',receipt:JSON.parse(prior)};
 await oldClosed(fetchImpl);
 const proof=await verify({command,env});
 if(!proof.verified)throw Error('plate-provider-verification-failed');
 const lock=randomBytes(16).toString('hex');
 if(await command(['SET',LOCK,lock,'NX','PX',120000])!=='OK')throw Error('marketplace-writer-busy');
 try{
  const raw=await store.read(),control=await command(['GET',CONTROL]),originalBook=await command(['GET',BOOK]);
  const {next,nextBook}=plan(JSON.parse(raw),JSON.parse(originalBook),proof);
  const receipt={revision:next.revision,units:products.reduce((n,p)=>n+p.qty,0),products:products.map(p=>({sku:p.sku,quantity:p.qty})),installedAt:new Date().toISOString()};
  const script="if redis.call('GET',KEYS[1])~=ARGV[1] or redis.call('GET',KEYS[2])~=ARGV[2] or redis.call('GET',KEYS[3])~=ARGV[3] or redis.call('GET',KEYS[4])~=ARGV[4] or redis.call('EXISTS',KEYS[5])~=0 then return 0 end;redis.call('SET',KEYS[1],ARGV[5]);redis.call('SET',KEYS[2],ARGV[6]);redis.call('SET',KEYS[5],ARGV[7]);return 1";
  if(await command(['EVAL',script,5,KEY,BOOK,CONTROL,LOCK,RECEIPT,raw,originalBook,control,lock,JSON.stringify(next),JSON.stringify(nextBook),JSON.stringify(receipt)])!==1)throw Error('ledger-contention');
  return {status:'installed',receipt};
 }finally{await command(['EVAL',"if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end;return 0",1,LOCK,lock]).catch(()=>{})}
}
module.exports={plan,install,oldClosed};
