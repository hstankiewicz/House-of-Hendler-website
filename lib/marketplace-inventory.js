'use strict';
const {quantityPlan}=require('./etsy-quantity-plan');
const {rows,hashId}=require('./etsy-inventory-map');
const {map}=require('./faire-inventory-map');
const {get}=require('./etsy-readonly');
const valid=n=>Number.isSafeInteger(n)&&n>=0;
function transition(current,expected,target){
 if(![current,expected,target].every(valid)||target>expected)throw Error('restock-or-baseline-review');
 if(current===target)return false;
 if(current!==expected)throw Error('marketplace-quantity-drift');
 return true;
}
async function json(url,options,fetchImpl){
 const r=await fetchImpl(url,{...options,redirect:'error',signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw Error('marketplace-http-'+r.status);
 return r.json();
}
async function etsyUpdate({listingId,expected,target,credentials,allowWrite,verifySame=false,fetchImpl=fetch}){
 const mapped=rows.filter(x=>x.listing===hashId(listingId));if(!mapped.length)throw Error('unknown-listing');
 const path='listings/'+listingId+'/inventory',query={max_variations_supported:3};
 const read=()=>get(path,{credentials,query,fetchImpl});
 const before=await read(),observed={};
 for(const r of mapped){
  const p=before.products.find(p=>hashId(p.product_id)===r.product&&p.is_deleted!==true);
  const q=p?.offerings?.filter(o=>o.is_deleted!==true);
  if(p?.sku!==r.sku||q?.length!==1)throw Error('variant-review');
  transition(q[0].quantity,expected[r.sku],target[r.sku]);observed[r.sku]=q[0].quantity;
 }
 const plan=quantityPlan({listingId,inventory:before,expected:observed,target});
 if(verifySame&&plan.changed)throw Error('verification-quantity-difference');
 if(!plan.changed&&!verifySame)return 'already-current';
 if(await allowWrite()!==true)throw Error('writer-not-authorized');
 await json('https://api.etsy.com/v3/application/'+path+'?max_variations_supported=3',{method:'PUT',headers:{'x-api-key':credentials.key+':'+credentials.secret,Authorization:'Bearer '+credentials.tokens.accessToken,'Content-Type':'application/json'},body:JSON.stringify(plan.body)},fetchImpl);
 const after=await read();
 const checked=quantityPlan({listingId,inventory:after,expected:target,target});
 if(checked.changed||JSON.stringify(checked.body)!==JSON.stringify(plan.body))throw Error('etsy-readback-review');
 return 'verified';
}
async function faireUpdate({sku,expected,target,token,allowWrite,verifySame=false,fetchImpl=fetch}){
 if(!Object.values(map).some(x=>x[0]===sku)||!token)throw Error('unknown-faire-sku');
 const base='https://www.faire.com/external-api/v2/product-inventory/',headers={'X-FAIRE-ACCESS-TOKEN':token,'Content-Type':'application/json'};
 const count=d=>{const q=d?.inventories?.[sku]?.available_quantity;if(q?.type!=='QUANTITY'||!valid(q.quantity)||Object.keys(d.bulk_validation_errors||{}).length)throw Error('faire-inventory-review');return q.quantity};
 const read=async()=>count(await json(base+'by-skus?skus='+encodeURIComponent(sku),{method:'GET',headers},fetchImpl));
 const current=await read(),change=transition(current,expected,target);
 if(verifySame&&(change||current!==expected||target!==expected))throw Error('verification-quantity-difference');
 if(!change&&!verifySame)return 'already-current';
 if(await allowWrite()!==true)throw Error('writer-not-authorized');
 const changed=await json(base+'available/by-skus',{method:'PATCH',headers,body:JSON.stringify({inventories:[{sku,available_quantity:target}],accept_partial_success:false})},fetchImpl);
 if(count(changed)!==target||await read()!==target)throw Error('faire-readback-review');
 return 'verified';
}
module.exports={transition,etsyUpdate,faireUpdate};
