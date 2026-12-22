const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const m = require('../lib/house-list-welcome');

test('only assigned first-order codes work; duplicate events are harmless', async () => {
  const env={HOUSE_LIST_WELCOME_ENABLED:'true',HOUSE_LIST_COUPON_ID:'coupon-test',HOUSE_LIST_CODE_SECRET:'mock-secret',STRIPE_SECRET_KEY:'mock-key',MAILERLITE_API_KEY:'mock-ml',HOUSE_LIST_START_AT:'2026-12-22T00:00:00Z'};
  const email='test@example.com', code=m.codeFor(email,env.HOUSE_LIST_CODE_SECRET);
  const cust={id:'cus_test',email,metadata:{house_list:'v1',house_list_code_ref:code.slice(4)}};
  const promo={id:'promo_test',active:true,max_redemptions:1,times_redeemed:0,restrictions:{first_time_transaction:true},promotion:{coupon:'coupon-test'},customer:'cus_test',metadata:{house_list:'v1'}};
  let paid=false,created=0,ready=false,storedCode;
  async function stripe(s,path,opt){
    const p=new URL('https://example.com'+path).pathname;
    if(p==='/promotion_codes'&&opt?.method==='POST'){created++;return promo}
    if(p==='/promotion_codes')return {data:ready||created?[promo]:[],has_more:false};
    if(p==='/customers'||p==='/customers/search')return {data:[cust],has_more:false};
    if(p==='/customers/cus_test')return cust;
    if(p==='/charges')return {data:paid?[{paid:true,status:'succeeded'}]:[],has_more:false};
    if(p==='/invoices')return {data:[],has_more:false};
    throw Error(p);
  }
  async function ml(s,p,opt){
    if(p.includes('/groups/')){ready=true;return {}}
    if(opt?.method==='PUT')storedCode=JSON.parse(opt.body).fields.house_list_welcome_code;
    return {data:{id:'123',email,status:'active',created_at:'2026-12-22T04:00:00Z',groups:[{id:'196410869247116743'},...(ready?[{id:'207526904392058585'}]:[])],fields:{house_list_welcome_code:storedCode}}};
  }
  assert.equal(await m.assignWelcome('123',env,stripe,ml),'assigned');
  assert.equal(storedCode,code);
  assert.equal(created,1);
  assert.equal(await m.assignWelcome('123',env,stripe,ml),'ignored');
  assert.deepEqual(await m.resolveWelcome('mock',code,email,env,stripe),{promotionId:'promo_test',customerId:'cus_test'});
  await assert.rejects(m.resolveWelcome('mock',code,'different@example.com',env,stripe),/not available/);
  promo.times_redeemed=1;
  await assert.rejects(m.resolveWelcome('mock',code,email,env,stripe),/not available/);
  promo.times_redeemed=0; paid=true;
  await assert.rejects(m.resolveWelcome('mock',code,email,env,stripe),/not available/);
  await assert.rejects(m.resolveWelcome('mock',code,email,{...env,HOUSE_LIST_WELCOME_ENABLED:'false'},stripe),/not available/);
  assert.equal(m.codeFor(email,'mock-secret'),code);
  assert.notEqual(m.codeFor('other@example.com','mock-secret'),code);
});
test('webhook signatures reject tampering',()=>{
  const raw=Buffer.from('{}');
  assert(m.signatureValid(raw,crypto.createHmac('sha256','secret').update(raw).digest('hex'),'secret'));
  assert(!m.signatureValid(raw,'0'.repeat(64),'secret'));
});