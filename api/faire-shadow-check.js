'use strict';
const {createHash}=require('node:crypto');
const {scan}=require('../lib/faire-readonly');
const hash=id=>typeof id==='string'&&id.trim()?createHash('sha256').update(id.trim().replace(/^#|^bo_/i,'').toUpperCase()).digest('hex').slice(0,16):null;
const finiteCount=n=>Number.isSafeInteger(n)&&n>=0?n:null;
const safeSku=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(s)?s:null;
const safeName=s=>typeof s==='string'?s.slice(0,120):null;
function summarize(kind,records){
 if(kind==='orders'){
  return records.map(o=>({
   orderHash:hash(o.display_id||o.id),
   date:typeof o.created_at==='string'?o.created_at.slice(0,10):null,
   state:typeof o.state==='string'&&/^[A-Z_]{1,40}$/.test(o.state)?o.state:null,
   lineCount:Array.isArray(o.items)?o.items.length:null,
   units:Array.isArray(o.items)&&o.items.every(i=>finiteCount(i.quantity)!==null)?o.items.reduce((n,i)=>n+i.quantity,0):null,
   shipmentCount:Array.isArray(o.shipments)?o.shipments.length:null,
   lines:Array.isArray(o.items)?o.items.map(i=>({variantHash:hash(i.variant_id),sku:safeSku(i.sku),quantity:finiteCount(i.quantity)})):[],
   lineFields:Array.isArray(o.items)&&o.items[0]?Object.keys(o.items[0]).filter(k=>/^[a-z_]+$/.test(k)).sort():[]
  }));
 }
 return records.map(p=>({
  productHash:hash(p.id),
  productName:safeName(p.name),
  variants:Array.isArray(p.variants)?p.variants.map(v=>({variantHash:hash(v.id),name:safeName(v.name),sku:safeSku(v.sku),availableQuantity:finiteCount(v.available_quantity)})):[],
  variantCount:Array.isArray(p.variants)?p.variants.length:Array.isArray(p.options)?p.options.length:null,
  variantFields:Array.isArray(p.variants)&&p.variants[0]?Object.keys(p.variants[0]).filter(k=>/^[a-z_]+$/.test(k)).sort():[]
 }));
}
async function run(token,{fetchImpl=fetch}={}){
 const result={};
 for(const kind of ['orders','products']){
  try {
   const page=await scan(kind,{token,fetchImpl,maxPages:2,...(kind==='orders'?{updatedAtMin:new Date(Date.now()-14*86400000).toISOString()}: {})});
   result[kind]={ok:true,count:page.records.length,complete:page.complete,summary:summarize(kind,page.records)};
  }catch(err){
   const status=String(err.message).match(/^Faire (orders|products) HTTP (\d+)$/);
   result[kind]={ok:false,httpStatus:status?Number(status[2]):null};
  }
 }
 return result;
}
function permitted(env){return env.VERCEL_ENV==='preview'&&env.VERCEL_GIT_COMMIT_REF==='inventory-shadow-replacement'&&Boolean(env.FAIRE_ACCESS_TOKEN);}
async function handler(req,res){
 res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');
 if(req.method!=='GET'||!permitted(process.env))return res.status(404).end(JSON.stringify({error:'Not available'}));
 const result=await run(process.env.FAIRE_ACCESS_TOKEN);
 return res.status(200).end(JSON.stringify(result));
}
module.exports=handler;
module.exports.summarize=summarize;
module.exports.permitted=permitted;
module.exports.run=run;
