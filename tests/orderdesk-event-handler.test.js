'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const handler=require('../api/orderdesk-stripe-events');
const env={ORDERDESK_STRIPE_SIGNING_SECRET:'test-secret',ORDERDESK_STRIPE_READ_KEY:'test-key',ORDERDESK_STORE_ID:'test-store',ORDERDESK_API_KEY:'test-orderdesk',ORDERDESK_CUTOFF_UNIX:'100'};
const fixture={id:'cs_live_fixture',currency:'usd',created:200,livemode:true,status:'complete',payment_status:'paid',metadata:{sales_channel:'retail_website_rebuild',needle_minder_count:'2',order_reference:'test'},amount_total:5600,total_details:{amount_shipping:0,amount_tax:0,amount_discount:0},collected_information:{shipping_details:{name:'Test Customer',address:{line1:'Example',city:'Test',state:'PA',postal_code:'00000',country:'US'}}}};
const lines=[{description:'Palm Bunny Green',quantity:2,amount_subtotal:5600}];
function request(type='checkout.session.completed',id=fixture.id,valid=true){
 const body=Buffer.from(JSON.stringify({type,livemode:true,data:{object:{id}}}));
 const time=Math.floor(Date.now()/1000);
 const sig=crypto.createHmac('sha256',env.ORDERDESK_STRIPE_SIGNING_SECRET).update(time+'.').update(body).digest('hex');
 return {method:'POST',body,headers:{'stripe-signature':'t='+time+',v1='+(valid?sig:'0'.repeat(64))}};
}
async function run(req){
 const res={code:0,body:null,status(n){this.code=n;return this;},setHeader(){return this;},end(s){this.body=JSON.parse(s);return this;}};
 await handler(req,res);return res;
}
test('handler routes and duplicate delivery, all network calls simulated',async()=>{
 const prev=global.fetch;const snapshot=Object.fromEntries(Object.keys({...env,ORDERDESK_LIVE_WRITE:''}).map(k=>[k,process.env[k]]));
 Object.assign(process.env,env);delete process.env.ORDERDESK_LIVE_WRITE;
 let writes=0;let reads=0;const seen=new Set();let obj={...fixture};let lineData=lines;
 global.fetch=async (url,opts={})=>{
   if(url.startsWith('https://api.stripe.com/')) {reads++;return {ok:true,json:async()=>url.includes('/line_items')?{data:lineData,has_more:false}:obj};}
   assert.equal(url,'https://app.orderdesk.me/api/v2/orders');assert.equal(opts.method,'POST');
   writes++;const ord=JSON.parse(opts.body);
   if(seen.has(ord.source_id))return {ok:false,status:400,json:async()=>({existing_order_id:123})};
   seen.add(ord.source_id);
   return {ok:true,status:201,json:async()=>({order_id:123})};
 };
 try{
   const signed=request();
   const stream=require('node:stream').Readable.from([signed.body.subarray(0,12),signed.body.subarray(12)]);
   Object.assign(stream,{method:'POST',headers:signed.headers});
   Object.defineProperty(stream,'body',{get(){throw new Error('Body parser invoked');}});
   assert.equal((await run(stream)).body.status,'dry_run');
   const altered=require('node:stream').Readable.from([signed.body,Buffer.from(' ')]);
   Object.assign(altered,{method:'POST',headers:signed.headers});
   assert.equal((await run(altered)).code,400);
   for(const type of ['invoice.voided','charge.refunded','checkout.session.expired']){
     assert.equal((await run(request(type))).body.status,'ignored');
   }
   let r=await run(request());assert.equal(r.code,200);assert.equal(r.body.status,'dry_run');assert.equal(writes,0);
   assert.deepEqual(r.body.items,[{code:'HOH-BUN-GRN-01',quantity:2}]);
   let before=reads;r=await run(request(undefined,undefined,false));assert.equal(r.code,400);assert.equal(reads,before);assert.equal(writes,0);
   process.env.ORDERDESK_LIVE_WRITE='true';
   r=await run(request());assert.equal(r.body.status,'submitted');
   r=await run(request());assert.equal(r.body.status,'duplicate');assert.equal(seen.size,1);
   obj={...fixture,id:'in_reserved',status:'paid',metadata:{hoh_orderdesk_stock:'baseline_reserved'}};
   r=await run(request('invoice.paid',obj.id));assert.equal(r.body.status,'already_reserved');assert.equal(writes,2);
   obj={...fixture,payment_status:'unpaid'};r=await run(request());assert.equal(r.body.status,'not_paid');assert.equal(writes,2);
   obj={...fixture,created:99};r=await run(request());assert.equal(r.code,409);assert.equal(writes,2);
   obj={...fixture};lineData=[{description:'Unrecognized SKU',quantity:2,amount_subtotal:5600}];
   r=await run(request());assert.equal(r.code,503);assert.equal(writes,2);
 }finally{global.fetch=prev;for(const [k,v] of Object.entries(snapshot))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});