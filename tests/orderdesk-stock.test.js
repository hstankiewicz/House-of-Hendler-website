'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const ledger=require('../lib/parlor-inventory');
const {mapLines}=require('../lib/orderdesk-order-map');
const {readFileSync}=require('node:fs');
const products=[...readFileSync(require.resolve('../api/create-dynamic-checkout'),'utf8')
.matchAll(/^  "?([a-z-]+)"?: \{ name: "([^"]+)"/gm)].map(([,id,name])=>({id,name}));
test('all checkout products map to the same stock as their paid Stripe lines',async t=>{
  assert.equal(products.length,16);
  const env={ORDERDESK_STORE_ID:'136099',ORDERDESK_API_KEY:'fixture',ORDERDESK_WEBSITE_STOCK:'true',ORDERDESK_LIVE_WRITE:'true',EXIT_ZERO_WEBSITE_ALLOCATION:'90',KV_REST_API_URL:'https://example.invalid',KV_REST_API_TOKEN:'fixture'};
  const old={...process.env}; Object.assign(process.env,env);
  t.after(()=>{for(const k of Object.keys(env))if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k]});
  const lines=name=>mapLines([{quantity:1,description:name,amount_subtotal:3000}],'checkout').items;
  const rows=products.filter(p=>p.id!=='trio').map(({name},i)=>({code:lines(name)[0].code,stock:lines(name)[0].code==="HOH-CHAIR"?0:i+1}));
  const mock=t.mock.method(global,'fetch',async()=>({ok:true,json:async()=>({inventory_items:rows})}));
  const counts=await ledger.sellable();
  for(const {id,name} of products){
    const ids=ledger.components([{productId:id,quantity:1}]).map(i=>counts[i.productId]);
    assert.deepEqual(ids,lines(name).map(i=>rows.find(r=>r.code===i.code).stock));
  }
  // Simulate a real replenishment without touching production inventory.
  const chair=rows.find(r=>r.code==='HOH-CHAIR'),classic=rows.find(r=>r.code==='HH-TO-CT');
  chair.stock=6;classic.stock=7;
  const replenished=await ledger.sellable();
  assert.equal(replenished['parlor-bamboo-chair'],6);assert.equal(replenished['tortoise-classic'],7);
  process.env.ORDERDESK_WEBSITE_STOCK='false';assert.equal((await ledger.sellable())['parlor-bamboo-chair'],0);process.env.ORDERDESK_WEBSITE_STOCK='true';
  rows[0].stock=-1; assert.equal((await ledger.sellable())['exit-zero'],0);
  rows.push(rows[0]); await assert.rejects(ledger.sellable,/Ambiguous/);rows.pop();
  let result=0;
  mock.mock.mockImplementation(async(url,opts)=>({ok:true,json:async()=>url.includes('orderdesk.me')?{inventory_items:rows}:{result:JSON.parse(opts.body)[0]==='GET'?null:result}}));
  const reserve=()=>ledger.reserve('fixture',ledger.components([{productId:'trio',quantity:2},{productId:'green',quantity:1}]));
  await assert.rejects(reserve,{code:'OUT_OF_STOCK'});
  const args=JSON.parse(mock.mock.calls.at(-1).arguments[1].body);
  assert.equal(JSON.parse(args.at(-3)).find(i=>i.productId==='green').quantity,3);
  result=-2; await assert.rejects(reserve,/changed/);
  result=1; await reserve(); await ledger.clearHold('fixture','cs_live_fixture');
  result=0; await ledger.clearHold('fixture','cs_live_fixture');
  result=-1; await assert.rejects(()=>ledger.clearHold('fixture','wrong'),/mismatch/);
});
test('both restocked variants use the existing checkout reservation guard, without contacting real Stripe',async t=>{
  const handler=require('../api/create-dynamic-checkout');
  const env={ORDERDESK_WEBSITE_STOCK:'true',ORDERDESK_LIVE_WRITE:'true',STRIPE_SECRET_KEY:'sk_test_fixture'};
  const old={...process.env};Object.assign(process.env,env);
  t.after(()=>{for(const k of Object.keys(env))if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k]});
  let reserved,stock=0,stripeCalls=0;
  t.mock.method(ledger,'reconcile',async()=>{});
  t.mock.method(ledger,'reserve',async(id,items)=>{reserved=items; if(stock===0)throw Object.assign(new Error('Insufficient'),{code:'OUT_OF_STOCK'});});
  t.mock.method(ledger,'attach',async()=>{});
  t.mock.method(global,'fetch',async(url,opts)=>{assert.equal(url,'https://api.stripe.com/v1/checkout/sessions');stripeCalls++;assert.equal(opts.body.get('metadata[hoh_hold_version]'),'central-v1');return {ok:true,json:async()=>({id:'cs_test_fixture',client_secret:'fixture'})};});
  async function checkout(id){let status,body;const res={status(s){status=s;return this},setHeader(){return this},end(b){body=JSON.parse(b);return this}};await handler({method:'POST',headers:{},body:{items:[{productId:id,quantity:1}]}},res);return {status,body};}
  for(const id of ['tortoise-classic','parlor-bamboo-chair']){stock=0; const before=stripeCalls;assert.equal((await checkout(id)).status,409);assert.deepEqual(reserved,[{productId:id,quantity:1}]);assert.equal(stripeCalls,before);stock=5;assert.equal((await checkout(id)).status,200);assert.equal(stripeCalls,before+1);}
  process.env.ORDERDESK_WEBSITE_STOCK='false';
  assert.equal((await checkout('tortoise-classic')).status,409);
});
