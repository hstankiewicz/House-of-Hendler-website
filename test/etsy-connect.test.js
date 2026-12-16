'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,createDecipheriv}=require('node:crypto');
const {checkShop,encrypt}=require('../api/etsy-connect');
test('only authorizes expected shop and token owner',async()=>{
 let response={ok:true,json:async()=>({shop_id:7,user_id:42,shop_name:'HouseofHendler'})};
 const result=await checkShop({accessToken:'42.fake'},'mock','mock','houseofhendler',async(url,opts)=>{assert.equal(url,'https://api.etsy.com/v3/application/users/42/shops');assert.equal(opts.headers['x-api-key'],'mock:mock');return response});
 assert.equal(result.shopId,'7');
 await assert.rejects(checkShop({accessToken:'41.fake'},'mock','mock','HouseofHendler',async()=>response),/not the House/);
 await assert.rejects(checkShop({accessToken:'42.fake'},'mock','mock','WrongShop',async()=>response),/not the House/);
});
test('encrypts token material using authenticated encryption',()=>{
 const key=randomBytes(32), payload={accessToken:'mock',refreshToken:'mock2'};
 const stored=encrypt(payload,key.toString('base64url'));
 assert.ok(!stored.includes('mock'));assert.notEqual(stored,encrypt(payload,key.toString('base64url')));
 const [iv,tag,data]=stored.split('.').map(x=>Buffer.from(x,'base64url'));
 const d=createDecipheriv('aes-256-gcm',key,iv);d.setAuthTag(tag);assert.deepEqual(JSON.parse(Buffer.concat([d.update(data),d.final()])),payload);
});
