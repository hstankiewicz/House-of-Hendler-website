'use strict';
// This HTTP endpoint is deliberately *not* available on production or on
// any other branch. It uses only test fixtures and a separate TTL Redis key.
const crypto=require('node:crypto');
const S=require('../lib/wholesale-review-store');
const {provider}=require('../lib/wholesale-review-provider');
const {service}=require('../lib/wholesale-review-service');
const E=require('../lib/replacement-stock-engine');
const cookie=(name,value,maxAge=86400)=>name+'='+value+'; Path=/api/wholesale-review; HttpOnly; Secure; SameSite=Strict; Max-Age='+maxAge;
const parseCookies=raw=>Object.fromEntries(String(raw||'').split(';').map(x=>x.trim().split('=')).filter(([k,v])=>k&&v));
const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
function handlerFactory({env=process.env,makeStore=ns=>S.redis(env,ns),local=false}={}){
 return async function handler(req,res){
  const reply=(code,data,cookies=[])=>{res.statusCode=code;res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');if(cookies.length)res.setHeader('Set-Cookie',cookies.map(x=>local?x.replace('; Secure',''):x));res.end(JSON.stringify(data));};
  try{S.assertReview(env);}catch{return reply(404,{error:'Not found'});}
  if(req.method==='GET')return reply(200,{status:'review-only',environment:'isolated test',liveEnabled:false,connected:!!(env.KV_REST_API_URL&&env.KV_REST_API_TOKEN)});
  if(req.method!=='POST')return reply(405,{error:'Method not allowed'});
  if(!env.HOH_WHOLESALE_REVIEW_KEY||!eq(req.headers['x-hoh-review-key'],env.HOH_WHOLESALE_REVIEW_KEY))return reply(403,{error:'Review access required'});
  if(req.headers.origin!==(local?env.LOCAL_ORIGIN:'https://'+env.VERCEL_URL))return reply(403,{error:'Invalid origin'});
  try{
   let body=req.body;
   if(!body){let chunks=[],size=0;for await(const c of req){size+=c.length;if(size>1600000)return reply(413,{error:'Payload too large'});chunks.push(c);}body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
   if(typeof body==='string')body=JSON.parse(body);
   if(!body||typeof body!=='object'||Array.isArray(body)||JSON.stringify(body).length>1600000)return reply(400,{error:'Invalid request'});
   const c=parseCookies(req.headers.cookie),fresh=body.action==='bootstrap';
   const ns=fresh?S.privateKey():c.hoh_ws_review;
   if(!/^[a-f0-9]{64}$/.test(ns||''))return reply(400,{error:'Start a review session'});
   const key=Buffer.from(env.HOH_WHOLESALE_CERT_KEY||'','hex');
   if(key.length!==32)return reply(503,{error:'Review certificate encryption not configured'});
   const store=makeStore(ns),p=provider(store),s=service({store,provider:p,encryptionKey:key});
   const buyer=c.hoh_ws_buyer,owner=c.hoh_ws_owner;
   let data;
   switch(body.action){
    case 'bootstrap': await store.read();return reply(200,{status:'ready',stockIsFictional:true,provider:'simulated'},[cookie('hoh_ws_review',ns),cookie('hoh_ws_buyer','',0),cookie('hoh_ws_owner','',0)]);
    case 'signup':data=await s.signup(body.data);break;
    case 'sign-in':data=await s.signIn(body.email);break;
    case 'inbox': // Test namespace only: emails stay in the simulated inbox.
     data=(await s.readOutbox()).map(x=>({id:x.id,to:x.to,type:x.type,body:x.body}));break;
    case 'verify':{const v=await s.verify(body.token);return reply(200,{role:v.role},[cookie(v.role==='owner'?'hoh_ws_owner':'hoh_ws_buyer',v.session)]);}
    case 'profile':data=await s.profile(buyer);break;
    case 'applicants':data=await s.applicants(owner);break;
    case 'approve':data=await s.decide(owner,body.id,body.approval);break;
    case 'certificate':data=await s.certificate(buyer,body.data);break;
    case 'view-certificate':data=await s.viewCertificate(owner,body.id);break;
    case 'tax-review':data=await s.taxReview(owner,body.id,body.shipTo,body.treatment);break;
    case 'catalog':data=await s.catalog(buyer);break;
    case 'quote':data=await s.quote(buyer,body.items,body.shipTo);break;
    case 'checkout':data=await s.start(buyer,body.data);break;
    case 'test-payment':{
     const mine=await s.orders(buyer);const st=JSON.parse(await store.read());const o=st.orders[body.orderId];
     if(!o||!mine.some(x=>x.id===o.id))return reply(403,{error:'Order access required'});
     await p.simulateCard(o.sessionId,body.result,body.overrideAddress);
     data=body.result==='authorized'?await s.authorize(o.sessionId):await s.paid(o.sessionId);break;
    }
    case 'retry-payment':{const all=await s.ownerOrders(owner);const st=JSON.parse(await store.read()),o=st.orders[body.orderId];if(!o||!all.some(x=>x.id===o.id))return reply(403,{error:'Order access required'});data=await s.authorize(o.sessionId);break;}
    case 'orders':data=await s.orders(buyer);break;
    case 'owner-orders':data=await s.ownerOrders(owner);break;
    case 'ship':data=await s.ship(owner,body.id,'TEST-'+String(body.tracking||'').slice(0,40));break;
    case 'stock':{
     await s.ownerOrders(owner);const state=JSON.parse(await store.read());data={physical:state.inventory.stock,available:E.available(state.inventory),channels:state.marketplaces,tracker:Object.values(state.tracker),fulfillment:Object.values(state.fulfillment),liveWrites:0};break;
    }
    default:return reply(400,{error:'Unknown action'});
   }
   return reply(200,{data});
  }catch(e){const code=e?.code||e?.message;if(typeof code==='string'&&/^[A-Z_]{3,65}$/.test(code))return reply(/^SIGN_IN_REQUIRED|APPROVAL_REQUIRED|VERIFY_EMAIL_FIRST$/.test(code)?403:409,{error:code});return reply(503,{error:'Review temporarily unavailable'});}
 };
}
module.exports=handlerFactory();module.exports.handlerFactory=handlerFactory;
