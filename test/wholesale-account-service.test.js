'use strict';
const test=require('node:test'),A=require('node:assert/strict');
const S=require('../lib/wholesale-account-store'),{accountService,mailer,dispatch}=require('../lib/wholesale-account-service');
const signup={name:'Fixture Retailer',business:'Fixture Shop',website:'https://example.com',email:'retailer@example.com'};
function setup(){
 const store=S.memory(Buffer.alloc(32,1));let now=100000;const clock=()=>now;
 const svc=accountService({store,ownerEmail:'owner@example.com',clock});
 const state=async()=>store.decode(await store.readRaw());
 const link=async email=>Object.values((await state()).outbox).filter(m=>m.to===email&&m.type==='sign-in').at(-1)?.body.token;
 const sign=async email=>{await svc.signIn(email,'fixture-ip');return (await svc.verify(await link(email),'fixture-ip')).session;};
 return {store,svc,link,sign,state,advance:ms=>now+=ms,clock};
}
test('durable account approval verifies owner and retailer roles, encrypts records, revokes expired or declined access',async()=>{
 const {store,svc,link,sign,state,advance}=setup();
 await svc.signup(signup,'fixture-ip');const t=await link(signup.email);
 A.ok(!String(await store.readRaw()).includes(signup.email));A.ok(!String(await store.readRaw()).includes(t));
 const {session:buyer}=await svc.verify(t,'fixture-ip');
 await A.rejects(svc.verify(t,'fixture-ip'),/INVALID_LINK/);
 A.equal((await svc.getProfile(buyer)).status,'pending');
 await A.rejects(svc.approved(buyer),/APPROVAL_REQUIRED/);
 await A.rejects(svc.applicants(buyer),/SIGN_IN_REQUIRED/);
 const owner=await sign('owner@example.com'),a=(await svc.applicants(owner))[0];
 await svc.decide(owner,a.id,'approved');A.equal((await svc.approved(buyer)).hasPaidWholesaleOrder,false);
 await svc.decide(owner,a.id,'approved');A.equal(Object.values((await state()).outbox).filter(m=>m.type==='account-approved').length,1);
 await svc.decide(owner,a.id,'declined');await A.rejects(svc.approved(buyer),/APPROVAL_REQUIRED/);
 advance(8*3600000+1);await A.rejects(svc.applicants(owner),/SIGN_IN_REQUIRED/);
});
test('unauthenticated signup cannot replace existing business or make owner, sign-in does not expose existence',async()=>{
 const {svc,link}=setup();await svc.signup(signup,'a');await svc.signup({...signup,business:'Attacker'},'a');
 const buyer=(await svc.verify(await link(signup.email),'a')).session;
 A.equal((await svc.getProfile(buyer)).business,signup.business);
 A.deepEqual(await svc.signup({...signup,email:'owner@example.com'},'a'),{status:'check-email'});
 A.equal(await link('owner@example.com'),undefined);
 A.deepEqual(await svc.signIn('nonexistent@example.com','a'),await svc.signIn(signup.email,'a'));
});
test('failed delivery retries with same idempotency key, no real email or production storage used',async()=>{
 const {store,svc,clock,state}=setup();await svc.signup(signup,'a');let requests=[];
 const send=mailer({VERCEL_ENV:'production',HOH_WHOLESALE_LIVE_ENABLED:'true',RESEND_API_KEY:'fictional',HOH_WHOLESALE_FROM_EMAIL:'wholesale@example.com'},
  {fetchImpl:async(url,o)=>{requests.push([url,o.headers['Idempotency-Key'],JSON.parse(o.body)]);return {ok:requests.length>1,json:async()=>({id:'test-email'})};}});
 A.deepEqual(await dispatch(store,send,{clock}),{sent:0,failed:1});
 A.deepEqual(await dispatch(store,send,{clock}),{sent:1,failed:0});
 A.equal(requests[0][1],requests[1][1]);A.equal(requests[0][2].to[0],signup.email);
 A.ok(requests[0][2].text.includes('https://houseofhendler.com/wholesale/account.html#token='));
 A.equal(Object.keys((await state()).outbox).length,0);
});
test('disabled production adapters cannot touch provider or storage',()=>{
 A.throws(()=>S.production({VERCEL_ENV:'preview',HOH_WHOLESALE_LIVE_ENABLED:'true'}),/WHOLESALE_DISABLED/);
 A.throws(()=>S.production({VERCEL_ENV:'production'}),/WHOLESALE_DISABLED/);
 A.throws(()=>mailer({VERCEL_ENV:'preview',HOH_WHOLESALE_LIVE_ENABLED:'true'}),/MAIL_NOT_CONFIGURED/);
});
