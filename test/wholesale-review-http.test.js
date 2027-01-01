'use strict';
const test=require('node:test'),A=require('node:assert/strict'),http=require('node:http'),S=require('../lib/wholesale-review-store');
const {handlerFactory}=require('../lib/wholesale-review-http');
test('HTTP browser flow: protected API, secure role cookies, encrypted account, checkout, tracker and fulfillment',async()=>{
 const stores=new Map(),server=http.createServer(),env={VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_REF:S.BRANCH,HOH_WHOLESALE_REVIEW_ENABLED:'true',HOH_WHOLESALE_REVIEW_KEY:'review-test-key',HOH_WHOLESALE_CERT_KEY:'07'.repeat(32)};
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;env.LOCAL_ORIGIN=origin;
 server.on('request',handlerFactory({env,local:true,makeStore:ns=>{if(!stores.has(ns))stores.set(ns,S.memory());return stores.get(ns)}}));
 let cookies={};
 async function call(action,extra={},opts={}){
  const r=await fetch(origin+'/api/order-confirmation?wholesale_review=1',{method:'POST',headers:{origin:opts.origin||origin,'Content-Type':'application/json','x-hoh-review-key':opts.key||env.HOH_WHOLESALE_REVIEW_KEY,cookie:Object.entries(cookies).map(([k,v])=>k+'='+v).join('; ')},body:JSON.stringify({action,...extra})});
  for(const co of r.headers.getSetCookie()) {const [k,v]=co.split(';')[0].split('=');cookies[k]=v;A.match(co,/HttpOnly/);A.match(co,/SameSite=Strict/);}
  const b=await r.json();return {status:r.status,data:b.data||b};
 }
 try{
  A.equal((await call('bootstrap',{}, {key:'incorrect'})).status,403);
  A.equal((await call('bootstrap',{}, {origin:'https://attacker.example'})).status,403);
  A.equal((await call('bootstrap')).status,200);
  A.equal((await call('catalog')).status,403);
  await call('signup',{data:{email:'buyer@example.com',business:'Sample Shop',name:'Sample Buyer',website:'https://example.com'}});
  const inbox=async em=>(await call('inbox')).data.filter(x=>x.to===em&&x.type==='sign-in').at(-1).body.token;
  await call('verify',{token:await inbox('buyer@example.com')});
  A.equal((await call('catalog')).status,403);A.equal((await call('applicants')).status,403);
  await call('sign-in',{email:'owner@example.com'});await call('verify',{token:await inbox('owner@example.com')});
  const id=(await call('applicants')).data[0].id;
  let res=await call('approve',{id,approval:'approved'});A.equal(res.data.status,'approved');
  const dest={line1:'100 Test Street',city:'Philadelphia',state:'PA',postal_code:'19147',country:'US'};
  await call('certificate',{data:{filename:'sample.pdf',base64:Buffer.from('%PDF-1.4\nTEST\n%%EOF').toString('base64')}});
  await call('tax-review',{id,shipTo:dest,treatment:'exempt'});
  const cat=(await call('catalog')).data;A.equal(cat.minimum,18);A.equal(cat.items.length,21);
  const items=['green','blue','collected-wall-green-cabbage'].map(productId=>({productId,quantity:6}));
  const quote=(await call('quote',{items,shipTo:dest})).data;A.equal(quote.amountCents,895);
  const o=(await call('checkout',{data:{quoteId:quote.id,items,shipTo:dest,requestId:'http_test_order'}})).data;A.equal(o.status,'awaiting-payment');
  A.equal((await call('test-payment',{orderId:o.id,result:'authorized'})).data.status,'applied');
  A.equal((await call('retry-payment',{orderId:o.id})).data.status,'duplicate');
  const stock=(await call('stock')).data;A.equal(stock.physical.green,24);A.equal(stock.channels.website.green,24);A.equal(stock.channels.etsy['HOH-BUN-GRN-01'],24);A.equal(stock.channels.faire['HOH-BUN-GRN-01'],24);A.equal(stock.channels.etsy['HOH-CW-GRN'],undefined);A.equal(stock.tracker.length,1);A.equal(stock.liveWrites,0);
  await call('ship',{id:o.id,tracking:'123'});const orders=(await call('orders')).data;A.equal(orders[0].status,'shipped');A.equal(orders[0].tracking,'TEST-123');
  A.equal((await call('catalog')).data.minimum,12);
  const records=(await call('inbox')).data;A.equal(records.filter(x=>x.type==='order-confirmation').length,1);A.equal(records.filter(x=>x.type==='shipping-confirmation').length,1);
  // Fresh review namespace gets a clean fictional baseline and no prior account records.
  await call('bootstrap');A.equal((await call('profile')).status,403);A.equal(stores.size,2);
 }finally{server.close();}
});
