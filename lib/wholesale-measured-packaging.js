'use strict';
// Owner measurements, Jan 1 2027. Estimates for private review quotes only;
// never substitute these for verifying the actual sealed shipment before buying a label.
const W=require('./wholesale-checkout-plan');
const weights=Object.freeze(Object.fromEntries(Object.keys(W.catalog).flatMap(id=>{
 let tenths;
 if(['green','pink','blue','parlor-curio-cabinet'].includes(id))tenths=7;
 else if(id.startsWith('collected-wall-'))tenths=17;
 else if(id.startsWith('parlor-lantern-')||id.startsWith('parlor-pagoda-frame-'))tenths=6;
 else if(id==='parlor-accent-lamp')tenths=8;
 else if(id==='exit-zero'||id.startsWith('tortoise-'))tenths=11;
 return tenths===undefined?[]:[[id,tenths]];
})));
function planPacking(items){
 const lines=W.normalizeCart(items),pieces=lines.reduce((n,x)=>n+x.quantity,0);
 const manual=reason=>({kind:'manual',reason,pieces});
 if(lines.some(x=>!Object.hasOwn(weights,x.productId)))return manual('UNMEASURED_PRODUCT');
 // Only single organizer in a large mailer has been tried. Mixed or
 // multiple organizer orders need an actual packed quote.
 if(lines.some(x=>x.productId.startsWith('tortoise-'))&&pieces!==1)return manual('ORGANIZER_PACKING_UNVERIFIED');
 if(pieces>42)return manual('LARGER_ORDER_PACKING_UNVERIFIED');
 const itemTenths=lines.reduce((n,x)=>n+weights[x.productId]*x.quantity,0);
 // 0.6 oz branded mailer + up to 0.3 oz tissue (large only).
 // Round up for rate quotation; owner must verify actual postage weight.
 if(pieces<=24)return {
  kind:'estimated',pieces,packageType:'large-branded-mailer',
  itemWeightOz:itemTenths/10,packagingEstimateOz:0.9,
  estimatedGrossOz:(itemTenths+9)/10,
  parcel:{length:10,width:8,height:2,weight:Math.ceil((itemTenths+9)/10)},
  services:['GroundAdvantage','Priority'],requiresPackedVerification:true
 };
 // One sealed 42-piece shipment weighed 69.3 oz including two bags,
 // tissue, tape and box. 10 oz is a rounded estimate of the packaging
 // overhead for similar packing, not a measured empty-box weight.
 // The USPS supplied flat-rate box can ONLY take Priority Mail.
 return {
  kind:'estimated',pieces,packageType:'usps-medium-flat-rate',
  itemWeightOz:itemTenths/10,packagingEstimateOz:10,
  estimatedGrossOz:(itemTenths+100)/10,
  parcel:{predefined_package:'MediumFlatRateBox',weight:Math.ceil((itemTenths+100)/10)},
  services:['Priority'],requiresPackedVerification:true
 };
}
module.exports={planPacking,weights};
