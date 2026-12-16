'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {catalog, expand, quantities, applyAdjustment, planChannel} = require('../lib/inventory-sync-plan');
const stock = Object.fromEntries(Object.keys(catalog).map(id => [id, 20]));
test('bundle consumes one of each bunny, plus individually sold units', () => {
  assert.deepEqual(expand([{productId:'trio',quantity:2},{productId:'pink',quantity:1}]), {green:2,pink:3,blue:2});
  const next=applyAdjustment(stock,[{productId:'trio',quantity:2},{productId:'pink',quantity:1}],-1);
  assert.equal(next.pink,17); assert.equal(next.green,18); assert.equal(quantities(next).trio,17); assert.equal(stock.pink,20);
});
test('zero, buffer and cap never lead to negative listing quantities', () => {
  const next={...stock,blue:0,pink:2};
  assert.equal(quantities(next,3).trio,0);
  assert.deepEqual(planChannel(next,[{productId:'pink',externalId:'variant-1',cap:1},{productId:'blue',externalId:'variant-2'}]),[
    {productId:'pink',externalId:'variant-1',quantity:1},{productId:'blue',externalId:'variant-2',quantity:0}]);
});
test('unknown SKU or duplicates fail closed',()=>{
 assert.throws(()=>expand([{productId:'unknown',quantity:1}]));
 assert.throws(()=>planChannel(stock,[{productId:'pink',externalId:'x'},{productId:'green',externalId:'x'}]));
 assert.throws(()=>applyAdjustment(stock,[{productId:'pink',quantity:21}],-1));
 assert.throws(()=>quantities({...stock,green:-1}));
});
test('restock adds inventory without mutating input',()=>{
 const next=applyAdjustment(stock,[{productId:'pink',quantity:3}],1);
 assert.equal(next.pink,23); assert.equal(stock.pink,20);
});
