'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {run,permitted}=require('../api/replacement-ledger-check');
test('diagnostic strictly uses preview and isolated TTL-limited test keys',async()=>{
 const env={VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_REF:'inventory-shadow-replacement',KV_REST_API_URL:'test',KV_REST_API_TOKEN:'test'};
 assert.equal(permitted(env),true);assert.equal(permitted({...env,VERCEL_ENV:'production'}),false);
 let raw=null;let count=0;
 const result=await run(async a=>{
  count++;
  if(a[0]==='SET'){assert(a[1].startsWith('hoh:inventory:replacement-test:v2:'));assert(a.includes('EX'));if(raw)return null;raw=a[2];return 'OK'}
  if(a[0]==='GET'){assert(a[1].startsWith('hoh:inventory:replacement-test:v2:'));return raw}
  if(a[0]==='EVAL'){assert(a[3].startsWith('hoh:inventory:replacement-test:v2:'));if(raw!==a[4])return 0;raw=a[5];return 1}
  assert.fail('unexpected command');
 });
 assert.equal(result.ok,true);assert.equal(result.before,603);assert.equal(result.after,598);assert.equal(result.externalWrites,0);assert(count>3)
});
