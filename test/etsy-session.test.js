'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {session,encryptTokens,STORAGE,LOCK}=require('../lib/etsy-session');
const {decryptTokens}=require('../lib/etsy-readonly');
const env={VERCEL_ENV:'production',ETSY_API_KEY:'key',ETSY_SHARED_SECRET:'secret',ETSY_TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64url')};
const t={shopName:'HouseofHendler',shopId:'123',userId:'456',accessToken:'456.old',refreshToken:'456.refresh',expiresAt:1000};
const grant={accessToken:'456.new',refreshToken:'456.rotated',expiresAt:4000000};
function fake(tokens=t){
 const data=new Map([[STORAGE,encryptTokens(tokens,env.ETSY_TOKEN_ENCRYPTION_KEY)]]);
 const command=async a=>{const [op,k,v]=a;if(op==='GET')return data.get(k)||null;if(op==='SET'){if(data.has(k))return null;data.set(k,v);return 'OK'}if(op==='EVAL'&&a[2]===2){if(data.get(a[3])!==a[5]||data.get(a[4])!==a[6])return 0;data.set(a[3],a[7]);return 1}if(op==='EVAL'){if(data.get(a[3])===a[4]){data.delete(a[3]);return 1}return 0}throw Error('unexpected command')};
 return {data,command};
}
test('refreshes expired grant once, persists rotated refresh and reuses it',async()=>{const f=fake();let calls=0;const opts={...f,now:()=>2000,refresh:async()=>{calls++;return grant}};assert.equal((await session(env,opts)).refreshed,true);assert.equal((await session(env,opts)).refreshed,false);assert.equal(calls,1);assert.equal(decryptTokens(f.data.get(STORAGE),env.ETSY_TOKEN_ENCRYPTION_KEY).refreshToken,grant.refreshToken);assert.equal(f.data.has(LOCK),false)});
test('parallel refresh is blocked and no stale token replaces new credentials',async()=>{const f=fake();let finish;const opts={...f,now:()=>2000,refresh:()=>new Promise(r=>finish=r)};const a=session(env,opts);await new Promise(r=>setImmediate(r));await assert.rejects(session(env,opts),/in-progress/);finish(grant);await a;assert.equal((await session(env,opts)).refreshed,false)});
test('wrong account or uncertain refresh leaves original record untouched and lock retained',async()=>{const f=fake();const before=f.data.get(STORAGE);await assert.rejects(session(env,{...f,now:()=>2000,refresh:async()=>({...grant,accessToken:'999.other'})}),/invalid-refresh-response/);assert.equal(f.data.get(STORAGE),before);assert.equal(f.data.has(LOCK),true)});
test('preview cannot use production token store',async()=>{await assert.rejects(session({...env,VERCEL_ENV:'preview'},fake()),/unavailable/)});
