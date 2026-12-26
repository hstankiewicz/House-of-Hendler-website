'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {faireUpdate}=require('../lib/marketplace-inventory');
const {workflow}=require('../lib/shipping-workflow');
const {faireOrder}=require('../lib/shipping-order');
test('Faire writes one confirmed SKU once, verifies returned and readback actual availability, blocks drift',async()=>{
 let n=26,writes=0;const body=()=>({inventories:{'HOH-LAMP':{available_quantity:{type:'QUANTITY',quantity:n}}},bulk_validation_errors:{}});
 const options={sku:'HOH-LAMP',expected:26,target:25,token:'mock',allowWrite:async()=>true,fetchImpl:async(url,req)=>{if(req.method==='PATCH'){writes++;assert.equal(url,'https://www.faire.com/external-api/v2/product-inventory/available/by-skus');assert.deepEqual(JSON.parse(req.body),{inventories:[{sku:'HOH-LAMP',available_quantity:25}],accept_partial_success:false});n=25;}return {ok:true,json:async()=>body()}}};
 assert.equal(await faireUpdate(options),'verified');assert.equal(await faireUpdate(options),'already-current');n=24;await assert.rejects(faireUpdate(options),/drift/);assert.equal(writes,1);
});
test('shipping exact price and durable buy lock survive concurrent approval and ambiguous response',async()=>{
 const data=new Map();let buy=0;
 const command=async a=>{if(a[0]==='GET')return data.get(a[1])||null;if(a[0]==='EVAL'){const [, , ,k,old,next]=a;if((data.get(k)||'')!==old)return 0;data.set(k,next);return 1;}throw Error('bad command')};
 const rate={id:'rate_mock',carrier:'USPS',service:'GroundAdvantage',currency:'USD',rate:'6.59',mode:'production'};
 let shipment={id:'shp_mock',mode:'production',rates:[rate]};
 const post={...shipment,postage_label:{label_url:'https://example.com/label'},selected_rate:rate,tracking_code:'TEST'};
 const flow=workflow({command,apiKey:'mock',fetchImpl:async(url,req)=>{if(url.endsWith('/buy')){buy++;shipment=post;throw Error('simulated timeout')}return {ok:true,json:async()=>shipment}}});
 const order={channel:'stripe-checkout',orderId:'cs_live_mock',paymentId:'pi_mock',mode:'production',chargedPostageCents:659,address:{name:'Test',street1:'Test',city:'Philadelphia',state:'PA',zip:'19147',country:'US'},paymentOrAcceptanceConfirmed:true};
 const evidence={historyChecked:true,mappingConfirmed:true,shipments:[]};
 // mock shipment ID syntax mirrors production (alphanumerics after prefix)
 shipment.id='shp_mock';post.id='shp_mock';
 const q=await flow.prepare(order,evidence,{length:7,width:5,height:1,weight:4},order.address);
 await assert.rejects(flow.buy(order,q.nonce,660),/mismatch/);
 const result=await Promise.allSettled([flow.buy(order,q.nonce,659),flow.buy(order,q.nonce,659)]);
 assert.equal(buy,1);assert.equal((await flow.get(order)).status,'purchase-pending');
 assert.equal((await flow.recover(order)).status,'purchased');assert.equal((await flow.buy(order,q.nonce,659)).status,'purchased');assert.equal(buy,1);
});
test('Faire native shipment history blocks duplicate shipping',()=>{
 const o={id:'bo_mock',state:'PROCESSING',shipments:[],address:{name:'Test',address1:'Test',city:'Philadelphia',state_code:'PA',postal_code:'19147',country_code:'USA'}};
 assert.equal(faireOrder(o).chargedPostageCents,null);assert.throws(()=>faireOrder({...o,shipments:[{}]}));assert.throws(()=>faireOrder({...o,state:'NEW'}));
});
