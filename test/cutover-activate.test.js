'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {activate,verifyCandidate,AST}=require('../lib/inventory-cutover-activate');
const E=require('../lib/replacement-stock-engine');
const {rows}=require('../lib/etsy-inventory-map'),B=require('../lib/inventory-baseline-20261226.json');
const skus={...Object.fromEntries(rows.map(r=>[r.sku,r.productId])),'HOH-CHAIR':'parlor-bamboo-chair'};
const stock=Object.fromEntries(Object.entries(B.stock).map(([sku,n])=>[skus[sku],n]));
function fixture(){
 const s=E.initial(stock,1000,[{channel:'etsy',id:'historical1',items:[{productId:'parlor-accent-lamp',quantity:1}],accounted:true}]);
 const book={etsy:{},faire:{},pending:null},p=E.projection(s);
 for(const a of p.etsy)(book.etsy[a.listing]||={quantity:{}}).quantity[a.sku]=a.quantity;
 for(const a of p.faire)book.faire[a.sku]=a.quantity;
 return [{state:s,book,expiresAt:10000,report:{candidateReady:true,baselineOrders:1,trackerUnits:599,checks:{oldHolds:{ok:true}},blockers:[],differences:[]}},{etsy:'verified',faire:'verified',cutoffMs:1000,at:'fixture'}];
}
test('verified candidate replay preserves exact quantities and refuses stale proof or differences',()=>{
 const [c,p]=fixture();assert.equal(verifyCandidate(c,p,2000),c.state);
 assert.throws(()=>verifyCandidate(c,p,10001),/expired/);assert.throws(()=>verifyCandidate(c,{...p,faire:'not-run'},2000),/missing/);
 c.book.faire['HOH-LAMP']=21;assert.throws(()=>verifyCandidate(c,p,2000),/faire-baseline/);
});
test('activation requires independent old writer confirmation and atomic proof',async()=>{
 const [c,p]=fixture(),db=new Map([['hoh:inventory:replacement:v2:candidate',JSON.stringify(c)],['hoh:inventory:replacement:v2:candidate:write-proof',JSON.stringify(p)]]);
 const env={VERCEL_ENV:'production',HOH_REPLACEMENT_MODE:'live',HOH_CUTOVER_ARMED:AST,ORDERDESK_LIVE_WRITE:'false',ORDERDESK_WEBSITE_STOCK:'false',HOH_ORDERDESK_EXTERNAL_DISABLED:'true'};
 let evals=0;
 const command=async a=>{if(a[0]==='GET')return db.get(a[1])||null;if(a[0]==='EVAL'){evals++;db.set(a[5],a[16]);return 0;}throw Error('unexpected')};
 await assert.rejects(activate(command,{...env,HOH_ORDERDESK_EXTERNAL_DISABLED:'false'},{now:()=>2000}),/not-armed/);
 await assert.rejects(activate(command,env,{now:()=>2000,check:async()=> '0'}),/atomic/);
 assert.equal(evals,1);
});
