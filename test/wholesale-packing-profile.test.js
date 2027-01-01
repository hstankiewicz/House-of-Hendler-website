'use strict';
const test=require('node:test'),A=require('node:assert/strict'),P=require('../lib/wholesale-packing-profile');
const items=[{productId:'green',quantity:12},{productId:'collected-wall-green-cabbage',quantity:6}];
const parcel={length:10,width:8,height:4,weight:38};
const clock=()=>2000;
test('only actual measured exact carton can be selected, not a same-piece count of different SKUs',()=>{
 const m=P.measurement({items,parcel,measuredBy:'owner',measuredAt:1000,source:'owner-packed'},clock);
 A.deepEqual(P.select(items,[m],{clock}),{measurementId:m.id,parcel});
 A.throws(()=>P.select([{productId:'green',quantity:18}],[m],{clock}),/PACKING_MEASUREMENT_REQUIRED/);
 A.throws(()=>P.select(items,[],{clock}),/PACKING_MEASUREMENT_REQUIRED/);
 A.throws(()=>P.select(items,[{...m,parcel:{...parcel,weight:1}}],{clock}),/PACKING_MEASUREMENT_REVIEW/);
 A.throws(()=>P.measurement({items,parcel,measuredBy:'owner',measuredAt:1000,source:'guess'},clock),/MEASURED_PARCEL_REQUIRED/);
 A.throws(()=>P.select(items,[m],{clock:()=>1000+91*86400000}),/PACKING_MEASUREMENT_REQUIRED/);
});
