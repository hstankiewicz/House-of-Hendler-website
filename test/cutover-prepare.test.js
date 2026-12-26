'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {prepare,proofKey}=require('../lib/inventory-cutover-prepare');
const {candidateKey}=require('../lib/inventory-cutover-preflight');
const {rows}=require('../lib/etsy-inventory-map');
const hash=rows.find(r=>r.sku==='HOH-EXIT-ZERO').listing;
function fixture(ready=true){
 const db=new Map(), now=()=>1000000;
 const c={report:{candidateReady:true},expiresAt:now()+600000,state:{cutoffMs:now()},book:{etsy:{[hash]:{id:'123',quantity:{'HOH-EXIT-ZERO':72}}},faire:{'HOH-EXIT-ZERO':72}}};
 const command=async a=>{if(a[0]==='SET'){if(a.includes('NX')&&db.has(a[1]))return null;db.set(a[1],a[2]);return 'OK'}if(a[0]==='GET')return db.get(a[1])??null;if(a[0]==='DEL'){db.delete(a[1]);return 1}if(a[0]==='EVAL'){db.delete(a[3]);return 1}throw Error('unexpected')};
 const check=async()=>{if(ready)db.set(candidateKey,JSON.stringify(c));return {candidateReady:ready,baselineOrders:28}};
 return {db,command,check,now};
}
test('final prep writes only unchanged sample quantity and records proof, never the live ledger',async()=>{
 const f=fixture();let probes=0;
 const r=await prepare({...f,env:{FAIRE_ACCESS_TOKEN:'mock'},authorize:async()=>({}),etsy:async o=>{assert.deepEqual(o.expected,o.target);assert.equal(o.verifySame,true);assert.equal(await o.allowWrite(),true);probes++;return 'verified'},faire:async o=>{assert.equal(o.expected,o.target);assert.equal(o.verifySame,true);assert.equal(await o.allowWrite(),true);probes++;return 'verified'}});
 assert.equal(probes,2);assert.equal(r.proof.faire,'verified');assert.ok(f.db.has(proofKey));assert.ok(![...f.db.keys()].some(k=>k.includes(':live')));
});
test('baseline differences prohibit both probes',async()=>{const f=fixture(false);const fail=async()=>{throw Error('must-not-call')};const r=await prepare({...f,etsy:fail,faire:fail,authorize:fail});assert.equal(r.proof,null);assert.equal(f.db.has(proofKey),false)});
test('same-value Faire probe sends an exact inventory PATCH and reads it back',async()=>{
 const {faireUpdate}=require('../lib/marketplace-inventory');let writes=0,reads=0;
 const body={inventories:{'HOH-EXIT-ZERO':{available_quantity:{type:'QUANTITY',quantity:72}}},bulk_validation_errors:{}};
 const result=await faireUpdate({sku:'HOH-EXIT-ZERO',expected:72,target:72,token:'mock',verifySame:true,allowWrite:async()=>true,fetchImpl:async(url,req)=>{if(req.method==='PATCH'){writes++;assert.equal(JSON.parse(req.body).inventories[0].available_quantity,72)}else reads++;return {ok:true,json:async()=>body}}});
 assert.equal(result,'verified');assert.equal(writes,1);assert.equal(reads,2);
});
