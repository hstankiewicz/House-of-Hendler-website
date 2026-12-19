const test=require('node:test'),assert=require('node:assert/strict');
const {validEmail,purchasable,ready,authorized}=require('../lib/restock-notifications');
test('validates email, excludes unavailable or manually blocked stock, and handles bundles',()=>{
assert.equal(validEmail('person@example.com'),true);
assert.equal(validEmail('person@example.com\nBcc: x@example.com'),false);
assert.equal(validEmail('invalid'),false);
assert.equal(purchasable('pink',{pink:{available:0}}),false);
assert.equal(purchasable('pink',{pink:{available:1}}),true);
assert.equal(purchasable('pink',{}),null);
assert.equal(purchasable('trio',{blue:{available:2},green:{available:0},pink:{available:2}}),false);
assert.equal(purchasable('trio',{blue:{available:2},green:{available:2},pink:{available:2}}),true);
assert.equal(purchasable('tortoise-classic',{'tortoise-classic':{available:3}}),false);
assert.equal(ready(),false); assert.equal(authorized('Bearer '),false);
});
