'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run,permitted}=require('../lib/diagnostics/etsy-shadow-check');
const env={VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_REF:'inventory-shadow-replacement',ETSY_API_KEY:'examplekeyexamplekey1234',ETSY_SHARED_SECRET:'examplesharersecretexample'};
test('preview only, exact branch, no missing credentials',()=>{
 assert.equal(permitted(env),true);
 for(const x of [{VERCEL_ENV:'production'},{VERCEL_GIT_COMMIT_REF:'main'},{ETSY_SHARED_SECRET:''}])assert.equal(permitted({...env,...x}),false);
});
test('read-only ping with documented key pair; no secrets in output',async()=>{
 const result=await run(env,{fetchImpl:async(url,opt)=>{
 assert.equal(url,'https://api.etsy.com/v3/application/openapi-ping');
 assert.equal(opt.method,'GET');
 assert.equal(opt.headers['x-api-key'],env.ETSY_API_KEY+':'+env.ETSY_SHARED_SECRET);
 assert.equal(opt.redirect,'error');
 return new Response(JSON.stringify({application_id:4}),{status:200,headers:{'content-type':'application/json'}});
 }});
 assert.deepEqual(result,{ok:true,httpStatus:200,category:'accepted'});
});
test('sanitize rejection and do not leak upstream response',async()=>{
 const result=await run(env,{fetchImpl:async()=>new Response(JSON.stringify({error:'Invalid API key '+env.ETSY_API_KEY}),{status:403,headers:{'content-type':'application/json'}})});
 assert.deepEqual(result,{ok:false,httpStatus:403,category:'credential-rejected'});
});
