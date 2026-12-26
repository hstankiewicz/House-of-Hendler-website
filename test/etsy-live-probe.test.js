'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {run,permitted}=require('../api/etsy-live-probe');
const env={VERCEL_ENV:'production',ETSY_API_KEY:'test',ETSY_SHARED_SECRET:'test',ETSY_TOKEN_ENCRYPTION_KEY:'test'};
test('production-only short-lived probe and one-shot gate',async()=>{
 assert.equal(permitted({...env,VERCEL_ENV:'preview'},0),false);
 assert.equal(permitted(env,Number.MAX_SAFE_INTEGER),false);
 const actions=[];
 assert.deepEqual(await run(env,{now:1,command:async a=>{actions.push(a);return null},read:async()=>assert.fail('must not call Etsy')}),{state:'already-run'});
 assert.equal(actions.length,1);assert.equal(actions[0][0],'SET');assert(actions[0][1].includes('readonly-probe'));assert(actions[0].includes('NX'));
});
