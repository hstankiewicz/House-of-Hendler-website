'use strict';
const {createCipheriv,randomBytes}=require('node:crypto');
const {createAttempt,validState,exchangeCode}=require('../lib/etsy-oauth');
const ORIGIN='https://house-of-hendler-website.vercel.app';
const REDIRECT=ORIGIN+'/api/etsy-connect';
const COOKIE='__Host-hoh_etsy_state';
const START_COOKIE='__Host-hoh_etsy_start';
const PREFIX='hoh:etsy:authorization:v1:';
function cookie(state,maxAge=600){return COOKIE+'='+state+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age='+maxAge}
function readCookie(req,name=COOKIE){return (req.headers.cookie||'').match(new RegExp('(?:^|; *)'+name+'=([A-Za-z0-9_-]+)(?:;|$)'))?.[1]}
function encrypt(value,encodedKey){
 const key=Buffer.from(encodedKey||'','base64url');if(key.length!==32)throw new Error('Encryption not configured');
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
 const encoded=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
 return [iv,cipher.getAuthTag(),encoded].map(b=>b.toString('base64url')).join('.');
}
async function redis(args){
 const u=process.env.KV_REST_API_URL||process.env.UPSTASH_REDIS_REST_URL;
 const t=process.env.KV_REST_API_TOKEN||process.env.UPSTASH_REDIS_REST_TOKEN;
 if(!u||!t)throw new Error('Storage not configured');
 const r=await fetch(u,{method:'POST',headers:{Authorization:'Bearer '+t,'Content-Type':'application/json'},body:JSON.stringify(args),signal:AbortSignal.timeout(10000)});
 const b=await r.json();if(!r.ok||b.error)throw new Error('Storage unavailable');return b.result;
}
async function checkApp(apiKey,secret,fetcher=fetch){
 if(!/^[A-Za-z0-9]+$/.test(apiKey)||! /^[^\s:]+$/.test(secret)){
  console.warn('Etsy app preflight: malformed local credentials');
  return false;
 }
 const r=await fetcher('https://api.etsy.com/v3/application/openapi-ping',{headers:{'x-api-key':apiKey+':'+secret},signal:AbortSignal.timeout(10000),redirect:'error'});
 if(r.ok){console.info('Etsy app preflight HTTP status',r.status);return true;}
 let category='unclassified';
 try {
  const body=await r.json();
  const msg=typeof body.error==='string'?body.error.toLowerCase():'';
  if(msg.includes('not found')||msg.includes('not active')||msg.includes('incorrect shared secret'))category='inactive-key-or-secret-mismatch';
  else if(msg.includes('invalid api key'))category='invalid-key-format';
  else if(msg.includes('forbidden'))category='forbidden';
 }catch{category='non-json-error';}
 console.warn('Etsy app preflight HTTP status',r.status,category);
 return false;
}
async function checkShop(tokens,apiKey,secret,expected,fetcher=fetch){
 const id=tokens.accessToken.match(/^([1-9][0-9]*)\./)?.[1];
 if(!id)throw new Error('Invalid authorized account');
 const r=await fetcher('https://api.etsy.com/v3/application/users/'+id+'/shops',{headers:{'x-api-key':apiKey+':'+secret,Authorization:'Bearer '+tokens.accessToken},signal:AbortSignal.timeout(10000)});
 if(!r.ok){console.warn('Etsy shop verification HTTP status',r.status);throw new Error('Unable to verify Etsy shop');}
 const shop=await r.json();
 if(!shop.shop_id||String(shop.user_id)!==id||typeof shop.shop_name!=='string'||shop.shop_name.toLowerCase()!==expected.toLowerCase())throw new Error('This is not the House of Hendler shop');
 return {shopId:String(shop.shop_id),userId:id,shopName:shop.shop_name};
}
function response(res,code,content){res.status(code).setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>House of Hendler | Etsy connection</title></head><body style="font-family:system-ui;max-width:42rem;margin:4rem auto;padding:1rem"><h1>House of Hendler</h1>'+content+'</body></html>')}
async function handler(req,res){
 res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
 const key=process.env.ETSY_API_KEY,secret=process.env.ETSY_SHARED_SECRET,enc=process.env.ETSY_TOKEN_ENCRYPTION_KEY;
 if(process.env.VERCEL_ENV!=='production'||!key||!secret||!enc||Buffer.from(enc,'base64url').length!==32)return response(res,503,'<p>Connection is not configured for this deployment.</p>');
 let stage='request initialization';
 try{
  const url=new URL(req.url,ORIGIN);
  if(req.method==='GET'&&(url.searchParams.has('code')||url.searchParams.has('error'))){
   const state=url.searchParams.get('state'),browserState=readCookie(req);
   res.setHeader('Set-Cookie',cookie('',0));
   if(!state||!validState(browserState,state))return response(res,400,'<p>Authorization session expired or did not match. Please start again.</p>');
   stage='authorization session lookup';
   const raw=await redis(['EVAL',"local v=redis.call('GET',KEYS[1]); if v then redis.call('DEL',KEYS[1]) end; return v",1,PREFIX+'attempt:'+state]);
   if(!raw)return response(res,400,'<p>Authorization attempt expired or was already used.</p>');
   if(url.searchParams.has('error'))return response(res,400,'<p>Etsy authorization was declined. No inventory was changed.</p>');
   stage='Etsy token exchange';
   const tokens=await exchangeCode({clientId:key,code:url.searchParams.get('code'),state,attempt:typeof raw==='string'?JSON.parse(raw):raw});
   stage='Etsy shop identity verification';
   const shop=await checkShop(tokens,key,secret,'HouseofHendler');
   stage='encrypted token storage';
   const stored=await redis(['SET',PREFIX+'tokens',encrypt({...tokens,...shop},enc),'NX']);
   if(stored!=='OK')return response(res,409,'<p>The Etsy shop is already connected. No credentials were overwritten.</p>');
   return response(res,200,'<p>Etsy shop verified and connected successfully.</p><p>Automatic inventory updates are still disabled.</p>');
  }
  if(req.method==='GET'&&!url.searchParams.has('start')){
   const start=randomBytes(32).toString('base64url');
   res.setHeader('Set-Cookie',START_COOKIE+'='+start+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=600');
   return response(res,200,'<p>Authorize your private inventory integration. No listing quantities will be changed during connection.</p><p><a href="/api/etsy-connect?start='+start+'">Connect Etsy shop</a></p>');
  }
  if(req.method!=='GET'||!validState(readCookie(req,START_COOKIE),url.searchParams.get('start')))return response(res,403,'<p>Invalid request. Open the connection page first.</p>');
  if(await redis(['EXISTS',PREFIX+'tokens']))return response(res,409,'<p>Etsy is already connected.</p>');
  // A short global limit prevents repeated anonymous initiations.
  if(await redis(['SET',PREFIX+'rate','1','NX','EX',10])!=='OK')return response(res,429,'<p>Please wait briefly before starting another connection.</p>');
  stage='Etsy app credential preflight';
  if(!await checkApp(key,secret))return response(res,502,'<p>Etsy rejected the application credential check. No inventory was changed. No further sign-in is needed until the application is active.</p>');
  const attempt=createAttempt(key,REDIRECT);
  await redis(['SET',PREFIX+'attempt:'+attempt.state,JSON.stringify(attempt),'EX',600]);
  res.setHeader('Set-Cookie',[cookie(attempt.state),START_COOKIE+'=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0']);res.status(303).setHeader('Location',attempt.url);res.end();
 } catch (error) { console.warn('Etsy connection failed at stage:',stage); return response(res,502,'<p>Unable to connect to Etsy safely during '+stage+'. No inventory was changed.</p><p>Return to the connection page to retry.</p>'); }
}
module.exports=handler;module.exports.checkShop=checkShop;module.exports.checkApp=checkApp;module.exports.encrypt=encrypt;
