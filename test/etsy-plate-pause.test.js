'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../lib/replacement-marketplaces.js'),'utf8');
test('live writer skips all paused Etsy plates while preserving other Etsy and Faire quantity writes',async()=>{
 const plateSkus=['HOH-CW-GRN','HOH-CW-PNK','HOH-CW-ROSE','HOH-CW-BOK','HOH-CW-OYSTER','HOH-CW-TOBACCO'];
 const plateRows=plateSkus.map((sku,i)=>({listing:'plate'+i,sku,quantity:9}));
 const targets={etsy:[...plateRows,{listing:'bunny',sku:'HOH-BUN-PNK',quantity:8},{listing:'organizer',sku:'HH-TO-BT',quantity:7}],faire:[...plateSkus.map(sku=>({sku,quantity:9})),{sku:'HOH-BUN-PNK',quantity:8}]};
 const ledger=JSON.stringify({revision:1,stock:{test:9}});
 const store={kind:'live',read:async()=>ledger};
 const book={pending:null,etsy:Object.fromEntries(targets.etsy.map(x=>[x.listing,{id:x.listing,quantity:{[x.sku]:10}}])),faire:Object.fromEntries(targets.faire.map(x=>[x.sku,10]))};
 const KEY='hoh:inventory:replacement:v2:live:marketplaces',LOCK=KEY+':lock',db=new Map([[KEY,JSON.stringify(book)]]);
 const etsyWrites=[],faireWrites=[],pending=[];
 const deps={
  'node:crypto':{randomBytes:()=>Buffer.from('lock')},
  './replacement-checkout':{storeFor:()=>store,caps:()=>({})},
  './replacement-stock-engine':{projection:()=>targets},
  './marketplace-inventory':{etsyUpdate:async x=>{etsyWrites.push(x.listingId);assert.equal(await x.allowWrite(),true)},faireUpdate:async x=>{faireWrites.push(x.sku);assert.equal(await x.allowWrite(),true)}},
  './etsy-inventory-map':{hashId:x=>x},'./etsy-readonly':{},'./etsy-session':{session:async()=>({})},'./faire-readonly':{},'./faire-inventory-map':{}
 };
 const mod={exports:{}};
 vm.runInNewContext(src,{module:mod,require:n=>{if(!Object.hasOwn(deps,n))throw Error('Unexpected dependency '+n);return deps[n]},process:{env:{}}});
 const command=async a=>{
  if(a[0]==='GET')return db.get(a[1])??null;
  if(a[0]==='SET'){db.set(a[1],a[2]);return 'OK'}
  if(a[0]==='EVAL'&&a[2]===2){assert.equal(db.get(a[3]),a[5]);assert.equal(db.get(a[4]),a[6]);const next=JSON.parse(a[7]);if(next.pending)pending.push(next.pending);db.set(a[3],a[7]);return 1}
  if(a[0]==='EVAL'&&a[2]===1){db.delete(a[3]);return 1}
  throw Error('Unexpected command');
 };
 const result=await mod.exports.sync(command,{});
 assert.equal(result.status,'verified');
 assert.deepEqual(etsyWrites,['bunny','organizer']);
 assert.deepEqual(faireWrites,targets.faire.map(x=>x.sku));
 assert.equal(pending.some(p=>p.channel==='etsy'&&p.hash.startsWith('plate')),false);
 const next=JSON.parse(db.get(KEY));
 assert.equal(next.pending,null);
 for(const row of plateRows){assert.deepEqual(next.etsy[row.listing],book.etsy[row.listing]);assert.equal(next.faire[row.sku],9)}
 assert.equal(next.etsy.bunny.quantity['HOH-BUN-PNK'],8);
 assert.equal(next.etsy.organizer.quantity['HH-TO-BT'],7);
 assert.equal(await store.read(),ledger);
});
