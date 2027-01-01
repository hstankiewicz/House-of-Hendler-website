'use strict';
const S=require('./wholesale-account-store'),A=require('./wholesale-account-service');
const ORIGIN='https://houseofhendler.com',PATH='/api/order-confirmation';
const cookie=(key,value,maxAge=28800)=>key+'='+value+'; Path='+PATH+'; HttpOnly; Secure; SameSite=Strict; Max-Age='+maxAge;
const cookies=r=>Object.fromEntries(String(r.headers.cookie||'').split(';').map(v=>v.trim().split('=')).filter(([k,v])=>k&&v));
function factory({env=process.env,makeStore=()=>S.production(env),makeMailer=()=>A.mailer(env)}={}){
 return async function handler(req,res){
  const reply=(status,data,jar=[])=>{res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');if(jar.length)res.setHeader('Set-Cookie',jar);res.end(JSON.stringify(data));};
  // Even a reachable preview cannot initialize genuine accounts or send mail.
  if(env.VERCEL_ENV!=='production'||env.HOH_WHOLESALE_LIVE_ENABLED!=='true')return reply(404,{error:'Not available'});
  if(req.headers.host!=='houseofhendler.com'||!env.HOH_WHOLESALE_OWNER_EMAIL)return reply(404,{error:'Not available'});
  if(req.method==='GET')return reply(200,{status:'available'});
  if(req.method!=='POST')return reply(405,{error:'Method not allowed'});
  if(req.headers.origin!==ORIGIN||!String(req.headers['content-type']||'').startsWith('application/json'))return reply(403,{error:'Request not permitted'});
  const ip=String(req.headers['x-vercel-forwarded-for']||'').trim();
  if(!ip||ip.length>100)return reply(403,{error:'Request not permitted'});
  try{
   const store=makeStore(),service=A.accountService({store,ownerEmail:env.HOH_WHOLESALE_OWNER_EMAIL}),send=makeMailer();
   const b=typeof req.body==='string'?JSON.parse(req.body):req.body;
   if(!b||Array.isArray(b)||typeof b!=='object'||JSON.stringify(b).length>5000)return reply(400,{error:'Invalid request'});
   const c=cookies(req);let data,jar=[];
   switch(b.action){
    case 'signup': data=await service.signup(b.data,ip);break;
    case 'signin':data=await service.signIn(b.email,ip);break;
    case 'verify':{const out=await service.verify(b.token,ip);data={role:out.role};jar=[cookie(out.role==='owner'?'hoh_ws_owner_live':'hoh_ws_buyer_live',out.session)];break;}
    case 'profile':data=await service.getProfile(c.hoh_ws_buyer_live);break;
    case 'applicants':data=await service.applicants(c.hoh_ws_owner_live);break;
    case 'approve':data=await service.decide(c.hoh_ws_owner_live,b.id,b.status);break;
    case 'logout':await service.logout(c.hoh_ws_buyer_live);await service.logout(c.hoh_ws_owner_live);jar=[cookie('hoh_ws_buyer_live','',0),cookie('hoh_ws_owner_live','',0)];data={status:'signed-out'};break;
    default:return reply(400,{error:'Unknown action'});
   }
   if(['signup','signin','verify','approve'].includes(b.action)){
    const mail=await A.dispatch(store,send,{max:4});
    if(mail.failed)console.warn('HOH_WHOLESALE mail-delivery-review'); // no identifiers, links, or body.
   }
   return reply(200,{data},jar);
  }catch(e){const code=/^[A-Z_]{1,70}$/.test(e?.message||'')?e.message:'REQUEST_FAILED';
   return reply(['INVALID_LINK','INVALID_INPUT','INVALID_EMAIL','INVALID_WEBSITE','INVALID_DECISION'].includes(code)?400:code==='SIGN_IN_REQUIRED'?401:code==='APPROVAL_REQUIRED'?403:code==='TOO_MANY_REQUESTS'?429:503,{error:code});}
 };
}
module.exports=factory();module.exports.factory=factory;
