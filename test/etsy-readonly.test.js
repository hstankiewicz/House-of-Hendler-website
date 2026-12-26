'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {createCipheriv,randomBytes}=require('node:crypto');
const {decryptTokens,scan,receiptSummary,listingSummary,list}=require('../lib/etsy-readonly');
const tokens={shopName:'HouseofHendler',shopId:'234',userId:'123',accessToken:'123.example',refreshToken:'secret-refresh',expiresAt:2000000000000};
const credentials={key:'test-key',secret:'test-secret',tokens};
const receipt={receipt_id:2345,is_paid:true,is_shipped:false,create_timestamp:1999000000,buyer_email:'PRIVATE',transactions:[{transaction_id:2346,listing_id:6789,product_id:4567,sku:'pink',quantity:2,buyer_email:'PRIVATE'}]};
const listing={listing_id:6789,title:'Bunny',quantity:12};
const inv={products:[{product_id:4567,sku:'pink',property_values:[],offerings:[{quantity:12,is_enabled:true,price:{amount:2800}}]}]};
const response=d=>new Response(JSON.stringify(d),{status:200});
test('decrypt authenticated stored tokens and enforce shop identity',()=>{
 let key=randomBytes(32),iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);
 let encrypted=Buffer.concat([c.update(JSON.stringify(tokens)),c.final()]);
 let s=[iv,c.getAuthTag(),encrypted].map(p=>p.toString('base64url')).join('.');
 assert.deepEqual(decryptTokens(s,key.toString('base64url')),tokens);
 assert.throws(()=>decryptTokens(s,randomBytes(32).toString('base64url')));
});
test('reads authorized receipts and per-listing inventory only; no personal data or secrets in output',async()=>{
 const requests=[];
 const fetchImpl=async(u,o)=>{requests.push([u,o.method]);assert.equal(o.headers.Authorization,'Bearer 123.example');assert.equal(o.redirect,'error');const p=new URL(u).pathname;return p.endsWith('/receipts')?response({count:1,results:[receipt]}):p.endsWith('/inventory')?response(inv):response({count:1,results:[listing]});};
 const result=await scan(credentials,{fetchImpl,now:1999999990000-1000});
 assert.equal(result.receipts.ok,true);assert.equal(result.listings.ok,true);
 assert.equal(result.receipts.rows[0].items[0].quantity,2);
 assert.equal(result.listings.rows[0].products[0].quantities[0],12);
 assert.equal(requests.length,3);assert(requests.every(r=>r[1]==='GET'));
 const str=JSON.stringify(result);for(const secret of ['PRIVATE','secret-refresh','test-secret','123.example'])assert(!str.includes(secret));
});
test('rejects malformed, repeated or ambiguous lines, expired tokens and incomplete listing pagination',async()=>{
 assert.throws(()=>receiptSummary({...receipt,transactions:[...receipt.transactions,...receipt.transactions]}));
 assert.throws(()=>listingSummary(listing,{products:[{...inv.products[0],offerings:[{is_enabled:true,quantity:-1}]}]}));
 let called=false;assert.deepEqual(await scan(credentials,{now:tokens.expiresAt,fetchImpl:async()=>{called=true}}),{ok:false,error:'token-expired'});assert(!called);
 const partial=await list('receipts',{credentials,fetchImpl:async()=>response({count:110,results:Array(50).fill(receipt)})});
 assert.equal(partial.complete,false);
});
