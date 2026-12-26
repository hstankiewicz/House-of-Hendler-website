'use strict';
const {rows,hashId}=require('./etsy-inventory-map');
const count=v=>Number.isSafeInteger(v)&&v>=0;
function quantityPlan({listingId,inventory,expected,target},mapping=rows){
 const mapped=mapping.filter(x=>x.listing===hashId(listingId));
 if(!mapped.length||!Array.isArray(inventory?.products))throw Error('unknown-listing');
 const products=inventory.products.filter(p=>p.is_deleted!==true);
 if(products.length!==mapped.length)throw Error('variant-count-changed');
 let changed=false;const seen=new Set();
 const result=products.map(p=>{
  const row=mapped.find(m=>m.product===hashId(p.product_id));
  if(!row||seen.has(row.sku)||p.sku!==row.sku||!Array.isArray(p.offerings)||!Array.isArray(p.property_values))throw Error('variant-changed');
  seen.add(row.sku);const active=p.offerings.filter(o=>o.is_deleted!==true);
  if(active.length!==1)throw Error('multiple-offerings-review');
  const o=active[0],before=o.quantity,next=target[row.sku];
  if(!count(before)||!count(expected[row.sku])||!count(next)||before!==expected[row.sku])throw Error('quantity-drift-review');
  if(typeof o.is_enabled!=='boolean'||next>0&&!o.is_enabled||next>0&&before===0)throw Error('sold-out-reactivation-review');
  if(!count(o.price?.amount)||!Number.isSafeInteger(o.price?.divisor)||o.price.divisor<=0||o.price.currency_code!=='USD'||!Number.isSafeInteger(o.readiness_state_id)||o.readiness_state_id<=0)throw Error('price-profile-review');
  changed||=before!==next;
  const props=p.property_values.map(v=>{if(!Number.isSafeInteger(v.property_id)||!Array.isArray(v.value_ids)||!Array.isArray(v.values))throw Error('property-review');return {property_id:v.property_id,property_name:v.property_name,scale_id:v.scale_id,value_ids:v.value_ids,values:v.values}});
  return {sku:p.sku,property_values:props,offerings:[{quantity:next,is_enabled:o.is_enabled,price:o.price.amount/o.price.divisor,readiness_state_id:o.readiness_state_id}]};
 });
 const body={products:result};
 for(const k of ['price_on_property','quantity_on_property','sku_on_property','readiness_state_on_property']){
  if(!Array.isArray(inventory[k])||inventory[k].some(x=>!Number.isSafeInteger(x)))throw Error('property-configuration-review');body[k]=inventory[k];
 }
 // An all-zero update may affect listing state. Restock/reactivation/fees require review.
 if(changed&&result.every(p=>p.offerings[0].quantity===0))throw Error('listing-sold-out-review');
 return {changed,body};
}
module.exports={quantityPlan};
