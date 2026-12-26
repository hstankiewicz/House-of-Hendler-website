'use strict';
const branch='inventory-shadow-replacement';
const ping='https://api.etsy.com/v3/application/openapi-ping';
function permitted(env){
 return env.VERCEL_ENV==='preview'&&env.VERCEL_GIT_COMMIT_REF===branch&&Boolean(env.ETSY_API_KEY&&env.ETSY_SHARED_SECRET);
}
async function run(env,{fetchImpl=fetch}={}){
 const key=env.ETSY_API_KEY.trim(), secret=env.ETSY_SHARED_SECRET.trim();
 if(!/^[A-Za-z0-9_-]{12,80}$/.test(key)||!/^[A-Za-z0-9_-]{12,80}$/.test(secret))return {ok:false,category:'invalid-local-credential-format'};
 try{
  const r=await fetchImpl(ping,{method:'GET',headers:{'x-api-key':key+':'+secret,accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(10000)});
  const type=(r.headers.get('content-type')||'').toLowerCase();
  const body=await r.text();
  let category=r.ok?'accepted':type.includes('json')?'api-error':type.includes('html')?'html-error':'non-json-error';
  if(!r.ok&&type.includes('json')){
   let err='';try{const parsed=JSON.parse(body);err=String(parsed.error||parsed.message||'');}catch{}
   if(/api.?key|credential|shared.?secret/i.test(err))category='credential-rejected';
   else if(/forbidden|unauthori[sz]ed|permission|access denied/i.test(err))category='api-access-rejected';
   else if(/rate limit|too many/i.test(err))category='rate-limited';
  }
  return {ok:r.ok,httpStatus:r.status,category};
 }catch{return {ok:false,category:'request-failed'};}
}
async function handler(req,res){
 res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');
 if(req.method!=='GET'||!permitted(process.env))return res.status(404).end(JSON.stringify({error:'Not available'}));
 return res.status(200).end(JSON.stringify(await run(process.env)));
}
module.exports=handler;module.exports.run=run;module.exports.permitted=permitted;
