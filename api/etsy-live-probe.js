'use strict';
// Temporary production-only, one-shot read probe. No inventory, order, or
// token writes; private Vercel logs contain sanitized business-only summaries.
// Public response contains no shop data. Hard expiration prevents reuse.
const {decryptTokens,scan}=require('../lib/etsy-readonly');
const {createHash,timingSafeEqual}=require('node:crypto');
const CODE_HASH='c10d6bcd7b40ab5081187d80ad7942d5afee4fe3e5f160ea3171ce05f275bf55';
const DEADLINE=1798256833961; // one-time, 30-minute verification window
const ORIGIN='https://house-of-hendler-website.vercel.app';
const LOCK='hoh:etsy:readonly-probe:v1:20261225';
const STORAGE='hoh:etsy:authorization:v1:tokens';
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
async function run(env,{command=(a)=>redis(a,env),read=scan,now=Date.now()}={}){
 if(!permitted(env,now))return {state:'unavailable'};
 if(await command(['SET',LOCK,'1','NX','EX',7200])!=='OK')return {state:'already-run'};
 try{
  const stored=await command(['GET',STORAGE]);
  const tokens=decryptTokens(stored,env.ETSY_TOKEN_ENCRYPTION_KEY);
  const result=await read({key:env.ETSY_API_KEY,secret:env.ETSY_SHARED_SECRET,tokens},{now});
  console.info('HOH_ETSY_READ_PROBE '+JSON.stringify(result));
  return {state:'finished'};
 }catch{console.warn('HOH_ETSY_READ_PROBE '+JSON.stringify({ok:false,error:'probe-failed'}));return {state:'finished'};}
}
async function handler(req,res){
 res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('Content-Security-Policy',"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
 if(!permitted(process.env))return res.status(404).end('Not available');
 if(req.method==='GET'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.status(200).end('<!doctype html><html><title>House of Hendler inventory test</title><body><h1>Read-only Etsy test</h1><p>Runs once. No orders, labels, inventory or credentials are changed. Results are private.</p><form method="post"><label>One-time diagnostic key <input name="probe_code" type="password" required></label><button type="submit">Run read-only test</button></form></body></html>');}
 if(req.method!=='POST'||(req.headers.origin&&req.headers.origin!=='null'&&req.headers.origin!==ORIGIN)||!validCode(req.body))return res.status(403).end('Not available');
 let result;try{result=await run(process.env)}catch{result={state:'unavailable'}}
 res.setHeader('Content-Type','application/json');
 return res.status(200).end(JSON.stringify(result));
}
module.exports=handler;module.exports.run=run;module.exports.permitted=permitted;module.exports.validCode=validCode;
