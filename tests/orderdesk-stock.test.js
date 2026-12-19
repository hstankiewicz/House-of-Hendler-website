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