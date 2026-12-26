'use strict';
// Temporary production-only, one-shot targeted read probe. No inventory or
// order writes; token renewal is encrypted and serialized. Private logs contain no customer data.
// Public response contains no shop data. Hard expiration prevents reuse.
const {get,receiptSummary,listingSummary}=require('../lib/etsy-readonly');
const {session}=require('../lib/etsy-session');
const {createHash,timingSafeEqual}=require('node:crypto');
const CODE_HASH='bf0e7723e203171d41f6405e782f70ea2591757fcd8102801f5d09d294f9f39f';
const DEADLINE=1798296975745; // one-time verification window
const ORIGIN='https://house-of-hendler-website.vercel.app';
const LOCK='hoh:etsy:readonly-probe:v1:20261226';

async function redis(args,env=process.env,fetchImpl=fetch){
 const url=env.KV_REST_API_URL||env.UPSTASH_REDIS_REST_URL;
 const token=env.KV_REST_API_TOKEN||env.UPSTASH_REDIS_REST_TOKEN;
 if(!url||!token)throw Error('storage-unavailable');
 const r=await fetchImpl(url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(args),signal:AbortSignal.timeout(5000),redirect:'error'});
 const b=await r.json();if(!r.ok||b.error)throw Error('storage-unavailable');return b.result;
}
function validCode(body){
 const code=typeof body==='string'||Buffer.isBuffer(body)?new URLSearchParams(body.toString()).get('probe_code'):body?.probe_code;
 if(typeof code!=='string'||! /^[a-f0-9]{48}$/.test(code))return false;
 return timingSafeEqual(createHash('sha256').update(code).digest(),Buffer.from(CODE_HASH,'hex'));
}
function permitted(env,now=Date.now()){return env.VERCEL_ENV==='production'&&now<DEADLINE&&Boolean(env.ETSY_API_KEY&&env.ETSY_SHARED_SECRET&&env.ETSY_TOKEN_ENCRYPTION_KEY);}
async function readTarget(credentials,id){
 if(!/^[1-9][0-9]{0,19}$/.test(String(id)))throw Error('invalid-receipt');
 const receipt=await get('shops/'+credentials.tokens.shopId+'/receipts/'+id,{credentials});
 if(String(receipt.receipt_id)!==String(id))throw Error('receipt-mismatch');
 const summary=receiptSummary(receipt);
 const listings=[];
 for(const listingId of new Set(receipt.transactions.map(t=>t.listing_id))){
  const inv=await get('listings/'+listingId+'/inventory',{credentials,query:{max_variations_supported:3}});
  listings.push(listingSummary({listing_id:listingId,quantity:0},inv));
 }
 return {receipt:summary,listings:listings.map(({listing,products})=>({listing,products}))};
}
async function run(env,{command=(a)=>redis(a,env),authorize=session,read=readTarget,now=Date.now(),id}={}){
 if(!permitted(env,now)||!/^[1-9][0-9]{0,19}$/.test(String(id)))return {state:'unavailable'};
 if(await command(['SET',LOCK,'1','NX','EX',7200])!=='OK')return {state:'already-run'};
 try{
  const credentials=await authorize(env,{command});
  const result=await read(credentials,id);
  console.info('HOH_ETSY_TARGET_PROBE '+JSON.stringify({ok:true,refreshed:credentials.refreshed,...result}));
  return {state:'finished'};
 }catch(e){const error=/^(etsy-http-[0-9]{3}|etsy-refresh-[a-z-]+|etsy-session-unavailable|invalid-[a-z-]+|receipt-mismatch)$/.test(e?.message)?e.message:'probe-failed';console.warn('HOH_ETSY_TARGET_PROBE '+JSON.stringify({ok:false,error}));return {state:'finished'};}
}
async function handler(req,res){
 res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('Content-Security-Policy',"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
 if(!permitted(process.env))return res.status(404).end('Not available');
 if(req.method==='GET'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.status(200).end('<!doctype html><html><title>House of Hendler inventory test</title><body><h1>Read-only Etsy test</h1><p>Runs once. Renews the existing Etsy authorization if needed and reads one receipt. No label or stock changes. Results are private.</p><form method="post"><label>One-time diagnostic key <input name="probe_code" type="password" required></label><label>Receipt ID <input name="receipt_id" required></label><button type="submit">Run read-only test</button></form></body></html>');}
 if(req.method!=='POST'||(req.headers.origin&&req.headers.origin!=='null'&&req.headers.origin!==ORIGIN)||!validCode(req.body))return res.status(403).end('Not available');
 let result;try{result=await run(process.env,{id:typeof req.body==='string'||Buffer.isBuffer(req.body)?new URLSearchParams(req.body.toString()).get('receipt_id'):req.body?.receipt_id})}catch{result={state:'unavailable'}}
 res.setHeader('Content-Type','application/json');
 return res.status(200).end(JSON.stringify(result));
}
module.exports=handler;module.exports.run=run;module.exports.permitted=permitted;module.exports.validCode=validCode;
