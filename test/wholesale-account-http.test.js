'use strict';
const test=require('node:test'),A=require('node:assert/strict');
const Store=require('../lib/wholesale-account-store'),{factory}=require('../lib/wholesale-account-http');
const req=(action,data={},headers={},method='POST')=>({method,headers:{host:'houseofhendler.com',origin:'https://houseofhendler.com','content-type':'application/json','x-vercel-forwarded-for':'192.0.2.1',...headers},body:{action,...data}});
function res(){return {headers:{},setHeader(k,v){this.headers[k]=v},end(body){this.body=JSON.parse(body)}}}
test('production feature flag and preview origin block requests before touching stores',async()=>{
 let calls=0;const makeStore=()=>{calls++;throw Error('NO_STORE')};
 for(const env of [{VERCEL_ENV:'preview',HOH_WHOLESALE_LIVE_ENABLED:'true'},{VERCEL_ENV:'production'}]){
  const out=res();await factory({env,makeStore})(req('signup'),out);A.equal(out.statusCode,404);
 }
 const h=factory({env:{VERCEL_ENV:'production',HOH_WHOLESALE_LIVE_ENABLED:'true',HOH_WHOLESALE_OWNER_EMAIL:'owner@example.com'},makeStore});
 const out=res();await h(req('signup',{}, {origin:'https://evil.example'}),out);A.equal(out.statusCode,403);A.equal(calls,0);
});
test('HTTP account flow creates secure role cookies, blocks unapproved owner actions and CSRF and logs out',async()=>{
 const store=Store.memory(Buffer.alloc(32,4)),messages=[];
 const h=factory({env:{VERCEL_ENV:'production',HOH_WHOLESALE_LIVE_ENABLED:'true',HOH_WHOLESALE_OWNER_EMAIL:'owner@example.com'},makeStore:()=>store,makeMailer:()=>async m=>{messages.push(m);return 'test-mail'}});
 const call=async(...args)=>{const out=res();await h(req(...args),out);return out};
 const signup={business:'Fixture Shop',name:'Retail Buyer',website:'https://example.com',email:'buyer@example.com'};
 A.equal((await call('signup',{data:signup})).statusCode,200);
 const token=messages.find(m=>m.to===signup.email).body.token;
 const verify=await call('verify',{token});A.equal(verify.statusCode,200);A.deepEqual(verify.body,{data:{role:'retailer'}});
 const header=verify.headers['Set-Cookie'][0];A.ok(header.includes('HttpOnly; Secure; SameSite=Strict'));const buyer=header.split(';')[0];
 A.equal((await call('profile',{}, {cookie:buyer})).body.data.status,'pending');
 A.equal((await call('applicants',{}, {cookie:buyer})).statusCode,401);
 A.equal((await call('signin',{email:'owner@example.com'})).statusCode,200);
 const ov=await call('verify',{token:messages.filter(m=>m.type==='sign-in'&&m.to==='owner@example.com').at(-1).body.token});
 const owner=ov.headers['Set-Cookie'][0].split(';')[0],listing=await call('applicants',{}, {cookie:owner});
 A.equal(listing.body.data.length,1);
 const id=listing.body.data[0].id;
 A.equal((await call('approve',{id,status:'approved'}, {cookie:buyer})).statusCode,401);
 A.equal((await call('approve',{id,status:'approved'}, {cookie:owner,origin:'https://evil.example'})).statusCode,403);
 A.equal((await call('approve',{id,status:'approved'}, {cookie:owner})).body.data.status,'approved');
 A.equal((await call('profile',{}, {cookie:buyer})).body.data.status,'approved');
 const logout=await call('logout',{}, {cookie:buyer});A.ok(logout.headers['Set-Cookie'][0].includes('Max-Age=0'));
 A.equal((await call('profile',{}, {cookie:buyer})).statusCode,401);
});
