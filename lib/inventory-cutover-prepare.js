'use strict';
// Owner-authenticated final preparation. No label purchase, no live ledger
// activation, no Order Desk changes; marketplace probes are same-quantity only.
const {preflight,candidateKey}=require('./inventory-cutover-preflight');
const {etsyUpdate,faireUpdate}=require('./marketplace-inventory');
const {session}=require('./etsy-session');
const {rows}=require('./etsy-inventory-map');
const {randomBytes}=require('node:crypto');
const proofKey=candidateKey+':write-proof';
const revisionKey='hoh:orderdesk:136099:production:revision';
const sku='HOH-EXIT-ZERO';
async function prepare({command,env=process.env,check=preflight,authorize=session,etsy=etsyUpdate,faire=faireUpdate,now=Date.now}){
 const lock=candidateKey+':prepare-lock', nonce=randomBytes(16).toString('hex');
 if(await command(['SET',lock,nonce,'NX','PX',120000])!=='OK')throw Error('preparation-in-progress');
 try{
  await command(['DEL',proofKey]);
  const revision=await command(['GET',revisionKey]);
  const report=await check({command,env,now});
  if(!report.candidateReady)return {report,proof:null};
  const raw=await command(['GET',candidateKey]),c=JSON.parse(raw||'null');
  if(!c||c.expiresAt<=now()||!c.report?.candidateReady)throw Error('candidate-expired');
  const hash=rows.find(r=>r.sku===sku).listing, listing=c.book.etsy[hash],quantity=c.book.faire[sku];
  // Single active, positive-stock, single-variant listing only. No changes
  // to offers/prices/processing, quantities, listing state or order status.
  if(!listing||Object.keys(listing.quantity).length!==1||listing.quantity[sku]!==quantity||!Number.isSafeInteger(quantity)||quantity<10)throw Error('probe-stock-review');
  const allowWrite=async()=>await command(['GET',lock])===nonce&&await command(['GET',candidateKey])===raw&&await command(['GET',revisionKey])===revision&&c.expiresAt>now();
  const proof={etsy:'not-run',faire:'not-run',at:new Date(now()).toISOString()};
  try{
   const credentials=await authorize(env,{command});
   proof.etsy=await etsy({listingId:listing.id,expected:listing.quantity,target:listing.quantity,credentials,allowWrite,verifySame:true});
   proof.faire=await faire({sku,expected:quantity,target:quantity,token:env.FAIRE_ACCESS_TOKEN,allowWrite,verifySame:true});
   if(!await allowWrite())throw Error('inventory-changed-during-probe');
   if(proof.etsy!=='verified'||proof.faire!=='verified')throw Error('write-not-verified');
   await command(['SET',proofKey,JSON.stringify({...proof,cutoffMs:c.state.cutoffMs}),'EX',Math.max(1,Math.floor((c.expiresAt-now())/1000))]);
  }catch(e){proof.error=/^[a-z0-9-]{3,80}$/.test(e?.message||'')?e.message:'provider-write-review';}
  return {report,proof};
 }finally{await command(['EVAL',"if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end;return 0",1,lock,nonce]).catch(()=>{})}
}
module.exports={prepare,proofKey};
