'use strict';
const crypto=require('node:crypto');
const {change}=require('./wholesale-account-store');
const fail=code=>{throw Error(code)};
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const token=()=>crypto.randomBytes(32).toString('base64url');
const id=()=>crypto.randomBytes(16).toString('hex');
const goodToken=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v);
const clean=(v,n=200)=>typeof v==='string'&&v.trim()&&v.length<=n&&!/[\x00-\x1f\x7f]/.test(v)?v.trim():fail('INVALID_INPUT');
function email(v){const e=clean(v,254).toLowerCase();if(!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e))fail('INVALID_EMAIL');return e;}
function accountService({store,ownerEmail,clock=Date.now}){
 const owner=email(ownerEmail);
 const now=()=>clock();
 const lookup=(s,e)=>Object.values(s.accounts).find(x=>x.email===e);
 function shorten(s){
  for(const [k,v] of Object.entries(s.tokens))if(v.expiresAt<=now())delete s.tokens[k];
  for(const [k,v] of Object.entries(s.sessions))if(v.expiresAt<=now())delete s.sessions[k];
  for(const [k,v] of Object.entries(s.limits))if(v.expiresAt<=now())delete s.limits[k];
  for(const [k,v] of Object.entries(s.outbox))if(v.expiresAt<=now())delete s.outbox[k];
 }
 function rate(s,key,limit){
  const k=hash(key),old=s.limits[k];if(old&&old.expiresAt>now()){
   if(old.count>=limit)fail('TOO_MANY_REQUESTS');old.count++;
  }else s.limits[k]={count:1,expiresAt:now()+15*60000};
 }
 function queue(s,to,type,body,ttl=24*3600000){
  const messageId=id();s.outbox[messageId]={id:messageId,to,type,body,createdAt:now(),expiresAt:now()+ttl};
 }
 function issue(s,a,role){
  const raw=token(),expiresAt=now()+15*60000;
  s.tokens[hash(raw)]={role,accountId:a?.id||null,expiresAt};
  queue(s,role==='owner'?owner:a.email,'sign-in',{token:raw},15*60000);
 }
 function check(s,session,role){
  if(!goodToken(session))fail('SIGN_IN_REQUIRED');const v=s.sessions[hash(session)];
  if(!v||v.role!==role||v.expiresAt<=now())fail('SIGN_IN_REQUIRED');
  if(role==='owner')return {email:owner};
  const a=s.accounts[v.accountId];if(!a||!a.emailVerified)fail('SIGN_IN_REQUIRED');return a;
 }
 const profile=a=>Object.fromEntries(['id','email','name','business','website','status','emailVerified','hasPaidWholesaleOrder'].map(k=>[k,a[k]]));
 const tx=fn=>change(store,s=>{shorten(s);return fn(s)});
 async function signup(data,ip){
  const e=email(data?.email),business=clean(data.business),name=clean(data.name),website=clean(data.website,250);
  let u;try{u=new URL(website)}catch{fail('INVALID_WEBSITE')}
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password)fail('INVALID_WEBSITE');
  if(!ip)fail('RATE_LIMIT_CONTEXT_REQUIRED');
  return tx(s=>{
   rate(s,'ip:'+ip,15);rate(s,'email:'+e,5);
   if(e===owner)return {status:'check-email'};
   let a=lookup(s,e);
   if(!a){a={id:id(),email:e,business,name,website:u.href,status:'pending',emailVerified:false,hasPaidWholesaleOrder:false,createdAt:now()};s.accounts[a.id]=a;}
   // Existing accounts cannot be overwritten by an unauthenticated visitor.
   issue(s,a,'retailer');return {status:'check-email'};
  });
 }
 async function signIn(value,ip){
  const e=email(value);if(!ip)fail('RATE_LIMIT_CONTEXT_REQUIRED');
  return tx(s=>{rate(s,'ip:'+ip,15);rate(s,'email:'+e,5);if(e===owner)issue(s,null,'owner');else{const a=lookup(s,e);if(a)issue(s,a,'retailer');}return {status:'check-email'};});
 }
 async function verify(raw,ip){
  if(!goodToken(raw)||!ip)fail('INVALID_LINK');
  return tx(s=>{rate(s,'verify:'+ip,20);const k=hash(raw),v=s.tokens[k];if(!v||v.expiresAt<=now())fail('INVALID_LINK');
   delete s.tokens[k]; // The actual token is single use; no GET request consumes it.
   for(const [mid,m] of Object.entries(s.outbox))if(m.type==='sign-in'&&m.body?.token===raw)delete s.outbox[mid];
   const session=token();
   if(v.role==='retailer'){
    const a=s.accounts[v.accountId];if(!a)fail('INVALID_LINK');
    if(!a.emailVerified){a.emailVerified=true;queue(s,owner,'account-review',{business:a.business});}
   }
   s.sessions[hash(session)]={role:v.role,accountId:v.accountId,expiresAt:now()+8*3600000};
   return {session,role:v.role};
  });
 }
 async function logout(raw){if(!goodToken(raw))return;await tx(s=>{delete s.sessions[hash(raw)]});}
 async function getProfile(raw){const s=store.decode(await store.readRaw());return profile(check(s,raw,'retailer'));}
 async function approved(raw){const a=await getProfile(raw);if(a.status!=='approved')fail('APPROVAL_REQUIRED');return a;}
 async function applicants(raw){const s=store.decode(await store.readRaw());check(s,raw,'owner');return Object.values(s.accounts).filter(a=>a.emailVerified===true).map(profile);}
 async function decide(raw,id,status){
  if(!['approved','declined'].includes(status))fail('INVALID_DECISION');
  return tx(s=>{check(s,raw,'owner');const a=s.accounts[id];if(!a?.emailVerified)fail('VERIFY_EMAIL_FIRST');
   if(a.status!==status){a.status=status;queue(s,a.email,'account-'+status,{business:a.business});}
   return profile(a);
  });
 }
 return {signup,signIn,verify,logout,getProfile,approved,applicants,decide};
}
// Send only from configured sender to the stored recipient, never to a browser-
// supplied recipient address. Account service doesn't call this directly.
function mailer(env=process.env,{fetchImpl=fetch}={}){
 if(env.VERCEL_ENV!=='production'||env.HOH_WHOLESALE_LIVE_ENABLED!=='true'||!env.RESEND_API_KEY||!env.HOH_WHOLESALE_FROM_EMAIL)fail('MAIL_NOT_CONFIGURED');
 const origin='https://houseofhendler.com';
 return async m=>{
  const to=email(m.to);let subject,text;
  if(m.type==='sign-in'){
   if(!goodToken(m.body.token))fail('INVALID_LINK');subject='Your House of Hendler wholesale sign-in link';
   text='Sign in to your wholesale account using this one-time link, valid for 15 minutes: '+origin+'/wholesale/account.html#token='+m.body.token+'\nIf you did not request this link, ignore this email.';
  }else if(m.type==='account-review'){subject='New House of Hendler wholesale account';text='A retailer has verified their email and is ready for review. Sign in to your owner dashboard: '+origin+'/wholesale/account.html';}
  else if(m.type==='account-approved'){subject='Your House of Hendler wholesale account is approved';text='Your wholesale account has been approved. Sign in to shop: '+origin+'/wholesale/account.html';}
  else if(m.type==='account-declined'){subject='House of Hendler wholesale account update';text='We are unable to approve your wholesale account at this time. Please contact House of Hendler with any questions.';}
  else fail('INVALID_NOTIFICATION');
  const r=await fetchImpl('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'hoh-wholesale-'+m.id},body:JSON.stringify({from:env.HOH_WHOLESALE_FROM_EMAIL,to:[to],subject,text}),redirect:'error',signal:AbortSignal.timeout(5000)});
  if(!r.ok)fail('EMAIL_DELIVERY_REVIEW');const d=await r.json();if(!d.id)fail('EMAIL_DELIVERY_REVIEW');return d.id;
 };
}
async function dispatch(store,send,{clock=Date.now,max=10}={}){
 const s=store.decode(await store.readRaw()),now=clock(),ready=Object.values(s.outbox).filter(m=>m.expiresAt>now&&(!m.firstAttempt||now-m.firstAttempt<23*3600000)).slice(0,max);
 let sent=0,failed=0;
 for(const todo of ready){
  const m=await change(store,s=>{const m=s.outbox[todo.id];if(!m||m.expiresAt<=clock())return null;
   if(m.firstAttempt&&clock()-m.firstAttempt>=23*3600000)return null;
   m.firstAttempt??=clock();return m;});
  if(!m)continue;
  try{await send(m);await change(store,s=>{delete s.outbox[m.id]});sent++;}
  catch{failed++;}
 }
 return {sent,failed};
}
module.exports={accountService,mailer,dispatch};
