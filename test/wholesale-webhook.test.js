'use strict';
const test=require('node:test'),A=require('node:assert/strict'),crypto=require('node:crypto'),Web=require('../lib/wholesale-webhook');
const secret='whsec_test_fixture_only_1234567890',now=Date.now(),t=Math.floor(now/1000);
const event={id:'evt_test',livemode:false,type:'checkout.session.completed',data:{object:{id:'cs_test_example',payment_status:'paid',metadata:{sales_channel:'wholesale_website',hoh_test_record:'wholesale-review'}}}};
const sign=(e,ts=t)=>{const raw=Buffer.from(JSON.stringify(e)),signature='t='+ts+',v1='+crypto.createHmac('sha256',secret).update(ts+'.').update(raw).digest('hex');return {raw,signature,secret,clock:()=>now}};
test('invalid, stale and cross-environment webhook cannot cause capture or stock change',async()=>{
 let calls=0;const service={authorize:async()=>{calls++;return {status:'paid'}},paid:async()=>{calls++;return {status:'expired'}}};
 await A.rejects(Web.process({...sign(event),signature:'t='+t+',v1='+('0'.repeat(64)),service}),/INVALID_SIGNATURE/);
 await A.rejects(Web.process({...sign(event,t-301),service}),/INVALID_SIGNATURE/);
 A.equal((await Web.process({...sign({...event,livemode:true}),service})).status,'ignored');
 A.equal((await Web.process({...sign({...event,data:{object:{...event.data.object,metadata:{sales_channel:'retail_website_rebuild'}}}}),service})).status,'ignored');
 A.equal(calls,0);
 A.equal((await Web.process({...sign(event),service})).status,'paid');A.equal(calls,1);
});
