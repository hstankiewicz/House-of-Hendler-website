'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {products,checkEtsy,checkFaire,check}=require('../lib/collected-wall-preflight');
const l=p=>({listing_id:Number(p.etsy),state:'draft',title:p.name+' Plate Needle Minder'});
const inv=(p,i)=>({products:[{product_id:i+123,sku:p.sku,is_deleted:false,property_values:[],offerings:[{quantity:p.qty,is_enabled:true,price:{amount:3200,divisor:100,currency_code:'USD'},readiness_state_id:12}]}],price_on_property:[],quantity_on_property:[],sku_on_property:[],readiness_state_on_property:[]});
const f=(p,i)=>({id:p.faire,name:p.name+' Plate Needle Minder',variants:[{id:'variant_'+i,sku:p.sku,available_quantity:p.qty}]});
test('six separately assigned SKUs sum to 729 and map to distinct draft records',async()=>{
 assert.equal(products.reduce((n,p)=>n+p.qty,0),729);
 assert.equal(new Set(products.map(p=>p.sku)).size,6);
 const r=await check({command:async()=>{throw Error('unexpected storage')},authorize:async()=>({}),etsyList:async()=>({complete:true,records:products.map(l)}),etsyGet:async path=>{const i=products.findIndex(p=>path.includes(p.etsy));return inv(products[i],i)},faireScan:async()=>({complete:true,records:products.map(f)})});
 assert.equal(r.verified,true);assert.equal(r.etsy.length,6);assert.equal(r.faire.length,6);
});
test('incorrect SKU, stock, draft state, or Faire variant identity fails closed',()=>{
 let p=products[0],x=inv(p,0);x.products[0].sku='wrong';assert.throws(()=>checkEtsy(p,l(p),x));
 assert.throws(()=>checkEtsy(p,{...l(p),state:'active'},inv(p,0)));
 let y=f(p,0);y.variants[0].available_quantity++;assert.throws(()=>checkFaire(p,y));
});
