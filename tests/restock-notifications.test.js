const test=require('node:test'),assert=require('node:assert/strict');
const {validEmail,purchasable,ready,authorized}=require('../lib/restock-notifications');
test('validates email, respects current stock, and handles bundles',()=>{
assert.equal(validEmail('person@example.com'),true);
assert.equal(validEmail('person@example.com\nBcc: x@example.com'),false);
assert.equal(validEmail('invalid'),false);
assert.equal(purchasable('pink',{pink:{available:0}}),false);
assert.equal(purchasable('pink',{pink:{available:1}}),true);
assert.equal(purchasable('pink',{}),null);
assert.equal(purchasable('trio',{blue:{available:2},green:{available:0},pink:{available:2}}),false);
assert.equal(purchasable('trio',{blue:{available:2},green:{available:2},pink:{available:2}}),true);
assert.equal(purchasable('tortoise-classic',{'tortoise-classic':{available:3}}),true);
assert.equal(purchasable('parlor-bamboo-chair',{'parlor-bamboo-chair':{available:3}}),true);
assert.equal(ready(),false); assert.equal(authorized('Bearer '),false);
});

test('queue sends once only on available product, handles both previously blocked variants, and does not write inventory',async()=>{
 const {signup,processQueue}=require('../lib/restock-notifications');
 const records=new Map(),queues=new Map(),mail=[];
 process.env.KV_REST_API_URL='https://fake.redis';process.env.KV_REST_API_TOKEN='fake';
 const orig=global.fetch;global.fetch=async(url,options)=>{
  if(url==='https://api.resend.com/emails'){mail.push(JSON.parse(options.body));return {ok:true};}
  assert.equal(url,'https://fake.redis');const a=JSON.parse(options.body);let result;
  if(a[0]==='EVAL'&&a[2]===3){const [, , ,record,queue,,raw,,score,key]=a;assert.ok(record.startsWith('hoh:restock:'));if(!records.has(record)){records.set(record,raw);if(!queues.has(queue))queues.set(queue,new Set());queues.get(queue).add(key);}result=1;}
  else if(a[0]==='SET'){assert.ok(a[1].startsWith('hoh:restock:'));if(a[3]==='NX'&&records.has(a[1]))result=null;else{records.set(a[1],a[2]);result='OK';}}
  else if(a[0]==='GET')result=records.get(a[1])||null;
  else if(a[0]==='ZREMRANGEBYSCORE')result=0;
  else if(a[0]==='ZRANGE')result=[...(queues.get(a[1])||[])];
  else if(a[0]==='ZREM'){queues.get(a[1])?.delete(a[2]);result=1;}
  else if(a[0]==='EVAL'&&a[2]===2){if(records.get(a[3])===a[5]){records.delete(a[3]);queues.get(a[4])?.delete(a[6]);result=1;}else result=0;}
  else if(a[0]==='EVAL'&&a[2]===1){if(records.get(a[3])===a[4])records.delete(a[3]);result=1;}
  else throw new Error('Unexpected command: '+a[0]);
  return {ok:true,json:async()=>({result})};
 };
 try{
  assert.equal(await signup('pink','test@example.com','127.0.0.1'),true);
  assert.equal(await signup('pink','test@example.com','127.0.0.1'),true);
  await signup('tortoise-classic','test@example.com','127.0.0.1');
  await signup('parlor-bamboo-chair','test@example.com','127.0.0.1');
  await processQueue({pink:{available:0},'tortoise-classic':{available:0},'parlor-bamboo-chair':{available:0}});assert.equal(mail.length,0);
  await processQueue({pink:{available:2},'tortoise-classic':{available:2},'parlor-bamboo-chair':{available:2}});assert.equal(mail.length,3);
  assert.deepEqual(mail.map(m=>m.subject).sort(),['Bamboo Chair is back in stock!','Palm Bunny Pink is back in stock!','Tortoise Scallop Thread Organizer — Classic Tortoise is back in stock!'].sort());
  await processQueue({pink:{available:2},'tortoise-classic':{available:2},'parlor-bamboo-chair':{available:2}});assert.equal(mail.length,3);
 }finally{global.fetch=orig;delete process.env.KV_REST_API_URL;delete process.env.KV_REST_API_TOKEN;}
});
