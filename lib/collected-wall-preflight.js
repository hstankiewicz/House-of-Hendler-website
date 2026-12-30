'use strict';
// Read-only SKU verification for the six already-created marketplace drafts.
// The existing replacement ledger and prior preorder ledger are not modified.
const {hashId}=require('./etsy-inventory-map');
const {hashVariant}=require('./faire-inventory-map');
const {get,list}=require('./etsy-readonly');
const {session}=require('./etsy-session');
const {scan}=require('./faire-readonly');
const {quantityPlan}=require('./etsy-quantity-plan');
const products=Object.freeze([
 {id:'collected-wall-green-cabbage',name:'Green Cabbage',sku:'HOH-CW-GRN',qty:229,etsy:'4651436671',faire:'p_vhhvmqz8zv'},
 {id:'collected-wall-pink-cabbage',name:'Pink Cabbage',sku:'HOH-CW-PNK',qty:69,etsy:'4651437887',faire:'p_7jv8htcaxy'},
 {id:'collected-wall-rose-medallion',name:'Rose Medallion Canton',sku:'HOH-CW-ROSE',qty:134,etsy:'4651435842',faire:'p_6ep9xguw6y'},
 {id:'collected-wall-bok-choy',name:'Bok Choy Butterfly',sku:'HOH-CW-BOK',qty:144,etsy:'4651444819',faire:'p_kstxnzabs2'},
 {id:'collected-wall-oyster-plate',name:'Oyster Plate',sku:'HOH-CW-OYSTER',qty:119,etsy:'4651436772',faire:'p_wkmqg22wm8'},
 {id:'collected-wall-tobacco-leaf',name:'Tobacco Leaf',sku:'HOH-CW-TOBACCO',qty:34,etsy:'4651445779',faire:'p_37xrpbsw53'}
]);
function checkEtsy(p,l,inv){
 if(String(l.listing_id)!==p.etsy||l.state!=='draft'||!String(l.title||'').startsWith(p.name))throw Error('etsy-draft-identity');
 const variants=inv.products?.filter(x=>x.is_deleted!==true);
 if(variants?.length!==1)throw Error('etsy-variant-count');
 const v=variants[0],o=v.offerings?.filter(x=>x.is_deleted!==true);
 if(v.sku!==p.sku||!hashId(v.product_id)||o?.length!==1||o[0].quantity!==p.qty||o[0].price?.amount/o[0].price?.divisor!==32||o[0].price?.currency_code!=='USD')throw Error('etsy-sku-quantity-price-review');
 const row={listing:hashId(p.etsy),product:hashId(v.product_id),sku:p.sku,productId:p.id,observedQuantity:p.qty};
 let writePayloadReady=false;
 try{quantityPlan({listingId:p.etsy,inventory:inv,expected:{[p.sku]:p.qty},target:{[p.sku]:p.qty}},[row]);writePayloadReady=true}catch{}
 return {...row,writePayloadReady};
}
function checkFaire(p,l){
 if(l.id!==p.faire||!String(l.name||'').startsWith(p.name))throw Error('faire-draft-identity');
 const variants=l.variants||[];
 if(variants.length!==1)throw Error('faire-variant-count');
 const v=variants[0];if(v.sku!==p.sku||!hashVariant(v.id)||v.available_quantity!==p.qty)throw Error('faire-sku-quantity-review');
 return {variant:hashVariant(v.id),sku:p.sku,productId:p.id,quantity:p.qty};
}
async function check({command,env=process.env,authorize=session,etsyList=list,etsyGet=get,faireScan=scan}){
 const r={etsy:[],faire:[],errors:[]};
 const safe=(e)=>/^(etsy|faire)-[a-z-]+(?:-\d+)?$/.test(e?.message)?e.message:'provider-read-unavailable';
 await Promise.all([
 (async()=>{try{
  const auth=await authorize(env,{command});
  const ls=await etsyList('listings',{credentials:auth,query:{state:'draft'}});
  if(!ls.complete)throw Error('etsy-incomplete');
  for(const p of products){try{
    const l=ls.records.find(l=>String(l.listing_id)===p.etsy);
    if(!l)throw Error('etsy-draft-missing');
    const inv=await etsyGet('listings/'+p.etsy+'/inventory',{credentials:auth,query:{max_variations_supported:3}});
    r.etsy.push(checkEtsy(p,l,inv));
  }catch(e){r.errors.push({sku:p.sku,channel:'Etsy',reason:safe(e)})}}
 }catch(e){r.errors.push({channel:'Etsy',reason:safe(e)})}})(),
 (async()=>{try{
  const feed=await faireScan('products',{token:env.FAIRE_ACCESS_TOKEN,maxPages:3});
  if(!feed.complete)throw Error('faire-incomplete');
  for(const p of products){try{
    const l=feed.records.find(l=>l.id===p.faire);
    if(!l)throw Error('faire-draft-missing');
    r.faire.push(checkFaire(p,l));
  }catch(e){r.errors.push({sku:p.sku,channel:'Faire',reason:safe(e)})}}
 }catch(e){r.errors.push({channel:'Faire',reason:safe(e)})}})()
 ]);
 r.verified=r.errors.length===0&&r.etsy.length===6&&r.faire.length===6&&r.etsy.every(x=>x.writePayloadReady);
 return r;
}
module.exports={products,check,checkEtsy,checkFaire};
